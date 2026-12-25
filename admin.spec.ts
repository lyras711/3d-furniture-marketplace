import { test, expect, type Page, type Route } from '@playwright/test'
import { products, type Product } from './src/catalog'
import { partnerFields, type Partner } from './src/partners'
import type { AdminPurchaseRequest } from './src/purchase'

test.use({ viewport: { width: 1440, height: 1000 }, contextOptions: { reducedMotion: 'reduce' }, launchOptions: { executablePath: process.env.CHROMIUM_PATH, channel: process.platform === 'darwin' ? 'chromium' : undefined, args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] }, screenshot: 'only-on-failure', trace: 'retain-on-failure' })
const origin = (process.env.TEST_URL || 'http://127.0.0.1:5174').replace(/\/$/, '')

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const idToken = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url({ iss: 'https://securetoken.google.com/forma-furniture-marketplace', aud: 'forma-furniture-marketplace', sub: 'admin-uid', user_id: 'admin-uid', email: 'ops@formivo3d.com', iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: 'password' } })}.sig`
type MockCrawlJob = { id: string; siteUrl: string; retailerId: string; maxProducts: number; delayMs: number; status: string; discoveredUrls: string[]; items: { url: string; status: string; sku: string | null; productId: string | null; artifactRoot: string | null; error: string | null; updatedAt: string }[]; currentUrl: string | null; error: string | null; createdAt: string; updatedAt: string }
type MockMetadataCrawl = { id: string; brandName: string; retailerId: string; website: string; maxProducts: number; delayMs: number; status: string; discoveredUrls: string[]; items: { url: string; productId: string | null; status: string; error: string | null; updatedAt: string }[]; currentUrl: string | null; error: string | null; createdAt: string; updatedAt: string }

function order(id: string, status: AdminPurchaseRequest['status'], createdAt: string, name: string): AdminPurchaseRequest {
  return { id, projectId: `project-${id}`, projectName: `${name}'s living room`, customer: { name, email: `${name.toLowerCase()}@example.com`, phone: '+30 210 000 0000', city: 'Athens', notes: id === 'order-1' ? 'Please deliver after 5pm.' : '' }, items: [{ id: '["sofa-haven",""]', productId: 'sofa-haven', name: 'Haven sofa', retailer: 'Minoa Studio', sku: 'SOFA-1', quantity: 1, unitPrice: 899, catalogStatus: 'Sample', availability: status === 'pending' ? 'pending' : 'available', included: true }], estimatedTotal: 899, currency: 'EUR', status, createdAt, updatedAt: createdAt, history: [{ status: 'pending', at: createdAt, by: 'customer' }], adminNotes: [] }
}

function metadataCrawl(id: string, status: string, brandName: string): MockMetadataCrawl {
  return { id, brandName, retailerId: id, website: `https://${id}.example`, maxProducts: 10, delayMs: 1000, status, discoveredUrls: [], items: [], currentUrl: null, error: null, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' }
}

function legacyCrawl(id: string, status: string, siteUrl: string): MockCrawlJob {
  return { id, siteUrl, retailerId: id, maxProducts: 10, delayMs: 1000, status, discoveredUrls: [], items: [], currentUrl: null, error: null, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' }
}

function minimalGlb() {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }] }))
  const padded = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)])
  const glb = Buffer.alloc(20 + padded.length)
  glb.write('glTF', 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(padded.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); padded.copy(glb, 20)
  return glb
}

