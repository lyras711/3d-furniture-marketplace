import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { extractorFor } from './extractors'
import { runModelGeneration } from './generate-sofa'
import { registerCatalog } from './register-catalog'
import { runScraper } from './scrape-product'
import { runModelValidation } from './validate-model'
import type { CatalogProductRecord, NormalizedProduct } from './product-types'
import { createStoredJob, deleteStoredJob, getStoredJob, listStoredJobs, persistJob, uploadArtifactTree } from './firebase-store'

export const JOB_ROOT = path.resolve('artifacts/jobs')
export const DEFAULT_MAX_PRODUCTS = 100
export const DEFAULT_DELAY_MS = 1000

export type CrawlStatus = 'queued' | 'discovering' | 'running' | 'completed' | 'cancelled' | 'failed'
export type CrawlItemStatus = 'queued' | 'scraping' | 'skipped-existing' | 'needs-model-recipe' | 'generated' | 'failed'

export interface CrawlItem {
  url: string
  status: CrawlItemStatus
  sku: string | null
  productId: string | null
  artifactRoot: string | null
  error: string | null
  updatedAt: string
}

export interface CrawlJob {
  id: string
  siteUrl: string
  retailerId: string
  maxProducts: number
  delayMs: number
  status: CrawlStatus
  discoveredUrls: string[]
  items: CrawlItem[]
  currentUrl: string | null
  error: string | null
  createdAt: string
  updatedAt: string
}

const running = new Set<string>()
const finishedStatuses = new Set<CrawlStatus>(['completed', 'cancelled', 'failed'])
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
function publicAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168 || b === 2)) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0))
  }
  const ip = address.toLowerCase()
  if (ip.startsWith('::ffff:')) return publicAddress(ip.slice(7))
  return isIP(ip) === 6 && ip !== '::' && ip !== '::1' && !ip.startsWith('fc') && !ip.startsWith('fd') && !/^fe[89ab]/.test(ip) && !ip.startsWith('ff')
}
const checkedHosts = new Map<string, boolean>()
export async function validatePublicUrl(value: string, allowedHost?: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname || url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) throw new Error('Use a public HTTPS brand website.')
  if (allowedHost && url.hostname !== allowedHost) throw new Error('The page redirected outside the brand website.')
  let valid = checkedHosts.get(url.hostname)
  if (valid === undefined) {
    const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true, verbatim: true }).catch(() => [])
    valid = addresses.length > 0 && addresses.every(({ address }) => publicAddress(address))
    checkedHosts.set(url.hostname, valid)
  }
  if (!valid) throw new Error('The website must resolve to a public IP address.')
  return url
}

function jobPath(id: string) {
  return path.join(JOB_ROOT, `${id}.json`)
}

async function writeJob(job: CrawlJob, create = false) {
  await mkdir(JOB_ROOT, { recursive: true })
  const filename = jobPath(job.id)
  await writeFile(`${filename}.pending`, JSON.stringify(job, null, 2), 'utf8')
  await rename(`${filename}.pending`, filename)
  try { await (create ? createStoredJob(job) : persistJob(job)) } catch (error) { console.warn(`Firestore job persistence unavailable: ${error instanceof Error ? error.message : String(error)}`) }
}

export async function getJob(id: string) {
  try {
    const stored = await getStoredJob(id)
    if (stored) return stored
  } catch (error) { console.warn(`Firestore job read unavailable: ${error instanceof Error ? error.message : String(error)}`) }
  return JSON.parse(await readFile(jobPath(id), 'utf8')) as CrawlJob
}

export async function listJobs() {
  try {
    const stored = await listStoredJobs()
    if (stored.length || process.env.K_SERVICE) return stored
  } catch (error) {
    console.warn(`Firestore job listing unavailable: ${error instanceof Error ? error.message : String(error)}`)
    if (process.env.K_SERVICE) throw error
  }
  await mkdir(JOB_ROOT, { recursive: true })
  const entries = await (await import('node:fs/promises')).readdir(JOB_ROOT)
  return Promise.all(entries.filter((entry) => entry.endsWith('.json')).map((entry) => readFile(path.join(JOB_ROOT, entry), 'utf8').then((value) => JSON.parse(value) as CrawlJob)))
}

