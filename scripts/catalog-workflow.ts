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

async function fetchText(url: string) {
  const host = new URL(url).hostname
  let target = url
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await validatePublicUrl(target, host)
    const response = await fetch(target, { redirect: 'manual', headers: { 'user-agent': 'FormaCatalogAdmin/0.1 (+controlled internal catalog review)', accept: 'text/html,application/xml,text/plain;q=0.9,*/*;q=0.1' } })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error(`${target} returned a redirect without a location.`)
      target = new URL(location, target).toString()
      continue
    }
    if (!response.ok) throw new Error(`${target} returned HTTP ${response.status}`)
    return response.text()
  }
  throw new Error(`${url} redirected too many times.`)
}

function locations(xml: string) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((match) => match[1].trim())
}

export async function robotsPolicy(siteUrl: string) {
  const origin = new URL(siteUrl).origin
  try {
    const text = await fetchText(`${origin}/robots.txt`)
    const sitemaps = [...text.matchAll(/^sitemap:\s*(\S+)/gim)].map((match) => match[1])
    const wildcard = text.split(/^user-agent:/im).slice(1).find((block) => /^\s*\*/m.test(block))?.split(/\n\s*user-agent:/i)[0] || ''
    const disallowed = wildcard.match(/^disallow:\s*(\S+)/gim)?.map((line) => line.replace(/^disallow:\s*/i, '').trim()) || []
    const delay = Number(wildcard.match(/^crawl-delay:\s*(\d+(?:\.\d+)?)/im)?.[1] || 0) * 1000
    return { sitemaps, disallowed, crawlDelayMs: Math.min(60_000, Math.max(0, delay)) }
  } catch (error) {
    if (error instanceof Error && /\bHTTP 404\b/.test(error.message)) return { sitemaps: [], disallowed: [], crawlDelayMs: 0 }
    throw new Error(`Could not check robots.txt: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function allowed(url: string, disallowed: string[]) {
  const pathname = new URL(url).pathname
  return !disallowed.some((rule) => rule && pathname.startsWith(rule))
}

export function isProductPageUrl(value: string) {
  const pathname = new URL(value, 'https://catalog.invalid').pathname
  return /\/(?:products?|items?|p)\/[^/]+/i.test(pathname) || /\.html?$/i.test(pathname)
}

export function isProductPageHtml(html: string) {
  const productSchema = /itemtype=["'][^"']*schema\.org\/Product/i.test(html)
  const namedHeading = /<h1\b[^>]*itemprop=["']name["']/i.test(html)
  const openGraphProduct = /<meta[^>]+(?:property|name)=["']og:type["'][^>]+content=["']product["']/i.test(html)
  const jsonLdProduct = /<script[^>]+type=["']application\/ld\+json["'][^>]*>[\s\S]*?"@type"\s*:\s*"Product"[\s\S]*?<\/script>/i.test(html)
  return openGraphProduct || productSchema && namedHeading || jsonLdProduct && /<h1\b/i.test(html)
}

export async function discoverProductUrls(siteUrl: string, maxProducts = DEFAULT_MAX_PRODUCTS, suppliedPolicy?: Awaited<ReturnType<typeof robotsPolicy>>, delayMs = DEFAULT_DELAY_MS, fetchTextImpl: (url: string) => Promise<string> = fetchText) {
  const submitted = normalizeCatalogStartUrl(siteUrl)
  const base = new URL(submitted)
  const policy = suppliedPolicy || await robotsPolicy(siteUrl)
  const disallowed = policy.disallowed
  const products = new Set<string>()
  const startPath = base.pathname.replace(/\/+$/, '') || '/'
  const specificProduct = startPath !== '/' && isProductPageUrl(base.pathname)
  const categoryScope = startPath !== '/' && !specificProduct
  const inCategoryScope = (value: string) => {
    if (!categoryScope) return true
    const pathname = new URL(value).pathname.replace(/\/+$/, '') || '/'
    return pathname === startPath || pathname.startsWith(`${startPath}/`)
  }
  const visited = new Set<string>()
  let candidateChecks = 0, candidateFetchFailures = 0, sitemapFetchFailures = 0, pageFetchFailures = 0
  const isProductCandidate = async (url: string) => {
    candidateChecks += 1
    try {
      const html = await fetchTextImpl(url)
      await sleep(Math.max(delayMs, policy.crawlDelayMs))
      return isProductPageHtml(html)
    } catch { candidateFetchFailures += 1; return false }
  }
  const discoverFromPages = async () => {
    const queue = [submitted]
    while (queue.length && visited.size < 30 && products.size < maxProducts) {
      const page = normalizeCatalogStartUrl(queue.shift()!)
      if (visited.has(page) || !allowed(page, disallowed)) continue
      visited.add(page)
      try {
        const html = await fetchTextImpl(page)
        await sleep(Math.max(delayMs, policy.crawlDelayMs))
        for (const match of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
          try {
            const parsed = new URL(match[1], page)
            if (parsed.hostname !== base.hostname) continue
            const productUrl = isProductPageUrl(parsed.pathname)
            const candidateUrl = productUrl ? normalizeUrl(parsed.toString()) : normalizeCatalogStartUrl(parsed.toString())
            if (!allowed(candidateUrl, disallowed)) continue
            if (productUrl && await isProductCandidate(candidateUrl)) products.add(candidateUrl)
            else {
              const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
              const hasPageQuery = [...parsed.searchParams.keys()].some((key) => /^(?:page|paged|p)$/i.test(key))
              const isStartPagePagination = pathname === startPath && hasPageQuery
              const isPathPagination = pathname.startsWith(`${startPath === '/' ? '' : startPath}/page/`)
              if (isStartPagePagination || isPathPagination || /^\/$|\/(?:shop|categor(?:y|ies)|collections?|catalog(?:ue)?)(?:\/|$)/i.test(parsed.pathname)) queue.push(candidateUrl)
            }
          } catch {}
          if (products.size >= maxProducts) break
        }
      } catch { pageFetchFailures += 1 }
    }
  }
  const sitemapQueue = [...new Set([...policy.sitemaps, `${base.origin}/sitemap.xml`, `${base.origin}/sitemap_index.xml`])].filter((value) => { try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === base.hostname } catch { return false } })
  const seenSitemaps = new Set<string>()
  if (isProductPageUrl(base.pathname) && allowed(submitted, disallowed) && await isProductCandidate(submitted)) products.add(normalizeUrl(submitted))
  if (categoryScope) await discoverFromPages()
  while (!specificProduct && sitemapQueue.length && products.size < maxProducts && seenSitemaps.size < 50) {
    const sitemap = sitemapQueue.shift()!
    if (seenSitemaps.has(sitemap)) continue
    seenSitemaps.add(sitemap)
    try {
      const xml = await fetchTextImpl(sitemap)
      await sleep(Math.max(delayMs, policy.crawlDelayMs))
      for (const location of locations(xml)) {
        const candidateUrl = normalizeUrl(location)
        if (/<sitemap|\.xml($|\?)/i.test(candidateUrl) && new URL(candidateUrl).hostname === base.hostname && new URL(candidateUrl).protocol === 'https:') sitemapQueue.push(candidateUrl)
        else if (new URL(candidateUrl).hostname === base.hostname && isProductPageUrl(candidateUrl) && inCategoryScope(candidateUrl) && allowed(candidateUrl, disallowed) && await isProductCandidate(candidateUrl)) products.add(candidateUrl)
        if (products.size >= maxProducts) break
      }
    } catch { sitemapFetchFailures += 1 }
  }
  if (!products.size && !categoryScope && !specificProduct) await discoverFromPages()
  if (!products.size) {
    const startBlocked = !allowed(submitted, disallowed)
    const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`
    const diagnostics = [
      `The crawl checked ${count(seenSitemaps.size, 'sitemap')}, ${count(visited.size, 'page')}, and ${count(candidateChecks, 'product page candidate')}.`,
      candidateFetchFailures ? `${count(candidateFetchFailures, 'candidate request')} failed.` : '',
      sitemapFetchFailures ? `${count(sitemapFetchFailures, 'sitemap request')} failed.` : '',
      pageFetchFailures ? `${count(pageFetchFailures, 'page request')} failed.` : '',
      startBlocked ? `robots.txt blocks the start path ${base.pathname || '/'}.` : '',
      'Use a category or listing URL that contains product links.',
      'If JavaScript adds links, product pages lack metadata, or URLs use another pattern, add a retailer adapter.',
      'The crawler does not bypass robots.txt.',
    ].filter(Boolean).join(' ')
    throw new Error(`We found no product URLs for ${base.hostname} from ${base.pathname || '/'}. ${diagnostics}`)
  }
  return [...products].slice(0, maxProducts)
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