/** Stateful stand-in for scripts/admin-server.ts so the dashboard can be driven without Firebase Admin credentials. */
async function mockBackend(page: Page, role = 'owner', seed: { jobs?: MockCrawlJob[]; catalogCrawls?: MockMetadataCrawl[]; catalogProducts?: Product[]; bulkArchiveUnavailable?: boolean } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const requests = [order('order-1', 'pending', '2026-11-01T10:00:00.000Z', 'Maria'), order('order-2', 'ready-to-place', '2026-11-02T10:00:00.000Z', 'Nikos'), order('order-3', 'delivered', '2026-10-20T10:00:00.000Z', 'Eleni')]
  let jobs = [...(seed.jobs || [])]
  let catalogCrawls = [...(seed.catalogCrawls || [])]
  const partners: Partner[] = []
  const createdCatalogProducts: Product[] = [...(seed.catalogProducts || [])]
  const edits = new Map<string, { hidden?: boolean; review?: string; deletedAt?: string; overrides?: Record<string, unknown> }>([['sofa-haven', { hidden: true, review: 'needs-info' }]])
  const reviewOf = (edit?: { hidden?: boolean; review?: string }) => edit?.hidden !== true ? 'visible' : edit.review === 'needs-info' || edit.review === 'approved' ? edit.review : 'pending'
  const texturePaths = new Map<string, string>()
  const catalog = () => ({ products: [...products.slice(0, 8), ...createdCatalogProducts].map((product) => { const edit = edits.get(product.id); return { ...product, ...edit?.overrides, permanentlyDeletable: createdCatalogProducts.some((created) => created.id === product.id), hidden: Boolean(edit?.hidden || edit?.deletedAt), deleted: Boolean(edit?.deletedAt), hasOverrides: Boolean(edit?.overrides && Object.keys(edit.overrides).length), overrides: edit?.overrides || {}, review: reviewOf(edit), updatedAt: null } }) })
  await page.route('https://identitytoolkit.googleapis.com/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('accounts:signInWithPassword')) return route.fulfill({ json: { kind: 'identitytoolkit#VerifyPasswordResponse', localId: 'admin-uid', email: 'ops@formivo3d.com', idToken, refreshToken: 'refresh', expiresIn: '3600', registered: true } })
    if (path.endsWith('accounts:lookup')) return route.fulfill({ json: { users: [{ localId: 'admin-uid', email: 'ops@formivo3d.com', emailVerified: true, providerUserInfo: [{ providerId: 'password', email: 'ops@formivo3d.com', federatedId: 'ops@formivo3d.com', rawId: 'ops@formivo3d.com' }], lastLoginAt: String(Date.now()), createdAt: String(Date.now()) }] } })
    return route.fulfill({ json: {} })
  })
  await page.route(`${origin}/api/admin/**`, async (route: Route) => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method(), body = request.postDataJSON?.() ?? null
    calls.push({ method, path, body })
    expect(request.headers().authorization).toBe(`Bearer ${idToken}`)
    const at = new Date().toISOString()
    if (path === '/api/admin/me') return route.fulfill({ json: { uid: 'admin-uid', email: 'ops@formivo3d.com', role } })
    if (path === '/api/admin/jobs' && method === 'GET') return route.fulfill({ json: jobs })
    if (path === '/api/admin/jobs' && method === 'DELETE') {
      const finished = jobs.filter((job) => ['completed', 'cancelled', 'failed'].includes(job.status))
      jobs = jobs.filter((job) => !['completed', 'cancelled', 'failed'].includes(job.status))
      return route.fulfill({ json: { deleted: finished.length, skippedActive: jobs.length } })
    }
    const deleteJobMatch = path.match(/^\/api\/admin\/jobs\/([^/]+)$/)
    if (deleteJobMatch && method === 'DELETE') {
      const index = jobs.findIndex((job) => job.id === deleteJobMatch[1])
      if (index < 0) return route.fulfill({ status: 404, json: { error: 'Not found' } })
      if (!['completed', 'cancelled', 'failed'].includes(jobs[index].status)) return route.fulfill({ status: 409, json: { error: 'Only finished crawl history can be deleted.' } })
      jobs.splice(index, 1); return route.fulfill({ json: { id: deleteJobMatch[1], deleted: true } })
    }
    if (path === '/api/admin/catalog-crawls' && method === 'GET') return route.fulfill({ json: catalogCrawls })
    if (path === '/api/admin/catalog-crawls' && method === 'POST') return route.fulfill({ status: 202, json: { id: 'crawl-1', brandName: body.brandName, status: 'queued', items: [] } })
    if (path === '/api/admin/catalog-crawls' && method === 'DELETE') {
      const finished = catalogCrawls.filter((job) => ['completed', 'failed'].includes(job.status))
      catalogCrawls = catalogCrawls.filter((job) => !['completed', 'failed'].includes(job.status))
      return route.fulfill({ json: { deleted: finished.length, skippedActive: catalogCrawls.length } })
    }
    const deleteMetadataMatch = path.match(/^\/api\/admin\/catalog-crawls\/([^/]+)$/)
    if (deleteMetadataMatch && method === 'DELETE') {
      const index = catalogCrawls.findIndex((job) => job.id === deleteMetadataMatch[1])
      if (index < 0) return route.fulfill({ status: 404, json: { error: 'Not found' } })
      if (!['completed', 'failed'].includes(catalogCrawls[index].status)) return route.fulfill({ status: 409, json: { error: 'Only finished crawl history can be deleted.' } })
      const deleteImportedData = (body as { deleteImportedData?: boolean } | null)?.deleteImportedData === true
      catalogCrawls.splice(index, 1); return route.fulfill({ json: { id: deleteMetadataMatch[1], deleted: true, productsDeleted: deleteImportedData ? 1 : 0, productsSkipped: 0, imagesDeleted: deleteImportedData ? 2 : 0 } })
    }
    if (path === '/api/admin/catalog' && method === 'GET') return route.fulfill({ json: catalog() })
    if (path === '/api/admin/catalog' && method === 'POST') {
      const input = body as Record<string, unknown>, id = 'manual-coffee-table'
      createdCatalogProducts.push({ ...input, id, tone: '#b8ab95', accent: '#816b54', status: 'Manual draft · review required', modelPath: null, variants: [], sourceImages: input.thumbnailUrl ? [String(input.thumbnailUrl)] : [] } as unknown as Product)
      edits.set(id, { hidden: true, review: 'pending' })
      return route.fulfill({ status: 201, json: { id, hidden: true, review: 'pending' } })
    }
    if (path === '/api/admin/catalog/bulk-archive' && method === 'POST') {
      if (seed.bulkArchiveUnavailable) return route.fulfill({ status: 404, json: { error: 'Not found.' } })
      const ids = (body as { ids: string[] }).ids
      for (const id of ids) edits.set(id, { ...edits.get(id), deletedAt: at })
      return route.fulfill({ json: { archived: ids.length, alreadyArchived: 0 } })
    }
    if (path === '/api/admin/catalog/permanent-delete' && method === 'POST') {
      const ids = (body as { ids: string[] }).ids
      if (ids.some((id) => !createdCatalogProducts.some((product) => product.id === id))) return route.fulfill({ status: 409, json: { error: 'Bundled products cannot be permanently deleted.' } })
      for (const id of ids) {
        const index = createdCatalogProducts.findIndex((product) => product.id === id)
        if (index >= 0) createdCatalogProducts.splice(index, 1)
        edits.delete(id)
      }
      return route.fulfill({ json: { deleted: ids.length, assetsDeleted: 0 } })
    }
    if (path === '/api/admin/users') return route.fulfill({ json: [{ uid: 'admin-uid', email: 'ops@formivo3d.com', role: 'owner', status: 'active' }] })
    if (path === '/api/admin/audit') return route.fulfill({ json: [] })
    if (path === '/api/admin/metrics') return route.fulfill({ json: { savedProjects: 12, requestsByStatus: {} } })
    if (path === '/api/admin/purchase-requests') return route.fulfill({ json: requests })
    if (path === '/api/admin/partners' && method === 'GET') return route.fulfill({ json: partners })
    if (path === '/api/admin/partners' && method === 'POST') {
      const result = partnerFields(body)
      if ('error' in result) return route.fulfill({ status: 400, json: { error: result.error } })
      const partner = { ...result.fields, id: `partner-${partners.length + 1}`, notes: [], stageHistory: [{ stage: result.fields.stage!, at, authorEmail: 'ops@formivo3d.com' }], createdAt: at, updatedAt: at } as Partner
      partners.unshift(partner); return route.fulfill({ status: 201, json: partner })
    }
    const partnerMatch = path.match(/^\/api\/admin\/partners\/([^/]+)(\/notes)?$/)
    if (partnerMatch) {
      const partner = partners.find((item) => item.id === partnerMatch[1])!
      if (partnerMatch[2]) partner.notes.push({ id: `n${partner.notes.length}`, text: body.text, at, authorEmail: 'ops@formivo3d.com' })
      else { if (body.stage !== partner.stage) partner.stageHistory.push({ stage: body.stage, at, authorEmail: 'ops@formivo3d.com' }); Object.assign(partner, body, { updatedAt: at }) }
      return route.fulfill({ json: partner })
    }
    const orderMatch = path.match(/^\/api\/admin\/purchase-requests\/([^/]+)\/(status|notes|availability)$/)
    if (orderMatch) {
      const target = requests.find((item) => item.id === orderMatch[1])!
      if (orderMatch[2] === 'status') { target.status = body.status; if (body.reason) target.cancelReason = body.reason; target.history!.push({ status: body.status, at, by: 'admin', ...(body.reason ? { note: body.reason } : {}) }) }
      if (orderMatch[2] === 'notes') target.adminNotes.push({ id: `note-${target.adminNotes.length}`, text: body.text, at, authorEmail: 'ops@formivo3d.com' })
      if (orderMatch[2] === 'availability') { target.items = target.items.map((item) => ({ ...item, availability: body.items.find((update: { id: string }) => update.id === item.id).availability })); target.status = target.items.some((item) => item.availability === 'unavailable') ? 'awaiting-user-decision' : 'ready-to-place' }
      return route.fulfill({ json: target })
    }
    const catalogMatch = path.match(/^\/api\/admin\/catalog\/([^/]+)$/)
    const textureMatch = path.match(/^\/api\/admin\/catalog\/([^/]+)\/variants\/([^/]+)\/texture$/)
    const restoreCatalogMatch = path.match(/^\/api\/admin\/catalog\/([^/]+)\/restore$/)
    if (restoreCatalogMatch && method === 'POST') { const edit = edits.get(restoreCatalogMatch[1]) || {}; delete edit.deletedAt; edits.set(restoreCatalogMatch[1], edit); return route.fulfill({ json: { id: restoreCatalogMatch[1], deleted: false } }) }
    if (catalogMatch && method === 'PATCH') {
      const edit = edits.get(catalogMatch[1]) || {}
      if (body.overrides === null) delete edit.overrides
      else edit.overrides = { ...edit.overrides, ...body.overrides }
      edits.set(catalogMatch[1], edit); return route.fulfill({ json: { id: catalogMatch[1], overrides: edit.overrides || {} } })
    }
    if (catalogMatch && method === 'DELETE') { edits.set(catalogMatch[1], { ...edits.get(catalogMatch[1]), deletedAt: at }); return route.fulfill({ json: { id: catalogMatch[1], deleted: true } }) }
    if (textureMatch && method === 'PUT') {
      const texturePath = `https://storage.googleapis.com/test/${textureMatch[1]}/${textureMatch[2]}.png`
      texturePaths.set(`${textureMatch[1]}:${textureMatch[2]}`, texturePath)
      return route.fulfill({ json: { id: textureMatch[1], variantId: textureMatch[2], texturePath } })
    }
    if (catalogMatch && method === 'PUT') { const patch = { review: body.review, hidden: body.review !== 'visible' }; edits.set(catalogMatch[1], { ...edits.get(catalogMatch[1]), ...patch }); return route.fulfill({ json: { id: catalogMatch[1], ...patch } }) }
    const refetchMatch = path.match(/^\/api\/admin\/catalog\/([^/]+)\/refetch$/)
    if (refetchMatch && method === 'POST') {
      const product = createdCatalogProducts.find((item) => item.id === refetchMatch[1])
      if (!product) return route.fulfill({ status: 422, json: { error: 'Refetch failed: not imported.' } })
      Object.assign(product, { name: `${product.name} refreshed`, price: 1690 })
      return route.fulfill({ json: { ...product, permanentlyDeletable: true, hidden: true, deleted: false, hasOverrides: false, overrides: {}, review: reviewOf(edits.get(product.id)), updatedAt: null, missingFields: ['3D model'] } })
    }
    if (catalogMatch && method === 'GET') {
      const product = [...products, ...createdCatalogProducts].find((item) => item.id === catalogMatch[1])
      if (!product) return route.fulfill({ status: 404, json: { error: 'Not found' } })
      const edit = edits.get(product.id)
      return route.fulfill({ json: { ...product, ...edit?.overrides, permanentlyDeletable: createdCatalogProducts.some((created) => created.id === product.id), variants: product.variants?.map((variant) => ({ ...variant, ...(texturePaths.has(`${product.id}:${variant.id}`) ? { texturePath: texturePaths.get(`${product.id}:${variant.id}`) } : {}) })), hidden: Boolean(edit?.hidden || edit?.deletedAt), deleted: Boolean(edit?.deletedAt), hasOverrides: Boolean(edit?.overrides && Object.keys(edit.overrides).length), overrides: edit?.overrides || {}, review: reviewOf(edit), updatedAt: null, missingFields: [] } })
    }
    return route.fulfill({ status: 404, json: { error: `Unmocked ${method} ${path}` } })
  })
  return calls
}