function normalizeUrl(value: string) {
  const url = new URL(value)
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/$/, '')
}

export function normalizeCatalogStartUrl(value: string) {
  const url = new URL(value)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:_(?:gl|ga|up|gcl)(?:_|$)|utm_|(?:gclid|fbclid|msclkid)$)/i.test(key)) url.searchParams.delete(key)
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`
}

function slug(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90) || 'product'
}

/** The site refuses automated visitors. The crawler stops here and never tries to get around it. */
export class SiteBlockedError extends Error {}

export function blockedMessage(host: string, status: number) {
  return `${host} is refusing automated visits from our server (HTTP ${status}${status === 403 || status === 503 ? ', bot protection' : ''}). We stopped and did not try to get around it. Ask the retailer to allow the Formivo catalogue crawler, or to send a product feed.`
}

/** Recognises bot-protection answers such as a Cloudflare "Just a moment…" challenge. */
export function isChallengeResponse(status: number, headers: Record<string, string>, html = '') {
  return headers['cf-mitigated'] === 'challenge' || (status === 403 || status === 429 || status === 503) && /<title>\s*(?:just a moment|attention required|access denied)|cf-chl-|challenge-platform|captcha-delivery/i.test(html.slice(0, 20000))
}

const USER_AGENT = 'FormaCatalogAdmin/0.1 (+controlled internal catalog review)'

async function fetchText(url: string) {
  const host = new URL(url).hostname
  let target = url, retries = 0
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await validatePublicUrl(target, host)
    let response: Response
    try {
      response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xml,text/plain;q=0.9,*/*;q=0.1' } })
    } catch (error) {
      if (retries++ < 1) { await sleep(2000); continue }
      throw new Error(`${target} could not be reached: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error(`${target} returned a redirect without a location.`)
      target = new URL(location, target).toString()
      continue
    }
    const text = await response.text()
    if (response.ok) return text
    if (isChallengeResponse(response.status, Object.fromEntries(response.headers), text) || response.status === 401 || response.status === 403) throw new SiteBlockedError(blockedMessage(host, response.status))
    const wait = Number(response.headers.get('retry-after') || 5) * 1000
    if ((response.status === 429 || response.status >= 500) && retries++ < 1 && wait <= 60_000) { await sleep(wait); continue }
    if (response.status === 429) throw new SiteBlockedError(blockedMessage(host, 429))
    throw new Error(`${target} returned HTTP ${response.status}`)
  }
  throw new Error(`${url} redirected too many times.`)
}