async function signIn(page: Page) {
  await page.goto(`${origin}/admin`)
  await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase('firebaseLocalStorageDb') })
  await page.reload()
  await page.getByLabel('Email').fill('ops@formivo3d.com')
  await page.getByLabel('Password').fill('secret-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
}

async function openCatalogBrand(page: Page, brand: string) {
  const folder = page.locator(`.admin-catalog-brand-folder[data-brand=${JSON.stringify(brand)}]`)
  if (await folder.getAttribute('open') === null) await folder.locator('summary').click()
  return folder
}

test('admin dashboard: overview routes to orders, and orders move through review, placement, notes and cancellation', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  const nav = page.getByRole('navigation', { name: 'Admin sections' })
  await expect(nav.getByRole('button')).toHaveText(['Overview', /^Orders/, 'Partners', /^Catalogue/, 'Ingestion', 'Team & audit'])
  await expect(nav.getByRole('button', { name: /Orders/ })).toContainText('2')
  await expect(page.locator('.admin-kpi', { hasText: 'orders to check' })).toContainText('1')
  await expect(page.locator('.admin-kpi', { hasText: 'saved designs' })).toContainText('12')

  await page.getByRole('button', { name: /Maria's living room/ }).click()
  await expect(page).toHaveURL(/tab=orders/)
  const detail = page.getByRole('article', { name: "Order Maria's living room" })
  await expect(detail).toContainText('Please deliver after 5pm.')
  await detail.getByRole('button', { name: 'Save availability review' }).click()
  await expect(page.getByRole('alert')).toHaveText('Mark every item available or unavailable before saving.')
  await detail.getByLabel('Availability for Haven sofa').selectOption('available')
  await detail.getByRole('button', { name: 'Save availability review' }).click()
  await expect(detail.locator('.admin-card-head .admin-pill')).toHaveText('Ready to place')
  await detail.getByRole('button', { name: 'Mark order placed' }).click()
  await expect(detail.getByRole('button', { name: 'Mark delivered' })).toBeVisible()
  await detail.getByLabel('Add a note').fill('Retailer confirmed delivery in week 48.')
  await detail.getByRole('button', { name: 'Add note' }).click()
  await expect(detail.locator('.admin-timeline').first()).toContainText('Retailer confirmed delivery in week 48.')
  await expect(detail.getByLabel('Add a note')).toHaveValue('')
  await detail.getByRole('button', { name: 'Cancel request' }).click()
  await detail.getByLabel('Reason shown to the shopper').fill('Retailer discontinued the sofa.')
  await detail.getByRole('button', { name: 'Confirm cancellation' }).click()
  await expect(detail.locator('.admin-card-head .admin-pill')).toHaveText('Cancelled')
  await expect(detail.getByRole('button', { name: /Mark|Cancel request/ })).toHaveCount(0)
  expect(calls.filter((call) => call.path.endsWith('/status')).map((call) => call.body)).toEqual([{ status: 'placed' }, { status: 'cancelled', reason: 'Retailer discontinued the sofa.' }])

  await page.getByRole('group', { name: 'Filter orders by status' }).getByRole('button', { name: /^Delivered/ }).click()
  await expect(page.locator('.admin-list-pane .admin-list-row')).toHaveCount(1)
  await page.getByRole('button', { name: /^All/ }).click()
  await page.getByLabel('Search orders').fill('nikos')
  await expect(page.locator('.admin-list-pane .admin-list-row')).toHaveCount(1)
  await page.getByLabel('Search orders').fill('')
  await page.getByRole('button', { name: /Nikos's living room/ }).click()
  await page.screenshot({ path: '/tmp/forma-admin-orders-desktop.png', fullPage: true })
})

test('admin dashboard: partners pipeline and catalogue visibility/review', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Partners' }).click()
  await page.getByRole('button', { name: 'Add partner' }).click()
  const form = page.getByRole('region', { name: 'New partner' })
  await form.getByLabel('Company').fill('Polihome')
  await form.getByLabel('Contact email').fill('b2b@polihome.example')
  await form.getByLabel('Catalogue retailer id').fill('polihome')
  await form.getByRole('button', { name: 'Create partner' }).click()
  const partner = page.getByRole('region', { name: 'Partner Polihome' })
  await expect(partner.locator('.admin-card-head .admin-pill')).toHaveText('Lead')
  await partner.getByLabel('Stage').selectOption('negotiating')
  await partner.getByRole('button', { name: 'Save changes' }).click()
  await expect(partner.locator('.admin-card-head .admin-pill')).toHaveText('Negotiating')
  await expect(partner.locator('.admin-timeline').last()).toContainText('Negotiating')
  await partner.getByLabel('Add a note').fill('Sent pilot terms.')
  await partner.getByRole('button', { name: 'Add note' }).click()
  await expect(partner.locator('.admin-timeline').first()).toContainText('Sent pilot terms.')
  await page.screenshot({ path: '/tmp/forma-admin-partners-desktop.png', fullPage: true })

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await openCatalogBrand(page, 'Noma Home')
  await expect(page.locator('.admin-catalog-table tbody tr')).toHaveCount(8)
  await page.getByLabel('Filter by status').selectOption('needs-info')
  await expect(page.locator('.admin-catalog-table tbody tr')).toHaveCount(1)
  await page.getByLabel('Filter by status').selectOption('all')
  await expect(page.locator('.admin-catalog-table th')).not.toContainText(['Visibility'])
  await expect(page.getByRole('button', { name: /^(?:Hide|Show) / })).toHaveCount(0)
  const status = page.getByLabel('Status for Haven three-seat sofa')
  await expect(status.locator('option')).toHaveText(['Need info', 'Pending review', 'Approved', 'Visible'])
  await status.selectOption('visible')
  await expect(status).toHaveValue('visible')
  await expect(page.locator('#catalog-sofa-haven')).not.toHaveClass(/admin-row-muted/)
  page.once('dialog', (dialog) => void dialog.accept())
  await status.selectOption('approved')
  await expect(status).toHaveValue('approved')
  await expect(page.locator('#catalog-sofa-haven')).toHaveClass(/admin-row-muted/)
  expect(calls.filter((call) => call.path.startsWith('/api/admin/catalog/')).map((call) => call.body)).toEqual([{ review: 'visible' }, { review: 'approved' }])
  await expect(page.locator('.admin-catalog-brand-folders')).not.toContainText('Edit')
  await page.screenshot({ path: '/tmp/forma-admin-catalogue-desktop.png', fullPage: true })
})

test('viewer accounts only see read-only sections', async ({ page }) => {
  await mockBackend(page, 'viewer', { catalogCrawls: [metadataCrawl('crawl-viewer', 'failed', 'Viewer retailer')], jobs: [legacyCrawl('legacy-viewer', 'completed', 'https://viewer.example')] })
  await signIn(page)
  await expect(page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button')).toHaveText(['Overview', /^Catalogue/, 'Ingestion'])
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await expect(page.locator('.admin-catalog-table select')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Hide / })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add product' })).toHaveCount(0)
  await expect(page.getByLabel('Select all visible products')).toHaveCount(0)
  await openCatalogBrand(page, 'Noma Home')
  await page.getByRole('link', { name: /Haven three-seat sofa/ }).click()
  await expect(page.getByRole('button', { name: 'Archive product' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Permanently delete product' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Edit catalogue metadata' })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Ingestion' }).click()
  await expect(page.getByRole('button', { name: /Delete .* crawl/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Clear finished .* crawls/ })).toHaveCount(0)
})

test('the whole catalogue product slot opens its detail page', async ({ page }) => {
  await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await openCatalogBrand(page, 'Noma Home')
  await page.locator('#catalog-sofa-haven .product-thumb').click()
  await expect(page).toHaveURL(/\/admin\/catalog\/sofa-haven/)
  await page.goBack()
  await openCatalogBrand(page, 'Noma Home')
  await expect(page.locator('#catalog-sofa-haven')).toBeVisible()
  await page.locator('#catalog-sofa-haven td:nth-child(4)').click()
  await expect(page).toHaveURL(/\/admin\/catalog\/sofa-haven/)
})

test('catalogue opens a separate product details page with metadata and model preview upload input', async ({ page }) => {
  await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await openCatalogBrand(page, 'Noma Home')
  await page.getByRole('link', { name: /Haven three-seat sofa/ }).click()
  await expect(page).toHaveURL(/\/admin\/catalog\/sofa-haven/)
  await expect(page.getByRole('heading', { name: 'Haven three-seat sofa' })).toBeVisible()
  await expect(page.getByText('No GLB uploaded yet.')).toBeVisible()
  await expect(page.getByLabel(/Replace 3D model/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Permanently delete product' })).toHaveCount(0)
  const glb = minimalGlb()
  await page.getByLabel(/Replace 3D model/).setInputFiles({ name: 'preview.glb', mimeType: 'model/gltf-binary', buffer: glb })
  await expect(page.getByRole('button', { name: 'Upload this model' })).toBeVisible()
  await expect(page.locator('.admin-model-preview canvas')).toBeVisible()
  await page.screenshot({ path: '/tmp/formivo-catalog-detail-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-catalog-detail-mobile.png', fullPage: true })
})

test('admins can edit, archive and restore a bundled catalogue product', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  page.on('dialog', (dialog) => void dialog.accept())
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await openCatalogBrand(page, 'Noma Home')
  await page.getByRole('link', { name: /Haven three-seat sofa/ }).click()
  await page.getByLabel('Product name').fill('Haven sofa edited')
  await page.getByLabel('Width (cm)').fill('225')
  await page.getByRole('button', { name: 'Save metadata' }).click()
  await expect(page.getByRole('heading', { name: 'Haven sofa edited' })).toBeVisible()
  expect(calls.find((call) => call.method === 'PATCH' && call.path === '/api/admin/catalog/sofa-haven')?.body).toMatchObject({ overrides: { name: 'Haven sofa edited', width: 225 } })

  await page.getByRole('button', { name: 'Archive product' }).click()
  await expect(page.getByText('Archived', { exact: true })).toBeVisible()
  expect(calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/catalog/sofa-haven')).toBe(true)
  await page.getByRole('button', { name: 'Restore product' }).click()
  await expect(page.getByRole('button', { name: 'Archive product' })).toBeVisible()
  expect(calls.some((call) => call.method === 'POST' && call.path === '/api/admin/catalog/sofa-haven/restore')).toBe(true)
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-edit-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-edit-mobile.png', fullPage: true })
})

test('admins can multi-select products and archive them together', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await page.getByLabel('Select all visible products').check()
  await expect(page.getByText('8 selected', { exact: true })).toBeVisible()
  await page.getByLabel('Select all visible products').uncheck()

  const selected = products.slice(0, 2)
  for (const brand of new Set(selected.map((product) => product.brand))) await openCatalogBrand(page, brand)
  for (const product of selected) await page.getByLabel(`Select ${product.name}`).check()
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Archive selected' }).click()
  await expect(page.getByRole('status')).toContainText('2 products archived')
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog/bulk-archive')?.body).toEqual({ ids: selected.map((product) => product.id) })
  for (const product of selected) await expect(page.locator(`#catalog-${product.id}`)).toContainText('Archived')
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-bulk-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-bulk-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})

test('admins can open a brand folder and archive its products', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()

  const brand = 'Noma Home', brandItems = products.slice(0, 8).filter((product) => product.brand === brand)
  const folder = page.locator(`.admin-catalog-brand-folder[data-brand="${brand}"]`)
  await expect(folder).toBeVisible()
  await folder.locator('summary').click()
  for (const product of brandItems) await expect(folder.locator(`#catalog-${product.id}`)).toBeVisible()
  await page.screenshot({ path: '/tmp/formivo-admin-brand-folder-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-admin-brand-folder-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.setViewportSize({ width: 1440, height: 1000 })

  page.once('dialog', (dialog) => void dialog.accept())
  await folder.getByRole('button', { name: /Archive brand/ }).click()
  await expect(page.getByRole('status')).toContainText(`${brandItems.length} products archived`)
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog/bulk-archive')?.body).toEqual({ ids: brandItems.map((product) => product.id) })
})

test('admins can permanently delete imported products from a brand folder', async ({ page }) => {
  const imported: Product = { ...products[0], id: 'imported-brand-item', name: 'Imported chair', brand: 'Test Brand' }
  const calls = await mockBackend(page, 'owner', { catalogProducts: [imported] })
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  const folder = await openCatalogBrand(page, 'Test Brand')
  await expect(folder.getByRole('button', { name: 'Delete brand permanently (1)' })).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-admin-permanent-delete-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/forma-admin-permanent-delete-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  page.once('dialog', (dialog) => void dialog.accept('DELETE'))
  await folder.getByRole('button', { name: 'Delete brand permanently (1)' }).click()
  await expect(page.getByRole('status')).toContainText('1 product permanently deleted')
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog/permanent-delete')?.body).toEqual({ ids: ['imported-brand-item'], confirmation: 'DELETE' })
  await expect(page.getByText('Imported chair')).toHaveCount(0)
})

test('bulk archive reports when the deployed API does not support the route', async ({ page }) => {
  await mockBackend(page, 'owner', { bulkArchiveUnavailable: true })
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await page.getByLabel('Select all visible products').check()
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Archive selected' }).click()
  await expect(page.getByRole('alert')).toContainText('bulk-archive route is missing')
})

test('admins can manually create a hidden catalogue product draft', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await page.getByRole('button', { name: 'Add product' }).click()
  const form = page.getByRole('region', { name: 'New catalogue product' })
  await form.getByLabel('Product name').fill('Studio coffee table')
  await form.getByLabel('Brand').fill('Formivo')
  await form.getByLabel('Retailer').fill('Formivo')
  await form.getByLabel('SKU (optional)').fill('TABLE-01')
  await form.getByLabel('Product group').selectOption('Tables')
  await form.getByLabel('Category').fill('Coffee tables')
  await form.getByLabel('Width (cm)').fill('120')
  await form.getByLabel('Depth (cm)').fill('65')
  await form.getByLabel('Height (cm)').fill('42')
  await form.getByLabel('Price (€; optional)').fill('399')
  await form.getByLabel('Source product URL (optional)').fill('https://formivo3d.com/studio-table')
  await form.getByLabel('Thumbnail image URL (optional)').fill('https://images.example/studio-table.jpg')
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-create-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-admin-catalog-create-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await form.getByRole('button', { name: 'Create product' }).click()
  await expect(page).toHaveURL(/\/admin\/catalog\/manual-coffee-table$/)
  await expect(page.getByRole('heading', { name: 'Studio coffee table' })).toBeVisible()
  await expect(page.getByText('No GLB uploaded yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Permanently delete product' })).toBeVisible()
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog')?.body).toEqual({
    name: 'Studio coffee table', brand: 'Formivo', retailer: 'Formivo', sku: 'TABLE-01', group: 'Tables',
    category: 'Coffee tables', width: 120, depth: 65, height: 42, price: 399,
    sourceUrl: 'https://formivo3d.com/studio-table', thumbnailUrl: 'https://images.example/studio-table.jpg',
  })
  page.once('dialog', (dialog) => void dialog.accept('Studio coffee table'))
  await page.getByRole('button', { name: 'Permanently delete product' }).click()
  await expect(page).toHaveURL(/\/admin\?tab=catalogue/)
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog/permanent-delete')?.body).toEqual({ ids: ['manual-coffee-table'], confirmation: 'DELETE' })
})

test('admins can preview and save a texture independently for a product variant', async ({ page }) => {
  const calls = await mockBackend(page)
  const product = products.find((item) => item.variants?.length && item.modelPath)!
  const variant = product.variants![0]
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4XcAAAAASUVORK5CYII=', 'base64')
  await page.route('https://storage.googleapis.com/**', (route) => route.fulfill({ status: 200, body: route.request().url().endsWith('.png') ? png : minimalGlb(), contentType: route.request().url().endsWith('.png') ? 'image/png' : 'model/gltf-binary', headers: { 'access-control-allow-origin': '*' } }))
  await signIn(page)
  await page.goto(`${origin}/admin/catalog/${encodeURIComponent(product.id)}`)
  await expect(page.getByRole('heading', { name: 'Colour variant textures' })).toBeVisible()
  const variantCard = page.locator('.admin-variant-texture').filter({ hasText: variant.name })
  await variantCard.getByLabel(/Texture image/).setInputFiles({ name: 'fabric.png', mimeType: 'image/png', buffer: png })
  await expect(variantCard.getByRole('img', { name: `${variant.name} texture preview` })).toBeVisible()
  await expect(page.getByRole('button', { name: `Save ${variant.name} texture` })).toBeVisible()
  await page.getByRole('button', { name: `Save ${variant.name} texture` }).click()
  await expect(page.getByRole('img', { name: `${variant.name} texture preview` })).toHaveAttribute('src', `https://storage.googleapis.com/test/${product.id}/${variant.id}.png`)
  const call = calls.find((item) => item.method === 'PUT' && item.path.endsWith(`/variants/${variant.id}/texture`))
  expect(call?.body).toMatchObject({ mimeType: 'image/png', materialName: '' })
  expect((call?.body as { data?: string })?.data).toBeTruthy()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: '/tmp/formivo-variant-texture-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-variant-texture-mobile.png', fullPage: true })
})

test('ingestion submits a metadata crawl from a retailer category URL', async ({ page }) => {
  const calls = await mockBackend(page)
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Ingestion' }).click()
  await page.getByLabel('Brand name').fill('Acme Furniture')
  const categoryUrl = 'https://www.epipla1.gr/tapetsarismena-epipla/kanapedes?_gl=campaign'
  await page.getByLabel('Website or category URL').fill(categoryUrl)
  await page.getByRole('button', { name: 'Start metadata crawl' }).click()
  await expect.poll(() => calls.find((call) => call.method === 'POST' && call.path === '/api/admin/catalog-crawls')?.body).toEqual({ website: categoryUrl, brandName: 'Acme Furniture', retailerId: 'Acme Furniture', maxProducts: 100, delayMs: 1000 })
  await page.screenshot({ path: '/tmp/formivo-catalog-ingestion-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/formivo-catalog-ingestion-mobile.png', fullPage: true })
})

test('ingestion shows the result and missing details of every crawled product', async ({ page }) => {
  const crawl = { ...metadataCrawl('crawl-results', 'completed', 'Results retailer'), items: [
    { url: 'https://shop.example/orion', productId: 'shop-orion', name: 'Orion sofa', missing: [], status: 'saved', error: null, updatedAt: '2026-12-22T10:00:00.000Z' },
    { url: 'https://shop.example/nova', productId: 'shop-nova', name: 'Nova sofa', missing: ['height'], status: 'updated', error: null, updatedAt: '2026-12-22T10:00:00.000Z' },
    { url: 'https://shop.example/gone', productId: null, status: 'failed', error: 'The retailer refused this page (HTTP 403).', updatedAt: '2026-12-22T10:00:00.000Z' },
  ] }
  await mockBackend(page, 'editor', { catalogCrawls: [crawl] })
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Ingestion' }).click()
  await expect(page.getByText('1 saved · 1 updated · 0 duplicates skipped · 1 failed')).toBeVisible()
  await page.getByText('Show product results').click()
  await expect(page.getByRole('link', { name: 'Orion sofa' })).toHaveAttribute('href', '/admin/catalog/shop-orion')
  await expect(page.getByText('Not on the retailer page: height')).toBeVisible()
  await expect(page.getByText('The retailer refused this page (HTTP 403).')).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-admin-crawl-results-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({ path: '/tmp/forma-admin-crawl-results-mobile.png', fullPage: true })
})