/** Follows a `shop.gr` → `www.shop.gr` (or reverse) redirect so the crawl uses the host the site really runs on. */
export async function canonicalSiteUrl(value: string) {
  const url = new URL(value)
  try {
    await validatePublicUrl(value)
    const response = await fetch(value, { redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': USER_AGENT } })
    await response.body?.cancel()
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
    if (!location) return value
    const target = new URL(location, url)
    if (target.protocol === 'https:' && target.hostname !== url.hostname && target.hostname.replace(/^www\./, '') === url.hostname.replace(/^www\./, '')) { url.hostname = target.hostname; return normalizeCatalogStartUrl(url.toString()) }
  } catch {}
  return value
}

const decodeEntities = (value: string) => value.replace(/&amp;/gi, '&').replace(/&#0?38;/g, '&')

function locations(xml: string) {
  return [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((match) => decodeEntities(match[1].trim()))
}

export type RobotsPolicy = { sitemaps: string[]; disallowed: string[]; allowed?: string[]; crawlDelayMs: number }

/** Reads every `User-agent: *` group, including grouped agents and `Allow` rules. */
export function parseRobots(text: string): RobotsPolicy {
  const policy = { sitemaps: [] as string[], disallowed: [] as string[], allowed: [] as string[], crawlDelayMs: 0 }
  let agents: string[] = [], inRules = false
  for (const line of text.split(/\r?\n/)) {
    const match = line.replace(/#.*$/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i)
    if (!match) continue
    const key = match[1].toLowerCase(), value = match[2]
    if (key === 'sitemap') { if (value) policy.sitemaps.push(value); continue }
    if (key === 'user-agent') { if (inRules) { agents = []; inRules = false } agents.push(value); continue }
    inRules = true
    if (!agents.includes('*') || !value) continue
    if (key === 'disallow') policy.disallowed.push(value)
    if (key === 'allow') policy.allowed.push(value)
    if (key === 'crawl-delay' && Number(value) > 0) policy.crawlDelayMs = Math.min(60_000, Number(value) * 1000)
  }
  return policy
}

export async function robotsPolicy(siteUrl: string): Promise<RobotsPolicy> {
  const origin = new URL(siteUrl).origin
  try {
    return parseRobots(await fetchText(`${origin}/robots.txt`))
  } catch (error) {
    if (error instanceof SiteBlockedError) throw error
    if (error instanceof Error && /\bHTTP 404\b/.test(error.message)) return { sitemaps: [], disallowed: [], crawlDelayMs: 0 }
    throw new Error(`Could not check robots.txt: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Applies robots.txt `*` and `$` patterns; the longest matching rule wins and `Allow` wins ties. */
export function robotsAllows(url: string, policy: Pick<RobotsPolicy, 'disallowed' | 'allowed'>) {
  const { pathname, search } = new URL(url), target = pathname + search
  const longest = (rules: string[]) => Math.max(-1, ...rules.filter((rule) => {
    const anchored = rule.endsWith('$')
    const pattern = (anchored ? rule.slice(0, -1) : rule).split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    return new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(target)
  }).map((rule) => rule.length))
  return longest(policy.allowed || []) >= longest(policy.disallowed)
}

export function isProductPageUrl(value: string) {
  let pathname = new URL(value, 'https://catalog.invalid').pathname
  try { pathname = decodeURI(pathname) } catch {}
  return /\/(?:products?|items?|p|proionta?|προ[ιϊΐ]όντα?|προιοντα?|προϊόν)\/(?!page(?:\/|-\d))[^/]+/i.test(pathname) || /\.html?$/i.test(pathname) && !/\/(?:index|page-?\d+)\.html?$/i.test(pathname)
}

type JsonLdNode = Record<string, unknown>
const schemaTypes = (node: JsonLdNode) => [node['@type']].flat().map((type) => String(type ?? '').replace(/^https?:\/\/schema\.org\//i, '').toLowerCase())

/** Top-level JSON-LD nodes, following `@graph` and `mainEntity` but not list items. */
function jsonLdNodes(html: string) {
  const nodes: JsonLdNode[] = []
  const visit = (value: unknown, depth = 0) => {
    if (depth > 4 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach((item) => visit(item, depth + 1)); return }
    const node = value as JsonLdNode
    nodes.push(node); visit(node['@graph'], depth + 1); visit(node.mainEntity, depth + 1)
  }
  for (const match of html.matchAll(/<script[^>]+type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1].replace(/[\u0000-\u001f]+/g, ' '))) } catch {}
  }
  return nodes
}

export function isProductPageHtml(html: string) {
  const productNodes = jsonLdNodes(html).filter((node) => schemaTypes(node).some((type) => type === 'product' || type === 'productgroup'))
  const microdata = /itemtype=["'][^"']*schema\.org\/Product\b/i.test(html) && /<h1\b[^>]*itemprop=["']name["']/i.test(html)
  const metaTags = html.match(/<meta\b[^>]*>/gi) || []
  const openGraph = metaTags.some((tag) => /["']og:type["']/i.test(tag) && /content=["'](?:og:)?product(?:\.item)?["']/i.test(tag))
  const wooCommerce = /<body\b[^>]*class=["'][^"']*\bsingle-product\b/i.test(html)
  return openGraph || microdata || wooCommerce || productNodes.length > 0 && productNodes.length <= 3 && /<h1\b/i.test(html)
}

/** Product links that a listing page declares in an `ItemList`. */
function listedProductUrls(html: string) {
  return jsonLdNodes(html).filter((node) => schemaTypes(node).includes('itemlist')).flatMap((node) => [node.itemListElement].flat()).flatMap((entry) => {
    const element = entry as { url?: unknown; item?: unknown } | null, item = element?.item as { url?: unknown; '@id'?: unknown } | string | undefined
    const url = typeof item === 'string' ? item : item?.url || item?.['@id'] || element?.url
    return typeof url === 'string' ? [url] : []
  })
}

/**
 * Collects likely product links without downloading each one; extraction verifies every page.
 * `maxProducts` caps the number of candidates returned.
 */
export async function discoverProductUrls(siteUrl: string, maxProducts = DEFAULT_MAX_PRODUCTS, suppliedPolicy?: RobotsPolicy, delayMs = DEFAULT_DELAY_MS, fetchTextImpl: (url: string) => Promise<string> = fetchText) {
  const submitted = normalizeCatalogStartUrl(siteUrl)
  const base = new URL(submitted)
  const policy = suppliedPolicy || await robotsPolicy(siteUrl)
  const products = new Set<string>()
  const startPath = base.pathname.replace(/\/+$/, '') || '/'
  const categoryScope = startPath !== '/'
  const inCategoryScope = (value: string) => {
    const pathname = new URL(value).pathname.replace(/\/+$/, '') || '/'
    return !categoryScope || pathname === startPath || pathname.startsWith(`${startPath.replace(/\.html?$/i, '')}/`)
  }
  // Some shops keep categories under /products/, e.g. /products/sofas/corner-sofas/; those are listings to follow.
  const nestedListings = categoryScope && isProductPageUrl(base.pathname)
  const visited = new Set<string>(), seenSitemaps = new Set<string>()
  let sitemapFetchFailures = 0, pageFetchFailures = 0, blocked: SiteBlockedError | null = null
  const pause = () => sleep(Math.max(delayMs, policy.crawlDelayMs))
  const add = (url: string) => { if (products.size < maxProducts && normalizeUrl(url) !== normalizeUrl(submitted) && robotsAllows(url, policy)) products.add(normalizeUrl(url)) }

  const readListing = (page: string, html: string, queue: string[]) => {
    const root = new URL(decodeEntities(html.match(/<base\b[^>]*href=["']([^"']+)["']/i)?.[1] || ''), page)
    const links = (markup: string) => [...markup.matchAll(/<a\b[^>]*?\shref=["']([^"'#]+)/gi)].flatMap((match) => {
      try { const url = new URL(decodeEntities(match[1]).trim(), root); return url.protocol === 'https:' && url.hostname === base.hostname ? [url] : [] } catch { return [] }
    })
    // Menus link to every other category, so prefer links from the page body.
    const body = html.replace(/<(header|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    const found = links(body)
    const all = categoryScope && found.length || found.some((url) => isProductPageUrl(url.pathname)) ? found : links(html)
    for (const url of listedProductUrls(html)) { try { const target = new URL(url, root); if (target.hostname === base.hostname) add(target.toString()) } catch {} }
    for (const url of all) {
      if (isProductPageUrl(url.pathname) && !(nestedListings && inCategoryScope(url.toString()))) { add(url.toString()); continue }
      const pathname = url.pathname.replace(/\/+$/, '') || '/'
      const paged = [...url.searchParams.keys()].some((key) => /^(?:page|paged|p|pg)$/i.test(key)) || /\/(?:page[/-]?|p)\d+$/i.test(pathname)
      const target = normalizeCatalogStartUrl(url.toString())
      const follow = categoryScope
        ? inCategoryScope(target) && (paged || !url.search)
        : /\/(?:shop|(?:product-)?categor(?:y|ies)|collections?|catalog(?:ue)?)(?:\/|$)/i.test(pathname)
      if (follow && !visited.has(target) && !queue.includes(target) && robotsAllows(target, policy)) queue.push(target)
    }
  }
  const discoverFromPages = async () => {
    const queue = [submitted]
    while (queue.length && visited.size < 60 && products.size < maxProducts) {
      const page = queue.shift()!
      if (visited.has(page) || !robotsAllows(page, policy)) continue
      visited.add(page)
      try {
        const html = await fetchTextImpl(page)
        await pause()
        // The submitted page is the product itself, or an unusual product URL was reached from a category.
        if (isProductPageHtml(html)) { products.add(normalizeUrl(page)); if (page === submitted) return true; continue }
        readListing(page, html, queue)
      } catch (error) {
        pageFetchFailures += 1
        if (error instanceof SiteBlockedError) { blocked = error; return false }
      }
    }
    return false
  }

  if (categoryScope && await discoverFromPages()) return [...products]
  if (blocked) throw blocked

  // A category's sitemap entries are only recognisable when its products are nested below its path.
  const useSitemaps = !categoryScope || !products.size && !nestedListings || [...products].some(inCategoryScope)
  const sitemapQueue = [...new Set([...policy.sitemaps, ...(policy.sitemaps.length ? [] : [`${base.origin}/sitemap.xml`, `${base.origin}/sitemap_index.xml`])])]
  const productSitemap = (url: string) => /product|proion/i.test(url) && !/categor|_cat|-cat|tag|image/i.test(url)
  while (useSitemaps && sitemapQueue.length && products.size < maxProducts && seenSitemaps.size < 50) {
    sitemapQueue.sort((left, right) => Number(productSitemap(right)) - Number(productSitemap(left)))
    const sitemap = sitemapQueue.shift()!
    try { const url = new URL(sitemap); if (url.protocol !== 'https:' || url.hostname !== base.hostname) continue } catch { continue }
    if (seenSitemaps.has(sitemap)) continue
    seenSitemaps.add(sitemap)
    try {
      const xml = await fetchTextImpl(sitemap)
      await pause()
      const isIndex = /<sitemapindex\b/i.test(xml)
      for (const location of locations(xml)) {
        if (products.size >= maxProducts) break
        try {
          const url = new URL(location)
          if (url.hostname !== base.hostname || url.protocol !== 'https:') continue
          if (isIndex || /\.xml$/i.test(url.pathname)) sitemapQueue.push(url.toString())
          else if ((isProductPageUrl(location) || productSitemap(sitemap) && url.pathname !== '/') && inCategoryScope(location)) add(location)
        } catch {}
      }
    } catch { sitemapFetchFailures += 1 }
  }
  if (!products.size && !categoryScope) await discoverFromPages()
  if (blocked && !products.size) throw blocked
  if (!products.size) {
    const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`
    const diagnostics = [
      `The crawl checked ${count(seenSitemaps.size, 'sitemap')} and ${count(visited.size, 'page')}.`,
      sitemapFetchFailures ? `${count(sitemapFetchFailures, 'sitemap request')} failed.` : '',
      pageFetchFailures ? `${count(pageFetchFailures, 'page request')} failed.` : '',
      !robotsAllows(submitted, policy) ? `robots.txt blocks the start path ${base.pathname || '/'}.` : '',
      'Use a category or listing URL that contains product links.',
      'If the page adds its products with JavaScript, enter a product URL or another category.',
    ].filter(Boolean).join(' ')
    throw new Error(`We found no product URLs for ${base.hostname} from ${base.pathname || '/'}. ${diagnostics}`)
  }
  return [...products]
}

async function existingSkus() {
  try {
    const registry = JSON.parse(await readFile('public/catalog/catalog.json', 'utf8')) as { products?: CatalogProductRecord[] }
    return new Set((registry.products || []).map((product) => product.sku).filter((sku): sku is string => Boolean(sku)))
  } catch {
    return new Set<string>()
  }
}

export async function createCrawlJob(siteUrl: string, maxProducts = DEFAULT_MAX_PRODUCTS, delayMs = DEFAULT_DELAY_MS) {
  const normalized = normalizeUrl(siteUrl)
  const extractor = extractorFor(normalized)
  const now = new Date().toISOString()
  const job: CrawlJob = { id: randomUUID(), siteUrl: normalized, retailerId: extractor.id, maxProducts: Math.max(1, Math.min(500, maxProducts)), delayMs: Math.max(250, Math.min(60000, delayMs)), status: 'queued', discoveredUrls: [], items: [], currentUrl: null, error: null, createdAt: now, updatedAt: now }
  await writeJob(job, true)
  return job
}

async function patchJob(job: CrawlJob, patch: Partial<CrawlJob>) {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() })
  await writeJob(job)
}

export async function cancelCrawlJob(id: string) {
  const job = await getJob(id)
  if (job.status === 'queued' || job.status === 'discovering' || job.status === 'running') await patchJob(job, { status: 'cancelled', currentUrl: null })
  return getJob(id)
}

export async function deleteCrawlJob(id: string) {
  let job: CrawlJob
  try { job = await getJob(id) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (running.has(id) || !finishedStatuses.has(job.status)) throw new Error('Only finished crawl history can be deleted.')
  await deleteStoredJob(id)
  try { await unlink(jobPath(id)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return job
}

export async function clearFinishedCrawlJobs() {
  const jobs = await listJobs()
  let deleted = 0, skippedActive = 0
  for (const job of jobs) {
    try {
      if (await deleteCrawlJob(job.id)) deleted += 1
    } catch (error) {
      if (error instanceof Error && error.message === 'Only finished crawl history can be deleted.') skippedActive += 1
      else throw error
    }
  }
  return { deleted, skippedActive }
}

export async function runCrawlJob(id: string) {
  if (running.has(id)) return getJob(id)
  running.add(id)
  let job = await getJob(id)
  try {
    await patchJob(job, { status: 'discovering' })
    const urls = await discoverProductUrls(job.siteUrl, job.maxProducts)
    job = await getJob(id)
    job.discoveredUrls = urls
    job.items = urls.map((url) => ({ url, status: 'queued', sku: null, productId: null, artifactRoot: null, error: null, updatedAt: new Date().toISOString() }))
    await patchJob(job, { status: 'running', discoveredUrls: urls, items: job.items })
    const knownSkus = await existingSkus()
    for (let index = 0; index < job.items.length; index += 1) {
      job = await getJob(id)
      if (job.status === 'cancelled') break
      const item = job.items[index]
      await patchJob(job, { currentUrl: item.url, items: job.items })
      item.status = 'scraping'; item.updatedAt = new Date().toISOString()
      const productRoot = path.join(JOB_ROOT, job.id, 'products', `${String(index + 1).padStart(3, '0')}-${slug(item.url)}`)
      item.artifactRoot = path.relative(process.cwd(), productRoot)
      try {
        const scrape = await runScraper({ url: item.url, artifactRoot: productRoot })
        if (!scrape.product) throw new Error('Product extraction failed; inspect the item artifacts.')
        item.sku = scrape.product.sourceProductCode
        item.productId = scrape.product.id
        if (item.sku && knownSkus.has(item.sku)) {
          item.status = 'skipped-existing'
        } else if (scrape.product.id !== 'polihome-vancouver-162638009') {
          item.status = 'needs-model-recipe'
          item.error = `Extracted product ${scrape.product.id}; no product-specific model recipe is registered yet.`
        } else {
          const model = await runModelGeneration({ productPath: scrape.productPath, artifactRoot: productRoot, publicRoot: path.join('public/catalog', scrape.product.retailerId, 'vancouver') })
          const validation = model.ok ? await runModelValidation({ productPath: scrape.productPath, artifactRoot: productRoot }) : null
          if (!model.ok || !validation?.ok) throw new Error('Model generation or exported GLB validation failed; artifacts preserved.')
          await registerCatalog({ productPath: scrape.productPath, registryPath: 'public/catalog/catalog.json', generatedSourcePath: 'src/catalog.generated.ts' })
          item.status = 'generated'
          if (item.sku) knownSkus.add(item.sku)
        }
        try { await uploadArtifactTree(productRoot, `jobs/${job.id}/products/${String(index + 1).padStart(3, '0')}-${slug(item.url)}`) }
        catch (error) { if (process.env.K_SERVICE) throw error; item.error = `Artifact upload unavailable locally: ${error instanceof Error ? error.message : String(error)}` }
      } catch (error) {
        item.status = 'failed'
        item.error = error instanceof Error ? error.message : String(error)
      }
      item.updatedAt = new Date().toISOString()
      job = await getJob(id)
      job.items[index] = item
      await patchJob(job, { items: job.items, currentUrl: null })
      if (index < job.items.length - 1) await sleep(job.delayMs)
    }
    job = await getJob(id)
    await patchJob(job, { status: job.status === 'cancelled' ? 'cancelled' : 'completed', currentUrl: null })
  } catch (error) {
    job = await getJob(id)
    await patchJob(job, { status: 'failed', currentUrl: null, error: error instanceof Error ? error.message : String(error) })
  } finally {
    running.delete(id)
  }
  return getJob(id)
}