test('admins can delete and clear finished crawl history without deleting products or active jobs', async ({ page }) => {
  const calls = await mockBackend(page, 'owner', {
    catalogCrawls: [
      metadataCrawl('crawl-old', 'failed', 'Old retailer'),
      metadataCrawl('crawl-linked', 'completed', 'Linked retailer'),
      metadataCrawl('crawl-newer', 'completed', 'Finished retailer'),
      metadataCrawl('crawl-active', 'running', 'Active retailer'),
    ],
    jobs: [
      legacyCrawl('legacy-old', 'completed', 'https://old.example'),
      legacyCrawl('legacy-clear', 'failed', 'https://finished.example'),
      legacyCrawl('legacy-active', 'running', 'https://active.example'),
    ],
  })
  await signIn(page)
  page.on('dialog', (dialog) => void dialog.accept())
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Ingestion' }).click()
  await page.screenshot({ path: '/tmp/forma-admin-crawl-history-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/forma-admin-crawl-history-mobile.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1000 })

  const metadataList = page.locator('.admin-job-list').nth(0)
  await expect(metadataList.getByRole('button', { name: 'Delete Active retailer crawl' })).toBeDisabled()
  await metadataList.getByRole('button', { name: 'Delete Old retailer crawl' }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.getByRole('button', { name: 'Delete history only' }).click()
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/catalog-crawls/crawl-old' && JSON.stringify(call.body) === '{"deleteImportedData":false}')).toBe(true)
  await expect(metadataList).not.toContainText('Old retailer')
  await expect(metadataList).toContainText('Linked retailer')

  await metadataList.getByRole('button', { name: 'Delete Linked retailer crawl' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('Uploaded 3D models and textures are preserved')
  await page.screenshot({ path: '/tmp/forma-admin-crawl-delete-choice-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/forma-admin-crawl-delete-choice-mobile.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Delete linked drafts and images' }).click()
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/catalog-crawls/crawl-linked' && JSON.stringify(call.body) === '{"deleteImportedData":true}')).toBe(true)
  await expect(page.getByRole('status')).toContainText('1 linked product drafts')
  await expect(metadataList).not.toContainText('Linked retailer')

  await page.getByRole('button', { name: 'Clear finished metadata crawls' }).click()
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/catalog-crawls')).toBe(true)
  await expect(metadataList).not.toContainText('Finished retailer')
  await expect(metadataList).toContainText('Active retailer')

  const legacyList = page.locator('.admin-job-list').nth(1)
  await legacyList.getByRole('button', { name: 'Delete legacy-old crawl' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('This release can remove only the crawl history')
  await expect(page.getByRole('button', { name: 'Delete linked drafts and images' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete history only' }).click()
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/jobs/legacy-old' && JSON.stringify(call.body) === '{"deleteImportedData":false}')).toBe(true)
  await expect(legacyList).not.toContainText('https://old.example')
  await page.getByRole('button', { name: 'Clear finished legacy crawls' }).click()
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/admin/jobs')).toBe(true)
  await expect(legacyList).not.toContainText('https://finished.example')
  await expect(legacyList).toContainText('https://active.example')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await expect(page.locator('.admin-catalog-brand-folders')).toContainText('Haven three-seat sofa')
})

test.describe('compact admin', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  test('orders open as a full-width detail with a way back', async ({ page }) => {
    await mockBackend(page)
    await signIn(page)
    await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Orders/ }).click()
    await page.getByRole('button', { name: /Maria's living room/ }).click()
    await expect(page.locator('.admin-list-pane')).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: '/tmp/forma-admin-orders-375.png', fullPage: true })
    await page.getByRole('button', { name: '← All orders' }).click()
    await expect(page.locator('.admin-list-pane')).toBeVisible()
    await page.screenshot({ path: '/tmp/forma-admin-overview-375.png', fullPage: true })
  })
})

test('profile sign-in offers a password reset and new accounts get a confirmation email', async ({ page }) => {
  const oob: { requestType: string; email?: string; continueUrl?: string }[] = []
  await page.route('https://identitytoolkit.googleapis.com/**', (route) => {
    const path = new URL(route.request().url()).pathname, body = route.request().postDataJSON?.() ?? {}
    if (path.endsWith('accounts:sendOobCode')) { oob.push(body); return route.fulfill({ json: { email: body.email || 'new@example.com' } }) }
    if (path.endsWith('accounts:signUp')) return route.fulfill({ json: { localId: 'new-uid', email: body.email, idToken, refreshToken: 'refresh', expiresIn: '3600' } })
    if (path.endsWith('accounts:lookup')) return route.fulfill({ json: { users: [{ localId: 'new-uid', email: 'new@example.com', emailVerified: false, providerUserInfo: [{ providerId: 'password', email: 'new@example.com' }] }] } })
    if (path.includes('passwordPolicy')) return route.fulfill({ json: { customStrengthOptions: { minPasswordLength: 8, containsNumericCharacter: true }, enforcementState: 'ENFORCE', allowedNonAlphanumericCharacters: [], schemaVersion: 1 } })
    return route.fulfill({ json: {} })
  })
  await page.route(`${origin}/api/account/**`, (route) => route.fulfill({ json: [] }))
  await page.goto(`${origin}/profile`)
  await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase('firebaseLocalStorageDb') })
  await page.reload()
  await page.getByRole('button', { name: 'Forgot password?' }).click()
  await expect(page.getByRole('alert')).toContainText('Enter your email address first')
  await page.getByLabel('Email').fill('maria@example.com')
  await page.getByRole('button', { name: 'Forgot password?' }).click()
  await expect(page.getByRole('status')).toHaveText('If an account exists for maria@example.com, a reset link is on its way.')
  await page.getByRole('button', { name: 'New to Formivo? Create an account' }).click()
  await expect(page.getByText('At least 8 characters, including a number.')).toBeVisible()
  await page.getByLabel('Email').fill('new@example.com')
  await page.getByLabel('Password').fill('room-planner-1')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('Confirm your email address using the link we sent to new@example.com.')).toBeVisible()
  expect(oob.map((item) => item.requestType)).toEqual(['PASSWORD_RESET', 'VERIFY_EMAIL'])
  expect(oob.every((item) => item.continueUrl === `${origin}/profile`)).toBe(true)
})

test('products hidden by an admin leave the planner catalogue', async ({ page }) => {
  await page.route(`${origin}/api/catalog/products`, (route) => route.fulfill({ json: { products, hidden: ['sofa-haven'] } }))
  await page.goto(`${origin}/planner`)
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.getByRole('button', { name: /Open my home/ }).click()
  await page.getByRole('button', { name: 'Furniture', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(products.length - 1)
  await page.getByPlaceholder('Search products').fill('Haven')
  await expect(page.getByText('No products found')).toBeVisible()
})

test('catalogue detail shows the product image, downloads assets, and refetches metadata', async ({ page }) => {
  const imported = { ...products[0], id: 'galanis-330', name: 'Vertigo corner sofa', brand: 'Galanis', retailer: 'Galanis', sku: '330', sourceUrl: 'https://galanis-inhouse.gr/products/330-vertigo/', thumbnailPath: 'https://storage.googleapis.com/test/hero.png', sourceImages: ['https://storage.googleapis.com/test/hero.png', 'https://storage.googleapis.com/test/side.png'], modelPath: 'https://storage.googleapis.com/test/model.glb', variants: [] } as Product
  const calls = await mockBackend(page, 'owner', { catalogProducts: [imported] })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await page.route('https://storage.googleapis.com/test/**', (route) => route.request().url().endsWith('.glb')
    ? route.fulfill({ body: minimalGlb(), headers: { 'content-type': 'model/gltf-binary', 'access-control-allow-origin': '*' } })
    : route.fulfill({ body: png, headers: { 'content-type': 'image/png', 'access-control-allow-origin': '*' } }))
  await signIn(page)
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: /Catalogue/ }).click()
  await openCatalogBrand(page, 'Galanis')
  await page.getByRole('link', { name: /Vertigo corner sofa/ }).click()
  await expect(page.getByRole('img', { name: 'Vertigo corner sofa product' })).toBeVisible()
  await expect(page.getByLabel('Product status')).toHaveValue('visible')
  let download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download image', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('galanis-330.png')
  download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download GLB' }).click()
  expect((await download).suggestedFilename()).toBe('galanis-330.glb')
  download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download image 2' }).click()
  expect((await download).suggestedFilename()).toBe('galanis-330-2.png')
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Refetch metadata' }).click()
  await expect(page.getByRole('heading', { name: 'Vertigo corner sofa refreshed' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Metadata refetched' })).toContainText('3D model')
  expect(calls.some((call) => call.method === 'POST' && call.path === '/api/admin/catalog/galanis-330/refetch')).toBe(true)
  await page.screenshot({ path: '/tmp/forma-admin-product-detail-desktop.png', fullPage: true })
})
