import { test, expect, type Page } from '@playwright/test'
import { emptyProject, wallFromPoints } from './src/editor'

test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { executablePath: process.env.CHROMIUM_PATH, channel: process.platform === 'darwin' ? 'chromium' : undefined, args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] }, screenshot: 'only-on-failure', trace: 'retain-on-failure' })
const url = `${(process.env.TEST_URL || 'http://127.0.0.1:5174').replace(/\/$/, '')}/planner`
const square = [[-2.5, -2.5], [2.5, -2.5], [2.5, 2.5], [-2.5, 2.5]]
const frame = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const save = async (page: Page) => {
  const button = page.getByRole('button', { name: 'Save project', exact: true }), menu = page.getByRole('button', { name: 'Menu', exact: true })
  const more = page.getByRole('button', { name: 'More', exact: true })
  await more.or(menu).first().waitFor()
  if (await menu.isVisible()) await menu.click()
  else await more.click()
  await button.click()
  return page.evaluate(() => JSON.parse(localStorage.getItem('forma-room-planner-project')!))
}
async function gridPoint(page: Page, x: number, z: number) {
  await frame(page)
  const canvas = page.locator('canvas'), box = (await canvas.boundingBox())!
  const [cx, cz, zoom] = await canvas.evaluate((element) => ['planX', 'planZ', 'planZoom'].map((key) => Number((element as HTMLElement).dataset[key])))
  if (!Number.isFinite(zoom)) throw new Error('gridPoint needs the plan view')
  return { x: box.x + box.width / 2 + (x - cx) * zoom, y: box.y + box.height / 2 + (z - cz) * zoom }
}
async function segment(page: Page, a: number[], b: number[]) {
  await frame(page)
  const start = await gridPoint(page, a[0], a[1]), end = await gridPoint(page, b[0], b[1])
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 12 })
  await page.mouse.up()
  await frame(page)
}
async function tapPoint(page: Page, point: number[]) {
  const position = await gridPoint(page, point[0], point[1])
  await page.touchscreen.tap(position.x, position.y)
  await frame(page)
}
async function touchDrag(page: Page, start: { x: number; y: number }, end: { x: number; y: number }) {
  const session = await page.context().newCDPSession(page)
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y }] })
  for (let step = 1; step <= 8; step++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + (end.x - start.x) * step / 8, y: start.y + (end.y - start.y) * step / 8 }] })
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await session.detach()
  await frame(page)
}
type TouchPoint = { x: number; y: number }
async function pinch(page: Page, first: TouchPoint, second: TouchPoint, firstLead = 0) {
  const session = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: (TouchPoint & { id: number })[]) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', [{ ...first, id: 0 }])
  const lead = { x: first.x + firstLead, y: first.y + firstLead }
  for (let step = 1; step <= 4 && firstLead; step++) await touch('touchMove', [{ x: first.x + firstLead * step / 4, y: first.y + firstLead * step / 4, id: 0 }])
  await touch('touchStart', [{ ...lead, id: 0 }, { ...second, id: 1 }])
  for (let step = 1; step <= 8; step++) await touch('touchMove', [{ x: lead.x - step * 6, y: lead.y - step * 6, id: 0 }, { x: second.x + step * 6, y: second.y + step * 6, id: 1 }])
  await touch('touchEnd', [])
  await session.detach()
  await frame(page)
}
async function twist(page: Page, centre: TouchPoint, degrees: number, radius = 70, onMove?: () => Promise<void>) {
  const session = await page.context().newCDPSession(page)
  const at = (angle: number) => [0, Math.PI].map((offset, id) => ({ x: centre.x + Math.cos(angle + offset) * radius, y: centre.y + Math.sin(angle + offset) * radius, id }))
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: (TouchPoint & { id: number })[]) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', [at(0)[0]])
  await touch('touchStart', at(0))
  for (let step = 1; step <= 12; step++) { await touch('touchMove', at(degrees * Math.PI / 180 * step / 12)); if (step === 6) await onMove?.() }
  await touch('touchEnd', [])
  await session.detach()
  await frame(page)
}
/** Leaves the start screen for the empty drawing grid. */
async function drawFromStart(page: Page) {
  const start = page.getByRole('region', { name: 'Start your home' })
  if (await start.isVisible()) await start.getByRole('button', { name: 'Draw walls' }).click()
  await frame(page)
}
/** Opens wall editing if needed and picks a drawing tool. */
async function pickTool(page: Page, name: string) {
  await drawFromStart(page)
  const tool = page.getByRole('button', { name, exact: true })
  if (!await tool.isVisible()) await page.getByRole('button', { name: 'Edit walls' }).click()
  await tool.click()
  await frame(page)
}
const furniture = async (page: Page) => {
  if (await page.getByLabel('Search products').isVisible()) return
  await page.getByRole('button', { name: 'Furniture', exact: true }).click()
  // The canvas gets narrower and the plan refits.
  await expect.poll(async () => (await page.locator('canvas').boundingBox())!.x).toBeGreaterThan(100)
  await page.waitForTimeout(300)
}
const more = async (page: Page, name: string) => { await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('group', { name: 'More options' }).getByRole('button', { name, exact: true }).click() }
async function build(page: Page, points = square) {
  await drawFromStart(page)
  await pickTool(page, 'Wall')
  for (let i = 0; i < points.length; i++) await segment(page, points[i], points[(i + 1) % points.length])
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await furniture(page)
}

test.beforeEach(async ({ page }) => {
  await page.goto(url)
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await expect(page.locator('canvas')).toBeVisible()
  await expect(page.locator('canvas')).toHaveAttribute('data-scene-ready', 'true')
  await frame(page)
})

test('render studio preserves the project and exports the actual interior canvas', async ({ page }) => {
  test.setTimeout(120000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await drawFromStart(page)
  await expect(page.getByRole('button', { name: 'Photo', exact: true })).toBeDisabled()
  await build(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  const before = await save(page)
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'Render studio', exact: true })
  await expect(studio.locator('canvas')).toHaveAttribute('data-render-ready', 'true', { timeout: 60000 })
  await expect(studio.getByText('Sample geometry · not retailer-accurate models')).toBeVisible()
  await studio.getByLabel('Exposure').fill('1.4')
  await studio.getByLabel('Camera position').selectOption('1')
  const download = page.waitForEvent('download')
  await studio.getByRole('button', { name: 'Save PNG' }).click()
  expect((await download).suggestedFilename()).toBe('formivo-interior.png')
  const modelDownload = page.waitForEvent('download')
  await studio.getByRole('button', { name: 'Download GLB', exact: true }).click()
  const modelStream = await (await modelDownload).createReadStream(), modelChunks: Buffer[] = []
  for await (const chunk of modelStream!) modelChunks.push(Buffer.from(chunk))
  const modelBytes = Buffer.concat(modelChunks)
  expect(modelBytes.toString('ascii', 0, 4)).toBe('glTF')
  expect(modelBytes.readUInt32LE(8)).toBe(modelBytes.length)
  await studio.getByRole('button', { name: 'Path traced', exact: true }).click()
  await expect.poll(async () => Number(await studio.locator('canvas').getAttribute('data-samples')), { timeout: 60000 }).toBeGreaterThan(0)
  await studio.getByRole('button', { name: 'Back to editor' }).click()
  await expect(studio).toHaveCount(0)
  expect(await save(page)).toEqual(before)
  expect(errors).toEqual([])
})

test('walkthrough supports keyboard and touch movement without changing the room project', async ({ page }) => {
  test.setTimeout(120000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await build(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  const before = await save(page)
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'Render studio', exact: true }), canvas = studio.locator('canvas')
  await expect(canvas).toHaveAttribute('data-render-ready', 'true', { timeout: 60000 })
  await studio.getByRole('button', { name: 'Walk through', exact: true }).click()
  await expect(canvas).toHaveAttribute('data-walk-ready', 'true')
  const start = await canvas.getAttribute('data-walk-position')
  await page.keyboard.down('ArrowUp')
  await page.waitForTimeout(350)
  await page.keyboard.up('ArrowUp')
  await expect.poll(() => canvas.getAttribute('data-walk-position')).not.toBe(start)
  await expect(studio.getByRole('group', { name: 'Walk controls' })).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-walkthrough-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(studio.getByRole('button', { name: 'Move forward' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({ path: '/tmp/forma-walkthrough-mobile.png', fullPage: true })
  await studio.getByRole('button', { name: 'Studio', exact: true }).click()
  await expect(studio.getByRole('button', { name: 'Live preview', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(studio).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('forma-room-planner-project')!))).toEqual(before)
  expect(errors).toEqual([])
})

test('unsupported path tracing keeps a usable live preview', async ({ page }) => {
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.getExtension as (this: WebGL2RenderingContext, name: string) => unknown
    WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) { return name === 'EXT_color_buffer_float' ? null : original.call(this, name) } as typeof WebGL2RenderingContext.prototype.getExtension
  })
  await page.reload()
  await expect(page.locator('canvas')).toHaveAttribute('data-scene-ready', 'true')
  await build(page)
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'Render studio', exact: true })
  await expect(studio.locator('canvas')).toHaveAttribute('data-render-ready', 'true', { timeout: 60000 })
  await studio.getByRole('button', { name: 'Path traced', exact: true }).click()
  await expect(studio.getByRole('status')).toContainText('Path tracing unavailable')
  await expect(studio.getByRole('button', { name: 'Save PNG' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(studio).toHaveCount(0)
})

test('daylight study renders at desktop and mobile widths with local assets', async ({ page }) => {
  test.setTimeout(180000)
  const project = emptyProject('Daylight study')
  const corners = [{ x: -3, z: -2.5 }, { x: 3, z: -2.5 }, { x: 3, z: 2.5 }, { x: -3, z: 2.5 }]
  project.features = corners.map((a, i) => wallFromPoints(`wall-${i}`, a, corners[(i + 1) % 4], 2.8))
  project.features.push({ id: 'window', type: 'window', wallId: 'wall-3', wallOffset: 0, x: -3, z: 0, rotation: Math.PI / 2, width: 4, height: 2.4, sillHeight: 0.15 })
  project.objects = [
    { id: 'sofa', productId: 'sofa-haven', x: -0.3, z: -1.9, rotation: 0 },
    { id: 'rug', productId: 'rug-loom', x: -0.3, z: -0.85, rotation: 0 },
    { id: 'table', productId: 'table-arc', x: -0.3, z: -0.6, rotation: 0 },
    { id: 'lamp', productId: 'lamp-halo', x: 1.2, z: -1.9, rotation: 0 },
    { id: 'tree', productId: 'plant-olive', x: -2.5, z: -2.1, rotation: 0 },
    { id: 'console', productId: 'unit-line', x: 2.7, z: -0.4, rotation: -Math.PI / 2 },
  ]
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate((data) => localStorage.setItem('forma-room-planner-project', JSON.stringify(data)), project)
  await page.reload()
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'Render studio', exact: true }), canvas = studio.locator('canvas')
  await expect(canvas).toHaveAttribute('data-render-ready', 'true', { timeout: 60000 })
  await page.screenshot({ path: '/tmp/forma-studio-desktop-live.png', fullPage: true })
  await studio.getByRole('button', { name: 'Path traced', exact: true }).click()
  await expect.poll(async () => Number(await canvas.getAttribute('data-samples')), { timeout: 120000 }).toBeGreaterThanOrEqual(256)
  await page.screenshot({ path: '/tmp/forma-studio-desktop-traced.png', fullPage: true })
  await studio.getByRole('button', { name: 'Live preview', exact: true }).click()
  await page.setViewportSize({ width: 375, height: 812 })
  await studio.getByLabel('Camera position').selectOption('1')
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-studio-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.keyboard.press('Escape')
  await expect(studio).toHaveCount(0)
  await page.screenshot({ path: '/tmp/forma-editor-mobile.png', fullPage: true })
  expect(errors).toEqual([])
})

test('new visitors start with one sentence, and drawing by hand opens an empty saved plan', async ({ page }) => {
  const start = page.getByRole('region', { name: 'Start your home' })
  await expect(start.getByRole('button', { name: /Open my home/ })).toBeVisible()
  await expect(start.getByRole('button', { name: 'Upload plan or photos' })).toBeVisible()
  for (const name of ['Draw walls', 'Sketch by hand', 'Measure my room', 'Enter a room size', 'Example rooms']) await expect(start.getByRole('button', { name })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('forma-room-planner-project') || '{"features":[]}').features)).toEqual([])
  await drawFromStart(page)
  await expect(start).toHaveCount(0)
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-view', '2d')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '0')
  await segment(page, [-2, -2], [2, -2])
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await furniture(page)
  await expect(page.getByText('Close your walls first')).toBeVisible()
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  await expect(page.getByRole('status')).toContainText('Close a loop of walls first')
  await more(page, 'Room size & finishes')
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Project name').fill('My own layout')
  await page.getByRole('button', { name: 'Create space' }).click()
  const project = await save(page)
  expect(project).toMatchObject({ name: 'My own layout', features: [], objects: [] })
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-view', '2d')
})

test('sketch mode hides extra prompts, keeps a compact bar, and supports undo/redo', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 559 })
  await page.getByRole('button', { name: 'Sketch by hand', exact: true }).click()
  expect({
    emptyHints: await page.locator('.empty-build-hint').count(),
    canvasTips: await page.locator('.canvas-tip').count(),
  }).toEqual({ emptyHints: 0, canvasTips: 0 })
  const bar = page.getByRole('toolbar', { name: 'Sketch' })
  await expect(bar).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Cancel' })).toBeVisible()
  const makeWalls = bar.getByRole('button', { name: 'Make walls' })
  await expect(makeWalls).toBeDisabled()
  const bounds = (await bar.boundingBox())!
  expect(bounds.width).toBeLessThanOrEqual(400)
  expect(bounds.height).toBeLessThanOrEqual(60)
  await page.screenshot({ path: '/tmp/forma-sketch-drawbar-1024.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-sketch-drawbar-desktop.png', fullPage: true })
  await segment(page, [-2, -2], [2, -2])
  await expect(makeWalls).toBeEnabled()
  await expect(page.getByTitle('Undo')).toBeEnabled()
  await page.getByTitle('Undo').click()
  await expect(makeWalls).toBeDisabled()
  await page.getByTitle('Redo').click()
  await expect(makeWalls).toBeEnabled()
})

test('undo removes an in-progress sketch before restoring the previous project', async ({ page }) => {
  await page.getByRole('button', { name: 'Enter a room size' }).click()
  await page.getByLabel('Room width in metres').fill('4')
  await page.getByLabel('Room length in metres').fill('3')
  await page.getByRole('button', { name: 'Build this room' }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '4')
  await more(page, 'Start a new home')
  await page.getByRole('button', { name: 'Sketch by hand', exact: true }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '0')
  await segment(page, [-2, -2], [2, -2])
  const makeWalls = page.getByRole('button', { name: 'Make walls' })
  await expect(makeWalls).toBeEnabled()
  await page.getByTitle('Undo').click()
  expect({
    wallCount: await page.locator('.canvas-frame').getAttribute('data-wall-count'),
    makeWallsEnabled: await makeWalls.isEnabled(),
  }).toEqual({ wallCount: '0', makeWallsEnabled: false })
  await page.getByTitle('Redo').click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '0')
  await expect(makeWalls).toBeEnabled()
})

test('room templates create editable starter layouts without adding anything to the basket', async ({ page }) => {
  await page.getByRole('button', { name: 'Example rooms', exact: true }).click()
  await page.getByRole('button', { name: /^Living room/ }).click()
  await page.getByRole('button', { name: 'Create room', exact: true }).click()
  const project = await save(page)
  expect(project.roomType).toBe('Living room')
  expect(project.features).toHaveLength(4)
  expect(project.objects).toHaveLength(4)
  expect(project.objects.every((object: { inBasket?: boolean }) => object.inBasket === false)).toBe(true)
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '24.75')
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await expect(page.locator('.shopping-item')).toHaveCount(0)
})

test('a typed size makes a room, toggle basket items from review, rename and switch tools by key', async ({ page }) => {
  await page.getByRole('button', { name: 'Enter a room size' }).click()
  await expect(page.getByRole('button', { name: /Close your walls to continue/ })).toBeDisabled()
  await page.getByLabel('Room width in metres').fill('4.5')
  await page.getByLabel('Room length in metres').fill('3.5')
  await page.getByRole('button', { name: 'Build this room' }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '15.75')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-view', '3d')
  await furniture(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  await page.getByTitle('Add Arc coffee table to room').click()
  await expect(page.locator('.placed-badge')).toHaveCount(2)
  await more(page, 'Review & shop')
  await page.getByRole('button', { name: 'Add Haven three-seat sofa to basket' }).click()
  expect((await save(page)).objects.map((object: { inBasket?: boolean }) => object.inBasket)).toEqual([true, false])
  await page.getByRole('button', { name: 'Add all products to basket' }).click()
  expect((await save(page)).objects.every((object: { inBasket?: boolean }) => object.inBasket)).toBe(true)
  await page.getByLabel('Project title').fill('Flat 2')
  await page.getByLabel('Project title').press('Enter')
  expect((await save(page)).name).toBe('Flat 2')
  await page.keyboard.press('d')
  await expect(page.getByRole('button', { name: 'Door', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toHaveCount(0)
  await page.screenshot({ path: '/tmp/forma-review-desktop.png', fullPage: true })
})

test('double-clicking the floor on desktop places the next piece on that spot', async ({ page }) => {
  await build(page)
  const spot = await gridPoint(page, -1.2, 1.4)
  await page.mouse.dblclick(spot.x, spot.y)
  await expect(page.getByRole('status')).toContainText('marked spot')
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  const object = (await save(page)).objects[0]
  expect(Math.hypot(object.x + 1.2, object.z - 1.4)).toBeLessThan(0.2)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  expect((await save(page)).objects).toHaveLength(2)
})

test('shopping list includes only objects explicitly added to the basket', async ({ page }) => {
  await build(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  await page.getByTitle('Add Arc coffee table to room').click()
  const project = await save(page)
  expect(project.objects.map((object: { inBasket?: boolean }) => object.inBasket)).toEqual([true, false])
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await expect(page.locator('.shopping-item')).toHaveCount(1)
  await expect(page.locator('.shopping-item')).toContainText('Haven three-seat sofa')
  await expect(page.locator('.shopping-item')).not.toContainText('Arc coffee table')
  await expect(page.locator('.drawer-total')).toContainText('€899')
})

test('desktop shift-selection moves, rotates, duplicates, and baskets products as a group', async ({ page }) => {
  await build(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  await page.getByTitle('Add Arc coffee table to room').click()
  const before = await save(page), sofa = before.objects.find((object: { productId: string }) => object.productId === 'sofa-haven')!
  const sofaPoint = await gridPoint(page, sofa.x, sofa.z)
  await page.keyboard.down('Shift'); await page.mouse.click(sofaPoint.x, sofaPoint.y); await page.keyboard.up('Shift')
  await expect(page.getByRole('toolbar', { name: 'Multi-selection controls' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '2 items selected' })).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-multiselect-desktop.png', fullPage: true })
  await page.mouse.move(sofaPoint.x, sofaPoint.y); await page.mouse.down(); await page.mouse.move(sofaPoint.x + 24, sofaPoint.y, { steps: 6 }); await page.mouse.up()
  const moved = await save(page), dx = moved.objects.map((object: { x: number }, index: number) => object.x - before.objects[index].x)
  expect(dx[0]).toBeGreaterThan(0.1)
  expect(dx[0]).toBeCloseTo(dx[1], 1)
  await page.getByRole('button', { name: 'Rotate selected items 15 degrees' }).click()
  const rotated = await save(page)
  expect(rotated.objects.every((object: { rotation: number }) => object.rotation > 0)).toBe(true)
  await page.getByRole('button', { name: 'Add selected products to basket' }).click()
  expect((await save(page)).objects.every((object: { inBasket?: boolean }) => object.inBasket)).toBe(true)
  await page.getByRole('button', { name: 'Duplicate selected items' }).click()
  expect((await save(page)).objects.slice(2).every((object: { inBasket?: boolean }) => object.inBasket === false)).toBe(true)
  await page.getByRole('button', { name: 'Delete selected items' }).click()
  expect((await save(page)).objects).toHaveLength(2)
})

test('continuous wall drawing fills only a closed loop, deletion opens it, undo restores it', async ({ page }) => {
  await pickTool(page, 'Wall')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-view', '2d')
  for (let i = 0; i < 3; i++) await segment(page, square[i], square[i + 1])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '3')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '0')
  await expect(page.getByRole('button', { name: 'Wall', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await segment(page, square[3], square[0])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.waitForTimeout(300)
  const wall = await gridPoint(page, 0, -2.5)
  await page.mouse.click(wall.x, wall.y)
  await expect(page.getByRole('heading', { name: 'Wall', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Remove wall' }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '0')
  await page.getByTitle('Undo').click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
  await page.reload()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
})

test('irregular outlines and room partitions produce live non-rectangular floors', async ({ page }) => {
  await build(page, [[-3, -3], [3, -3], [3, 0], [0, 0], [0, 3], [-3, 3]])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '27.00')
  await pickTool(page, 'Wall')
  await segment(page, [-3, 0], [0, 0])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '2')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '27.00')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await furniture(page)
  const canvas = page.locator('canvas'), box = (await canvas.boundingBox())!
  const point = await gridPoint(page, 2, 2)
  await page.locator('.product-card').filter({ hasText: 'Arc dining chair' }).dragTo(canvas, { targetPosition: { x: point.x - box.x, y: point.y - box.y } })
  await expect(page.getByRole('status')).toContainText('inside an enclosed room')
  expect((await save(page)).objects).toHaveLength(0)
  await page.getByRole('button', { name: '3D', exact: true }).click()
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-custom-irregular.png', fullPage: true })
})

test('connected corner dragging updates walls and floors as one undo step', async ({ page }) => {
  await build(page)
  const middle = await gridPoint(page, 0, -2.5)
  await page.mouse.click(middle.x, middle.y)
  await expect(page.getByRole('heading', { name: 'Wall', exact: true })).toBeVisible()
  const before = await save(page)
  await segment(page, [2.5, -2.5], [3.5, -2.5])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '27.50')
  await page.getByTitle('Undo').click()
  expect((await save(page)).features).toEqual(before.features)
})

test('room boxes share walls, erase removes part of a wall, and drawing works in 3D', async ({ page }) => {
  await pickTool(page, 'Room')
  await segment(page, [-3, -2], [0, 2])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '12.00')
  await segment(page, [0, -2], [3, 2])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '2')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '5')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '24.00')
  await pickTool(page, 'Erase')
  await segment(page, [1, -2], [2, -2])
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '6')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await page.getByTitle('Undo').click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '2')
  await pickTool(page, 'Wall')
  const a = await gridPoint(page, -3, -2), b = await gridPoint(page, -1, -3.5)
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 })
  await expect(page.locator('.dimension-tag')).toContainText('m')
  await page.mouse.up()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '6')
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  const box = (await page.locator('canvas').boundingBox())!
  await page.mouse.move(box.x + box.width / 2 - 150, box.y + box.height / 2 + 60); await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 60, { steps: 8 })
  await page.screenshot({ path: '/tmp/forma-wall-3d-preview.png' })
  await page.mouse.up()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '7')
})

test('tapping a wall length lets you type the exact size and the room stays closed', async ({ page }) => {
  await build(page)
  await page.getByRole('button', { name: /Change wall length, now 5.00 m/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Wall length' })
  await dialog.getByLabel('Wall length in metres').fill('6')
  await dialog.getByRole('button', { name: 'Set length' }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '30.00')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
})

test('Escape cancels an unfinished wall without leaving capture or phantom geometry', async ({ page }) => {
  await pickTool(page, 'Wall')
  const a = await gridPoint(page, -2, 0), b = await gridPoint(page, 2, 0)
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 })
  await page.keyboard.press('Escape'); await page.mouse.up()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '0')
  await build(page)
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
})

test('catalog category, retailer, search, sorting and clear filters still work', async ({ page }) => {
  await build(page)
  await expect(page.locator('.product-card').first()).toHaveAttribute('draggable', 'true')
  await page.getByRole('button', { name: 'Seating', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(4)
  await page.getByLabel('Retailer filter').selectOption('Minoa Studio')
  await expect(page.locator('.product-card')).toHaveCount(1)
  await page.getByPlaceholder('Search products').fill('no such product')
  await expect(page.getByText('No products found')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.locator('.product-card')).toHaveCount(29)
  await page.getByRole('button', { name: 'Bathroom', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(4)
  await page.getByRole('button', { name: 'Kitchen', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(4)
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByLabel('Sort products').selectOption('price-low')
  await expect(page.locator('.product-card').first()).toContainText('Olive tree')
})

test('temporary room categories render without runtime errors', async ({ page }) => {
  const project = emptyProject('Temporary catalogue models')
  project.width = 12
  project.length = 12
  const corners = [{ x: -5.5, z: -5.5 }, { x: 5.5, z: -5.5 }, { x: 5.5, z: 5.5 }, { x: -5.5, z: 5.5 }]
  project.features = corners.map((a, index) => wallFromPoints(`wall-${index}`, a, corners[(index + 1) % corners.length], 2.8))
  project.objects = [
    { id: 'bed', productId: 'bed-cloud', x: -3.2, z: -3.8, rotation: 0 },
    { id: 'nightstand', productId: 'nightstand-form', x: -1.4, z: -3.8, rotation: 0 },
    { id: 'toilet', productId: 'toilet-arc', x: 0, z: -3.8, rotation: 0 },
    { id: 'shower', productId: 'shower-frame', x: 1.5, z: -3.8, rotation: 0 },
    { id: 'bath', productId: 'bath-curve', x: 3.5, z: -3.8, rotation: 0 },
    { id: 'vanity', productId: 'vanity-stone', x: -3.2, z: 0, rotation: 0 },
    { id: 'counter', productId: 'counter-line', x: 0, z: 0, rotation: 0 },
    { id: 'island', productId: 'island-form', x: 3.2, z: 0, rotation: 0 },
    { id: 'fridge', productId: 'fridge-tall', x: -3.8, z: 3.2, rotation: 0 },
  ]
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate((data) => localStorage.setItem('forma-room-planner-project', JSON.stringify(data)), project)
  await page.reload()
  await expect(page.locator('canvas')).toHaveAttribute('data-scene-ready', 'true')
  await frame(page)
  expect(errors).toEqual([])
})

test('a slow furniture model keeps the editor visible with an interactive loading placeholder', async ({ page }) => {
  await page.route('**/storage.googleapis.com/**/shared.glb*', async (route) => { await new Promise((resolve) => setTimeout(resolve, 1500)); await route.continue() })
  const project = emptyProject('Loading room')
  project.features = [
    wallFromPoints('north', { x: -2.5, z: -2.5 }, { x: 2.5, z: -2.5 }, 2.8),
    wallFromPoints('east', { x: 2.5, z: -2.5 }, { x: 2.5, z: 2.5 }, 2.8),
    wallFromPoints('south', { x: 2.5, z: 2.5 }, { x: -2.5, z: 2.5 }, 2.8),
    wallFromPoints('west', { x: -2.5, z: 2.5 }, { x: -2.5, z: -2.5 }, 2.8),
  ]
  project.objects = [{ id: 'sofa', productId: 'polihome-vancouver-162638009', x: 0, z: 0, rotation: 0 }]
  await page.evaluate((value) => localStorage.setItem('forma-room-planner-project', JSON.stringify(value)), project)
  await page.reload()
  await page.getByRole('button', { name: '3D', exact: true }).click()
  await expect(page.locator('.object-loading')).toBeVisible({ timeout: 5000 })
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await expect(page.locator('canvas')).toBeVisible()
})

test('editor lighting modes preserve the room while switching day and night', async ({ page }) => {
  await build(page)
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  const lighting = page.getByLabel('Editor lighting mode')
  await expect(lighting).toHaveValue('default')
  await lighting.selectOption('night')
  await expect(lighting).toHaveValue('night')
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await lighting.selectOption('day')
  await expect(lighting).toHaveValue('day')
  await lighting.selectOption('default')
  await expect(lighting).toHaveValue('default')
})

test('registered Polihome sofa loads its generated GLB and switches material variants', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await build(page)
  const card = page.locator('.product-card').filter({ hasText: 'Vancouver corner sofa' })
  await expect(card).toHaveCount(1)
  await expect(card.locator('img')).toHaveAttribute('src', /thumbnail\.png\?v=/)
  await card.getByTitle('Add Vancouver corner sofa to room').click()
  await expect(page.getByRole('heading', { name: 'Vancouver corner sofa', exact: true })).toBeVisible()
  await expect(page.getByLabel('Product variant')).toHaveValue('grey-light')
  await page.getByRole('button', { name: '3D', exact: true }).click()
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').some((entry) => entry.name.includes('shared.glb')))).toBe(true)
  await page.getByLabel('Product variant').selectOption('grey-dark')
  await frame(page)
  await expect(page.locator('.selected-product-card img')).toHaveAttribute('src', /thumbnail\.png\?v=/)
  await expect(page.getByText(/Photo-based reconstruction · visual review pending/)).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-vancouver-detailed-desktop.png', fullPage: true })
  const saved = await save(page)
  expect(saved.objects[0].variantId).toBe('grey-dark')
  await page.getByRole('button', { name: 'Rotate selected object 15 degrees' }).click()
  expect((await save(page)).objects[0].rotation).toBeCloseTo(Math.PI / 12)
  await page.setViewportSize({ width: 375, height: 812 })
  await frame(page)
  await expect(page.locator('.selection-dock')).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-vancouver-detailed-mobile.png', fullPage: true })
  await page.getByRole('button', { name: 'Open detailed inspector' }).click()
  await expect(page.locator('.mobile-sheet')).toBeVisible()
  await page.getByRole('button', { name: 'Close panel' }).click()
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-vancouver-detailed-mobile-room.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  expect(errors).toEqual([])
})

test('the shopping list keeps colour variants as separate purchase items', async ({ page }) => {
  await build(page)
  const card = page.locator('.product-card').filter({ hasText: 'Vancouver corner sofa' })
  await card.getByTitle('Add Vancouver corner sofa to room').click()
  await page.getByLabel('Product variant').selectOption('grey-light')
  await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  await card.getByTitle('Add Vancouver corner sofa to room').click()
  await page.getByLabel('Product variant').selectOption('grey-dark')
  await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await expect(page.locator('.shopping-item')).toHaveCount(2)
  await expect(page.locator('.shopping-item').nth(0)).toContainText('Grey Light')
  await expect(page.locator('.shopping-item').nth(1)).toContainText('Grey Dark')
})

test('draw, native-drop, move, rotate, duplicate, save and export a retail list', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await build(page)
  const canvas = page.locator('canvas'), box = (await canvas.boundingBox())!, roomCentre = await gridPoint(page, 0, 0)
  await page.locator('.product-card').filter({ hasText: 'Haven three-seat sofa' }).dragTo(canvas, { targetPosition: { x: roomCentre.x - box.x, y: roomCentre.y - box.y } })
  await expect(page.getByRole('heading', { name: 'Haven three-seat sofa' })).toBeVisible()
  await frame(page)
  await segment(page, [0, 0], [0.5, 0.5])
  expect((await save(page)).objects[0].x).toBeGreaterThan(0.1)
  await page.getByTitle('Undo').click()
  expect((await save(page)).objects[0].x).toBeCloseTo(0)
  await page.getByTitle('Redo').click()
  await frame(page)
  const centre = await gridPoint(page, 0.5, 0.5)
  await page.mouse.click(centre.x, centre.y)
  await page.getByRole('button', { name: 'Rotate selected object 15 degrees' }).click()
  await expect(page.getByLabel('Rotation', { exact: true })).toHaveValue('15')
  await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  await page.getByRole('button', { name: 'Duplicate selected object' }).click()
  expect((await save(page)).objects[1].inBasket).toBe(false)
  await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  await save(page)
  await page.reload()
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await expect(page.locator('.shopping-item')).toHaveCount(1)
  await expect(page.locator('.shopping-item-price')).toContainText('×2')
  await expect(page.locator('.drawer-total')).toContainText('€1,798')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV' }).click()
  expect((await download).suggestedFilename()).toBe('my-space-shopping-list.csv')
  expect(errors).toEqual([])
})

test('doors and windows attach to custom walls, survive corner edits, and delete with their wall', async ({ page }) => {
  await build(page)
  await pickTool(page, 'Door'); await frame(page)
  const point = await gridPoint(page, 0, -2.5)
  await page.mouse.click(point.x, point.y)
  await expect(page.getByRole('heading', { name: 'Door opening' })).toBeVisible()
  await pickTool(page, 'Window'); await frame(page)
  const windowPoint = await gridPoint(page, 2.5, 0)
  await page.mouse.click(windowPoint.x, windowPoint.y)
  await expect(page.getByRole('heading', { name: 'Window opening' })).toBeVisible()
  await page.getByLabel('Sill', { exact: true }).fill('0'); await page.getByLabel('Sill', { exact: true }).press('Enter')
  const p = await save(page)
  expect(p.features.filter((f: { wallId?: string }) => f.wallId)).toHaveLength(2)
  expect(p.features.find((f: { type: string }) => f.type === 'window').sillHeight).toBe(0)
  await page.getByRole('button', { name: 'Done', exact: true }).click(); await page.waitForTimeout(300)
  const wallPoint = await gridPoint(page, 1.5, -2.5)
  await page.mouse.click(wallPoint.x, wallPoint.y)
  await expect(page.getByRole('heading', { name: 'Wall', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Remove wall' }).click()
  expect((await save(page)).features.some((f: { type: string }) => f.type === 'door')).toBe(false)
  await page.getByTitle('Undo').click()
  expect((await save(page)).features).toEqual(p.features)
})

test('multiple openings stay placeable and draggable along their wall', async ({ page }) => {
  await build(page)
  for (const x of [0, 0.2]) {
    await pickTool(page, 'Door'); await frame(page)
    const point = await gridPoint(page, x, -2.5); await page.mouse.click(point.x, point.y); await frame(page)
    await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveAttribute('aria-pressed', 'true')
  }
  await frame(page)
  const from = await gridPoint(page, 0.2, -2.5), to = await gridPoint(page, 1.3, -2.5)
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 10 }); await page.mouse.up(); await frame(page)
  const saved = await save(page), doors = saved.features.filter((feature: { type: string }) => feature.type === 'door')
  expect(doors).toHaveLength(2)
  expect(doors.some((door: { wallOffset?: number }) => (door.wallOffset || 0) > 1)).toBe(true)
})

test('placing a door ends the tool, and door and window types, sizes and swing are editable', async ({ page }) => {
  await build(page)
  await pickTool(page, 'Door'); await frame(page)
  const doorPoint = await gridPoint(page, 0, -2.5)
  await page.mouse.click(doorPoint.x, doorPoint.y)
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const doorType = page.getByRole('radiogroup', { name: 'Door type' })
  await expect(doorType.getByRole('radio', { name: 'Single door' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('group', { name: 'Common sizes' }).getByRole('button', { name: 'Standard 80 cm' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Hinge on the other side' }).click()
  await page.getByRole('button', { name: 'Outward' }).click()
  let door = (await save(page)).features.find((feature: { type: string }) => feature.type === 'door')
  expect(door).toMatchObject({ hinge: 'right', swing: 'out', width: 0.8 })
  await doorType.getByRole('radio', { name: 'Double door' }).click()
  door = (await save(page)).features.find((feature: { type: string }) => feature.type === 'door')
  expect(door).toMatchObject({ style: 'double', width: 1.4 })
  await doorType.getByRole('radio', { name: 'Sliding door' }).click()
  await expect(page.getByRole('group', { name: 'Door opens' })).toHaveCount(0)
  await pickTool(page, 'Window'); await frame(page)
  const windowPoint = await gridPoint(page, 2.5, 0)
  await page.mouse.click(windowPoint.x, windowPoint.y)
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('radiogroup', { name: 'Window type' }).getByRole('radio', { name: 'Balcony door' }).click()
  const balcony = (await save(page)).features.find((feature: { type: string }) => feature.type === 'window')
  expect(balcony).toMatchObject({ style: 'balcony', sillHeight: 0, height: 2.2, width: 0.9 })
  await page.screenshot({ path: '/tmp/forma-openings-plan.png' })
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/forma-openings-3d.png' })
})

test('desktop wall items wait for a wall click, then slide along that wall', async ({ page }) => {
  await build(page)
  await page.getByTitle('Add Round wall mirror, 70 cm to room').click()
  await expect(page.getByRole('status')).toContainText('Click a wall to hang')
  const wall = await gridPoint(page, 2.5, 0)
  await page.mouse.click(wall.x, wall.y)
  await expect(page.getByRole('heading', { name: 'Round wall mirror, 70 cm' })).toBeVisible()
  await expect(page.getByLabel('Height above floor in centimetres')).toHaveValue('125')
  const hung = (await save(page)).objects[0]
  expect(hung.wallId).toBeTruthy()
  expect(hung.x).toBeCloseTo(2.42, 2)
  await segment(page, [2.4, 0], [2.4, 1.2])
  const slid = (await save(page)).objects[0]
  expect(slid.wallId).toBe(hung.wallId)
  expect(slid.x).toBeCloseTo(2.42, 2)
  expect(slid.z).toBeGreaterThan(0.9)
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/forma-wall-items-desktop.png' })
})

test('wall items dropped on a wall hang on its room side in plan and 3D', async ({ page }) => {
  await build(page)
  const canvas = page.locator('canvas'), card = page.locator('.product-card').filter({ hasText: 'Horizon framed print' })
  const drop = async (x: number, y: number) => { await page.keyboard.press('Escape'); await expect(card).toBeVisible(); const box = (await canvas.boundingBox())!; await card.dragTo(canvas, { targetPosition: { x: x - box.x, y: y - box.y } }); await frame(page) }
  // 10 cm outside the north wall's centre line: previously this hung the print on the outside face.
  const outside = await gridPoint(page, 0.5, -2.6)
  await drop(outside.x, outside.y)
  const planned = (await save(page)).objects
  expect(planned).toHaveLength(1)
  expect(planned[0].z).toBeGreaterThan(-2.5)
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.waitForTimeout(400)
  // In 3D a ray through a wall reaches the floor behind it. Every drop that hangs must land inside the room.
  const box = (await canvas.boundingBox())!
  for (let i = 0; i < 9; i++) await drop(box.x + box.width * (0.3 + (i % 3) * 0.2), box.y + box.height * (0.15 + Math.floor(i / 3) * 0.12))
  const hung = (await save(page)).objects
  expect(hung.length).toBeGreaterThan(1)
  for (const item of hung) expect(Math.max(Math.abs(item.x), Math.abs(item.z))).toBeLessThan(2.5)
  await page.screenshot({ path: '/tmp/forma-wall-drop-3d.png' })
})

test('ceiling items hang from the ceiling and follow its height', async ({ page }) => {
  await build(page)
  await page.getByTitle('Add Dome pendant light, 40 cm to room').click()
  await expect(page.getByRole('status')).toContainText('hung from the ceiling')
  await expect(page.getByText('Hangs from the ceiling · bottom edge 210 cm above the floor.')).toBeVisible()
  const pendant = (await save(page)).objects[0]
  expect(pendant).toMatchObject({ productId: 'pendant-dome' })
  expect(pendant.elevation).toBeCloseTo(2.1)
  await page.getByRole('button', { name: 'Rotate selected object 15 degrees' }).click()
  expect((await save(page)).objects[0].rotation).toBeCloseTo(Math.PI / 12)
  await page.getByTitle('Add Five-blade ceiling fan, 132 cm to room').click()
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/forma-ceiling-items-3d.png' })
})

test('tracing a floor plan by hand stays available from the menu', async ({ page }) => {
  await drawFromStart(page)
  await more(page, 'Trace a plan by hand')
  await expect(page.getByRole('dialog', { name: 'Import architectural drawing' })).toBeVisible()
  await expect(page.getByText('AI-assisted · approximate geometry')).toBeVisible()
  const aiConsent = page.getByRole('checkbox')
  await expect(aiConsent).toBeVisible()
  await expect(page.getByLabel('Elevation drawing')).toHaveCount(0)
  await aiConsent.check()
  await expect(page.getByLabel('Elevation drawing')).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-plan-import-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({ path: '/tmp/forma-plan-import-mobile.png', fullPage: true })
})

test('floor-plan import uses a known-dimension calibration and creates editable fallback geometry', async ({ page }) => {
  await drawFromStart(page)
  await more(page, 'Trace a plan by hand')
  await page.getByRole('checkbox').check()
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400"><rect x="50" y="50" width="300" height="16" fill="#000"/><rect x="50" y="50" width="16" height="250" fill="#000"/><rect x="334" y="50" width="16" height="250" fill="#000"/><rect x="50" y="284" width="300" height="16" fill="#000"/></svg>`
  await page.getByLabel('Floor plan drawing').setInputFiles({ name: 'room.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) })
  await expect(page.getByText('Local fallback detection')).toBeVisible()
  await expect(page.getByText(/AI detection unavailable; used the local axis-aligned fallback/)).toBeVisible()
  await expect(page.getByText(/Firebase Auth and App Check are not configured/)).toBeVisible()
  const elevationSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200"><line x1="50" y1="20" x2="350" y2="20" stroke="#000" stroke-width="8"/><line x1="50" y1="20" x2="50" y2="180" stroke="#000" stroke-width="8"/></svg>`
  await page.getByLabel('Elevation drawing').setInputFiles({ name: 'elevation.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(elevationSvg) })
  await expect(page.getByText(/elevation drawing was not used by the local fallback/i)).toBeVisible()
  await expect(page.locator('.plan-import-preview')).toBeVisible()
  await page.getByRole('button', { name: 'Set scale', exact: true }).click()
  const preview = (await page.locator('.plan-import-preview').boundingBox())!, imageScale = preview.width / 500
  await page.mouse.click(preview.x + 100 * imageScale, preview.y + 100 * imageScale)
  await page.mouse.click(preview.x + 300 * imageScale, preview.y + 100 * imageScale)
  await page.getByLabel('Known dimension (m)').fill('4')
  const ceilingHeight = page.getByLabel('Ceiling height (m)')
  await ceilingHeight.fill('3.2'); await ceilingHeight.press('Enter')
  await expect(ceilingHeight).toHaveValue('3.2')
  await page.getByRole('button', { name: 'Create editable room', exact: true }).click()
  const project = await save(page)
  expect(project.planImport).toMatchObject({ provider: 'local', scaleCalibrated: true })
  expect(project.ceilingHeight).toBeCloseTo(3.2)
  expect(project.features.filter((feature: { type: string }) => feature.type === 'wall').every((feature: { height: number }) => feature.height === 3.2)).toBe(true)
  expect(project.features.filter((feature: { type: string }) => feature.type === 'wall').length).toBeGreaterThanOrEqual(4)
  expect(await page.locator('.canvas-frame').getAttribute('data-room-count')).toBe('1')
})

test('wall thickness edits persist, undo and render in 2D and 3D', async ({ page }) => {
  await build(page)
  const point = await gridPoint(page, 0, -2.5)
  await page.mouse.click(point.x, point.y)
  const thickness = page.getByLabel('Thickness', { exact: true })
  await expect(thickness).toHaveValue('0.120')
  await thickness.fill('0.45'); await thickness.press('Enter')
  expect((await save(page)).features[0].thickness).toBeCloseTo(0.45)
  await page.getByTitle('Undo').click()
  expect((await save(page)).features[0].thickness).toBeUndefined()
  await page.getByTitle('Redo').click()
  const saved = await save(page)
  await page.reload()
  await expect(page.locator('canvas')).toHaveAttribute('data-scene-ready', 'true')
  expect((await save(page)).features).toEqual(saved.features)
  await page.getByRole('button', { name: '3D', exact: true }).click()
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-wall-thickness-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await frame(page)
  await expect(page.locator('.mobile-sheet')).toHaveCount(0)
  await page.screenshot({ path: '/tmp/forma-wall-thickness-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('legacy saved rooms convert to editable walls without discarding products', async ({ page }) => {
  const old = { name: 'Existing design', roomType: 'Living room', width: 4, length: 5, ceilingHeight: 2.8, floorMaterial: 'Natural oak', wallMaterial: 'Warm white', objects: [{ id: 'old-sofa', productId: 'sofa-haven', x: 0, z: 0, rotation: 0 }], features: [] }
  await page.evaluate((p) => localStorage.setItem('forma-room-planner-project', JSON.stringify(p)), old)
  await page.reload()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '20.00')
  const converted = await save(page)
  expect(converted.schemaVersion).toBe(3)
  expect(converted.objects).toEqual([{ ...old.objects[0], inBasket: false }])
  expect(converted.features).toHaveLength(4)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('forma-room-planner-project-before-custom-spaces')!).name)).toBe(old.name)
  await page.reload()
  expect((await save(page)).features).toHaveLength(4)
})

test('share links reopen user-drawn layouts', async ({ page, context }) => {
  await build(page)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await more(page, 'Share project')
  await expect(page.getByRole('status')).toContainText('Project link copied')
  const link = await page.evaluate(() => navigator.clipboard.readText())
  await page.goto(link)
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
  await save(page)
  expect(new URL(page.url()).hash).toBe('')
})

test('numeric editing, keyboard nudges and 3D dragging work inside a user-built room', async ({ page }) => {
  await build(page)
  await page.getByTitle('Add Haven three-seat sofa to room').click()
  const x = page.getByLabel('X', { exact: true })
  await x.fill(''); await x.pressSequentially('-0.45'); await x.press('Enter')
  await expect(x).toHaveValue('-0.45')
  await x.fill('0.8'); await x.press('Escape')
  await expect(x).toHaveValue('-0.45')
  await page.keyboard.press('ArrowRight'); await expect(x).toHaveValue('-0.44')
  await page.keyboard.press('r'); await expect(page.getByLabel('Rotation', { exact: true })).toHaveValue('15')
  await x.fill('9'); await x.press('Enter')
  await expect(page.getByRole('status')).toContainText('inside a closed room')
  await expect(x).toHaveValue('-0.44')
  await x.fill('0'); await x.press('Enter')
  await page.getByLabel('Rotation', { exact: true }).fill('0'); await page.getByLabel('Rotation', { exact: true }).press('Enter')
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  const box = (await page.locator('canvas').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 25, { steps: 10 }); await page.mouse.up()
  const moved = (await save(page)).objects[0]
  expect(Math.abs(moved.x) + Math.abs(moved.z)).toBeGreaterThan(0.1)
  await page.getByRole('button', { name: 'Delete selected object' }).click()
  expect((await save(page)).objects).toHaveLength(0)
})

test('existing furniture can be added to the room without becoming a shoppable product', async ({ page }) => {
  await build(page)
  await page.getByRole('button', { name: 'Add existing furniture', exact: true }).click()
  await page.getByLabel('Name').fill('My old chair')
  await page.getByLabel('Width (cm)').fill('80')
  await page.getByLabel('Depth (cm)').fill('90')
  await page.getByLabel('Height (cm)').fill('85')
  await page.getByRole('button', { name: 'Place in room', exact: true }).click()
  const project = await save(page), item = project.objects[0]
  expect(item.custom).toMatchObject({ name: 'My old chair', width: 80, depth: 90, height: 85 })
  expect(item.productId).toBeUndefined()
  expect(item.inBasket).toBe(false)
  await expect(page.getByRole('heading', { name: 'My old chair' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add selected object to basket' })).toHaveCount(0)
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.screenshot({ path: '/tmp/forma-existing-furniture-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await frame(page)
  await page.screenshot({ path: '/tmp/forma-existing-furniture-mobile.png', fullPage: true })
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await expect(page.locator('.shopping-item')).toHaveCount(0)
})

test('purchase requests require an account and the shopping dialog stays accessible', async ({ page }) => {
  await build(page)
  for (const name of ['Haven three-seat sofa', 'Arc coffee table', 'Loom wool rug', 'Halo floor lamp']) {
    await page.getByTitle(`Add ${name} to room`).click()
    await page.getByRole('button', { name: 'Add selected object to basket' }).click()
  }
  await page.getByRole('button', { name: '3D', exact: true }).click(); await frame(page)
  await page.screenshot({ path: '/tmp/forma-custom-furnished.png', fullPage: true })
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shopping list' })
  await dialog.getByRole('button', { name: 'Request purchase' }).focus(); await page.keyboard.press('Tab')
  await expect(dialog.getByTitle('Close shopping list')).toBeFocused()
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: 'Shopping list', exact: true }).click()
  await page.getByRole('button', { name: 'Request purchase' }).click()
  await expect(page).toHaveURL(/\/profile\?returnTo=%2Fplanner$/)
  await expect(page.locator('.profile-shell')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open planner' })).toBeVisible()
})

test('malformed saved data stays recoverable', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('forma-room-planner-project', '{broken data'))
  await page.reload()
  await expect(page.getByText('Recovery mode · save manually', { exact: true }).first()).toBeVisible()
  await page.waitForTimeout(900)
  expect(await page.evaluate(() => localStorage.getItem('forma-room-planner-project'))).toBe('{broken data')
  await save(page)
  expect(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('forma-room-planner-project-recovery-') && localStorage.getItem(key) === '{broken data'))).toBe(true)
})

test('mobile opens on a welcome screen, explains unfinished walls, and builds a room by size', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 }); await page.reload()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const welcome = page.getByRole('region', { name: 'Start your home' })
  await expect(welcome.getByRole('heading', { name: /See your home in 3D/ })).toBeVisible()
  for (const name of ['Open my home', 'Upload plan or photos', 'Draw walls', 'Sketch by hand', 'Measure my room', 'Enter a room size', 'Example rooms']) await expect(welcome.getByRole('button', { name })).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-mobile-welcome.png' })
  await welcome.getByRole('button', { name: 'Draw walls' }).click()
  await segment(page, [-2, -2], [2, -2])
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Add furniture' }).click()
  await expect(page.getByRole('status')).toContainText('Finish your walls first')
  await expect(page.getByRole('region', { name: 'Add furniture' })).toHaveCount(0)
  await page.getByTitle('Undo').click()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Room size & finishes' }).click()
  await expect(page.getByRole('heading', { name: 'Build your room' })).toBeVisible()
  await page.getByRole('button', { name: 'Build this room' }).click()
  await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
  await expect(page.locator('.mobile-sheet')).toHaveCount(0)
  await page.screenshot({ path: '/tmp/forma-editor-mobile-room.png', fullPage: true })
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  const menu = page.getByRole('region', { name: 'Menu' })
  for (const name of ['Save project', 'Shopping list', 'Share project', 'Render studio', 'Measure a room', 'Draw walls', 'Import a floor plan']) await expect(menu.getByRole('button', { name, exact: true })).toBeVisible()
  await page.screenshot({ path: '/tmp/forma-mobile-menu.png' })
  await menu.getByRole('button', { name: 'Close menu' }).click()
  await expect(menu).toHaveCount(0)
})

test.describe('touch room workflow', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  const drawOnScreen = async (page: Page) => {
    await page.getByRole('button', { name: 'Draw walls' }).tap()
    await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toBeVisible()
    await frame(page)
  }

  const touchSquare = async (page: Page) => {
    for (let i = 0; i < 4; i++) await touchDrag(page, await gridPoint(page, square[i][0], square[i][1]), await gridPoint(page, square[(i + 1) % 4][0], square[(i + 1) % 4][1]))
  }
  const touchStroke = async (page: Page, points: TouchPoint[]) => {
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points[0]] })
    for (const point of points.slice(1)) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await session.detach()
    await frame(page)
  }

  test('each drag draws one straight wall on the grid, the fourth closes the room, and it stays undoable', async ({ page }) => {
    await drawOnScreen(page)
    await touchDrag(page, await gridPoint(page, -2.5, -2.5), await gridPoint(page, 2.4, -2.35))
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '1')
    const first = (await save(page)).features[0]
    expect(first.width).toBeCloseTo(5)
    expect(Math.abs(Math.sin(first.rotation))).toBeLessThan(1e-9)
    for (let i = 1; i < 4; i++) await touchDrag(page, await gridPoint(page, square[i][0], square[i][1]), await gridPoint(page, square[(i + 1) % 4][0], square[(i + 1) % 4][1]))
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '4')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
    await expect(page.getByRole('status')).toContainText('Room finished')
    await expect(page.getByRole('button', { name: 'Add furniture' })).toBeVisible()
    await page.getByTitle('Undo').click()
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '3')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '0.00')
    await page.getByTitle('Redo').click()
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
  })

  test('a rough finger sketch becomes straight walls that close the room', async ({ page }) => {
    await page.getByRole('button', { name: 'Sketch by hand' }).tap()
    await expect(page.getByRole('toolbar', { name: 'Sketch' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Make walls' })).toBeDisabled()
    const corners = [[-2, -1.5], [2, -1.5], [2, 1.5], [-2, 1.5]], points: TouchPoint[] = []
    for (let i = 0; i < 4; i++) for (let t = 0; t < 1; t += 0.1) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4]
      points.push(await gridPoint(page, ax + (bx - ax) * t + Math.sin(t * 8 + i) * 0.05, az + (bz - az) * t + Math.cos(t * 6 + i) * 0.05))
    }
    points.push(await gridPoint(page, -1.9, -1.45))
    await touchStroke(page, points)
    await page.screenshot({ path: '/tmp/forma-mobile-sketch.png', fullPage: true })
    await page.getByRole('button', { name: 'Make walls' }).tap()
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '4')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-room-count', '1')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '12.00')
    await expect(page.getByRole('status')).toContainText('walls made from your sketch')
  })

  const touchRoomWithSofa = async (page: Page) => {
    await drawOnScreen(page)
    await touchSquare(page)
    await page.getByRole('button', { name: 'Add furniture' }).tap()
    const sofa = page.getByTitle('Add Haven three-seat sofa to room')
    await sofa.scrollIntoViewIfNeeded()
    await sofa.tap()
    await expect(page.locator('.selection-dock')).toBeVisible()
    return (await save(page)).objects[0] as { x: number; z: number }
  }

  test('the Add sheet lists furniture by room and a tapped wall offers doors and windows', async ({ page }) => {
    await drawOnScreen(page)
    await touchSquare(page)
    await page.getByRole('button', { name: 'Add furniture' }).tap()
    const sheet = page.getByRole('region', { name: 'Add furniture' })
    await expect(sheet.getByTitle('Add Haven three-seat sofa to room')).toBeVisible()
    await page.screenshot({ path: '/tmp/forma-mobile-add-sheet.png' })
    await sheet.getByRole('button', { name: 'Bedroom' }).tap()
    await expect(sheet.getByTitle('Add Haven three-seat sofa to room')).toHaveCount(0)
    await expect(sheet.locator('.add-card').first()).toBeVisible()
    await sheet.getByRole('button', { name: 'Search furniture' }).tap()
    await sheet.getByLabel('Search products').fill('bathtub')
    await expect(sheet.locator('.add-card')).toHaveCount(1)
    await sheet.getByRole('button', { name: 'Close search' }).tap()
    await sheet.getByRole('button', { name: 'Your own' }).tap()
    await sheet.getByRole('button', { name: 'Add something you own' }).tap()
    await expect(page.getByRole('dialog', { name: 'Add existing furniture' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).tap()
    await expect(sheet).toHaveCount(0)
    await tapPoint(page, [0, -2.5])
    await page.getByRole('button', { name: 'Add a door to this wall' }).tap()
    await expect(page.getByRole('button', { name: 'Delete selected door' })).toBeVisible()
    await page.getByRole('button', { name: 'Open detailed inspector' }).tap()
    await page.getByRole('radio', { name: 'Sliding door' }).tap()
    await page.screenshot({ path: '/tmp/forma-mobile-door.png' })
    await page.getByRole('button', { name: 'Close panel' }).tap()
    const doors = (await save(page)).features.filter((feature: { type: string }) => feature.type === 'door')
    expect(doors).toHaveLength(1)
    expect(doors[0]).toMatchObject({ style: 'sliding', width: 1.6 })
  })

  test('a tapped wall offers wall decor that hangs on it, keeps its height, and does not rotate', async ({ page }) => {
    await drawOnScreen(page)
    await touchSquare(page)
    await tapPoint(page, [0, -2.5])
    await page.getByRole('button', { name: 'Hang something on this wall' }).tap()
    const sheet = page.getByRole('region', { name: 'Add furniture' })
    await expect(sheet.getByRole('button', { name: 'Wall decor' })).toHaveAttribute('aria-pressed', 'true')
    await expect(sheet.getByRole('button', { name: 'Bedroom' })).toHaveCount(0)
    await page.screenshot({ path: '/tmp/forma-mobile-wall-decor.png' })
    await sheet.getByTitle('Add Horizon framed print to room').tap()
    await expect(page.getByRole('status')).toContainText('hung on the wall')
    await expect(page.getByRole('button', { name: 'Rotate selected object 15 degrees' })).toHaveCount(0)
    const art = (await save(page)).objects[0]
    expect(art).toMatchObject({ productId: 'art-horizon', wallSide: 1 })
    expect(art.z).toBeCloseTo(-2.42, 2)
    expect(art.elevation).toBeCloseTo(1.2)
    await page.getByRole('button', { name: 'Open detailed inspector' }).tap()
    await page.getByLabel('Height above floor in centimetres').fill('150')
    await page.getByLabel('Height above floor in centimetres').press('Enter')
    await page.getByRole('button', { name: 'Close panel' }).tap()
    expect((await save(page)).objects[0].elevation).toBeCloseTo(1.5)
    await tapPoint(page, [-1, 1])
    await page.getByRole('button', { name: '3D', exact: true }).tap(); await frame(page)
    await page.waitForTimeout(400)
    await page.screenshot({ path: '/tmp/forma-mobile-wall-item-3d.png' })
  })

  test('pinching on a selected item zooms the camera without moving the item', async ({ page }) => {
    const placed = await touchRoomWithSofa(page)
    const canvas = page.locator('canvas'), before = await canvas.screenshot()
    const centre = await gridPoint(page, placed.x, placed.z)
    await pinch(page, centre, { x: centre.x + 70, y: centre.y + 90 }, 30)
    const after = (await save(page)).objects[0]
    expect([after.x, after.z]).toEqual([placed.x, placed.z])
    expect((await canvas.screenshot()).equals(before)).toBe(false)
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '4')
  })

  test('a two-finger twist rotates the selected item, snaps to 45°, and undoes in one step', async ({ page }) => {
    const placed = await touchRoomWithSofa(page)
    let label = ''
    await twist(page, await gridPoint(page, placed.x, placed.z), 88, 70, async () => { label = await page.locator('.twist-label').innerText() })
    expect(label).toMatch(/^\d+°$/)
    await expect(page.locator('.twist-label')).toHaveCount(0)
    const rotated = (await save(page)).objects[0] as { x: number; z: number; rotation: number }
    expect([rotated.x, rotated.z]).toEqual([placed.x, placed.z])
    expect(rotated.rotation).toBeCloseTo(-Math.PI / 2, 6)
    await page.getByTitle('Undo').tap()
    expect((await save(page)).objects[0].rotation).toBe(0)
    await page.getByTitle('Undo').tap()
    expect((await save(page)).objects).toHaveLength(0)
  })

  test('twisting with nothing selected moves only the camera', async ({ page }) => {
    const placed = await touchRoomWithSofa(page)
    await tapPoint(page, [-2, -2])
    await expect(page.locator('.selection-dock')).toHaveCount(0)
    await twist(page, await gridPoint(page, placed.x, placed.z), 60)
    expect((await save(page)).objects[0].rotation).toBe(0)
  })

  test('one finger on an unselected item moves the camera; tap selects, then drag moves', async ({ page }) => {
    const placed = await touchRoomWithSofa(page)
    await tapPoint(page, [-2, -2])
    await expect(page.locator('.selection-dock')).toHaveCount(0)
    await touchDrag(page, await gridPoint(page, placed.x, placed.z), await gridPoint(page, placed.x + 0.6, placed.z + 0.6))
    expect((await save(page)).objects[0].x).toBe(placed.x)
    await expect(page.locator('.selection-dock')).toHaveCount(0)
    await page.getByRole('button', { name: 'Reset camera' }).tap()
    await frame(page)
    await tapPoint(page, [placed.x, placed.z])
    await expect(page.locator('.selection-dock')).toBeVisible()
    await touchDrag(page, await gridPoint(page, placed.x, placed.z), await gridPoint(page, placed.x + 0.6, placed.z + 0.6))
    expect((await save(page)).objects[0].x).not.toBe(placed.x)
  })

  test('pinching while drawing walls leaves no stray corner', async ({ page }) => {
    await drawOnScreen(page)
    await pinch(page, await gridPoint(page, -1, -1), await gridPoint(page, 1, 1))
    await page.getByRole('button', { name: 'Reset camera' }).tap()
    await frame(page)
    await touchSquare(page)
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '4')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '25.00')
  })

  test('double-tapping the floor adds furniture at that spot', async ({ page }) => {
    await drawOnScreen(page)
    await touchSquare(page)
    const spot = await gridPoint(page, 1.2, 1.2)
    await page.touchscreen.tap(spot.x, spot.y)
    await page.touchscreen.tap(spot.x, spot.y)
    await expect(page.getByRole('heading', { name: 'Add furniture' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('where you tapped')
    const sofa = page.getByTitle('Add Haven three-seat sofa to room')
    await sofa.scrollIntoViewIfNeeded()
    await sofa.tap()
    const object = (await save(page)).objects[0]
    expect(Math.hypot(object.x - 1.2, object.z - 1.2)).toBeLessThan(0.2)
    const outside = await gridPoint(page, 0, -3.6)
    await page.touchscreen.tap(outside.x, outside.y)
    await page.touchscreen.tap(outside.x, outside.y)
    await expect(page.getByRole('status')).toContainText('inside a room')
  })

  test('measuring wall by wall builds an L-shaped room and opens it in 3D', async ({ page }) => {
    await page.getByRole('button', { name: 'Measure my room' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Measure your room' })
    await expect(dialog.getByRole('button', { name: /Measure with your camera/ })).toBeDisabled()
    await expect(dialog).toContainText('Not available in this browser')
    await dialog.getByRole('button', { name: /Enter wall lengths/ }).tap()
    const length = dialog.getByLabel('Wall length in metres')
    for (const [metres, turn] of [['6', 'Right 90°'], ['2', 'Right 90°'], ['3', 'Left 90°'], ['2', 'Right 90°'], ['3', 'Right 90°']]) {
      await length.fill(metres)
      await dialog.getByRole('radio', { name: turn }).tap()
      await dialog.getByRole('button', { name: 'Add wall' }).tap()
    }
    await expect(dialog.locator('.measure-list li')).toHaveCount(5)
    await length.fill('4,0')
    await dialog.getByRole('button', { name: 'Finish room' }).tap()
    await expect(dialog.getByRole('heading', { name: 'Check your room' })).toBeVisible()
    await expect(dialog).toContainText('6 walls · 18.0 m²')
    await dialog.getByLabel('Ceiling height in metres').fill('2.6')
    await page.screenshot({ path: '/tmp/forma-measure-review-mobile.png' })
    await dialog.getByRole('button', { name: 'Build my room' }).tap()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '6')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '18.00')
    await expect(page.getByRole('status')).toContainText('add doors and windows')
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-view', '3d')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
    const saved = await save(page)
    expect(saved.features.every((wall: { height: number }) => wall.height === 2.6)).toBe(true)
    await page.getByTitle('Undo').click()
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-wall-count', '0')
  })

  test('measuring offers a closing wall for an unfinished outline and reports AR start failures', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'xr', { configurable: true, value: Object.assign(new EventTarget(), { isSessionSupported: async () => true, requestSession: async () => { throw new Error('denied') } }) }))
    await page.reload()
    await page.getByRole('button', { name: 'Measure my room' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Measure your room' })
    await dialog.getByRole('button', { name: /Measure with your camera/ }).tap()
    await expect(dialog.getByRole('alert')).toContainText('AR could not start')
    await expect(page.locator('.ar-overlay')).toBeHidden()
    await dialog.getByRole('button', { name: /Enter wall lengths/ }).tap()
    for (const metres of ['4', '3', '4']) { await dialog.getByLabel('Wall length in metres').fill(metres); await dialog.getByRole('button', { name: 'Add wall' }).tap() }
    await dialog.getByRole('button', { name: 'Finish room' }).tap()
    await expect(dialog.getByRole('alert')).toContainText('3.00 m from where you started')
    await expect(dialog.getByRole('button', { name: 'Build my room' })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Add a closing wall (3.00 m)' }).tap()
    await expect(dialog).toContainText('4 walls · 12.0 m²')
    await dialog.getByRole('button', { name: 'Build my room' }).tap()
    await expect(page.locator('.canvas-frame')).toHaveAttribute('data-floor-area', '12.00')
  })

  test('AR tracking keeps the measuring controls responsive during hit-test jitter', async ({ page }) => {
    await page.addInitScript(() => {
      class Session extends EventTarget {
        x = 0
        inputSources: unknown[] = []
        renderState = {}
        enabledFeatures = ['hit-test', 'dom-overlay']
        requestAnimationFrame(callback: (time: number, frame: unknown) => void) {
          return window.requestAnimationFrame((time) => {
            this.x += 0.02
            const matrix = new Float32Array(16)
            matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1
            const viewer = new Float32Array([1, 0, 0, 0, 0, 0.707, -0.707, 0, 0, 0.707, 0.707, 0, this.x, 1.4, 0, 1])
            const view = { transform: { matrix: viewer }, projectionMatrix: matrix }
            callback(time, {
              getViewerPose: () => ({ transform: { matrix: viewer }, views: [view] }),
              getHitTestResults: () => [{ getPose: () => ({ transform: { matrix } }) }],
            })
          })
        }
        cancelAnimationFrame(id: number) { window.cancelAnimationFrame(id) }
        requestReferenceSpace() { return Promise.resolve({}) }
        requestHitTestSource() { return Promise.resolve({ cancel() {} }) }
        updateRenderState() {}
        end() { this.dispatchEvent(new Event('end')); return Promise.resolve() }
      }
      Object.defineProperty(window, 'XRWebGLBinding', { configurable: true, value: undefined })
      Object.defineProperty(window, 'XRWebGLLayer', { configurable: true, value: class {
        framebuffer = null
        framebufferWidth = 128
        framebufferHeight = 128
        ignoreDepthValues = true
        getViewport() { return { x: 0, y: 0, width: 128, height: 128 } }
      } })
      for (const Context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
        if (Context) Object.defineProperty(Context.prototype, 'makeXRCompatible', { configurable: true, value: async function () {} })
      }
      Object.defineProperty(navigator, 'xr', { configurable: true, value: Object.assign(new EventTarget(), { isSessionSupported: async () => true, requestSession: async () => new Session() }) })
    })
    await page.setViewportSize({ width: 375, height: 812 })
    await page.reload()
    await page.getByRole('button', { name: 'Measure my room' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Measure your room' })
    await dialog.getByRole('button', { name: /Measure with your camera/ }).tap()
    const overlay = page.locator('.ar-overlay')
    await expect(overlay).toBeVisible()
    const start = overlay.getByRole('button', { name: 'Start here' })
    await expect(start).toBeEnabled()
    await start.tap()
    const mark = overlay.getByRole('button', { name: 'Mark corner' })
    const updates = await page.evaluate(() => new Promise<number>((resolve) => {
      const status = document.querySelector('.ar-top > span')!
      let updates = 0
      const observer = new MutationObserver(() => updates++)
      observer.observe(status, { childList: true, characterData: true, subtree: true })
      window.setTimeout(() => { observer.disconnect(); resolve(updates) }, 1000)
    }))
    expect(updates).toBeGreaterThan(0)
    expect(updates).toBeLessThan(16)
    await expect(overlay.locator('.ar-top strong')).toContainText('Wall 1:')
    await mark.tap()
    await expect(overlay.locator('.ar-top strong')).toContainText('Wall 2:')
    await expect(mark).toBeEnabled()
    await overlay.getByRole('button', { name: 'Exit' }).tap()
  })

  test('selection keeps the inspector shut while touch controls move, rotate, replace, and basket items', async ({ page }) => {
    await drawOnScreen(page)
    await touchSquare(page)
    await page.getByRole('button', { name: 'Add furniture' }).tap()
    const sofa = page.getByTitle('Add Haven three-seat sofa to room')
    await sofa.scrollIntoViewIfNeeded()
    await sofa.tap()
    await expect(page.locator('.mobile-sheet')).toHaveCount(0)
    await expect(page.locator('.selection-dock')).toBeVisible()
    const start = await gridPoint(page, 0, 0), end = await gridPoint(page, 0.5, 0.5)
    await touchDrag(page, start, end)
    await page.getByRole('button', { name: 'Rotate selected object 15 degrees' }).tap()
    await page.getByRole('button', { name: 'Add selected object to basket' }).tap()
    await expect(page.locator('.basket-badge')).toHaveCount(1)
    const before = (await save(page)).objects[0]
    expect(before.rotation).toBeCloseTo(Math.PI / 12)
    expect(before.inBasket).toBe(true)
    await page.getByRole('button', { name: 'Open detailed inspector' }).tap()
    await page.getByTitle('Replace with Vancouver corner sofa').tap()
    await expect(page.locator('.mobile-sheet')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Vancouver corner sofa', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Close panel' }).tap()
    const after = (await save(page)).objects[0]
    expect(after.productId).toBe('polihome-vancouver-162638009')
    expect(after.id).toBe(before.id)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.z).toBeCloseTo(before.z)
    expect(after.rotation).toBeCloseTo(before.rotation)
    expect(after.inBasket).toBe(true)
    await page.getByRole('button', { name: 'Flip sofa orientation' }).tap()
    expect((await save(page)).objects[0].mirrored).toBe(true)
    await expect(page.locator('.mobile-sheet')).toHaveCount(0)
    await expect(page.locator('.selection-dock')).toBeVisible()
    const canvas = (await page.locator('.canvas-frame').boundingBox())!
    await page.touchscreen.tap(canvas.x + 20, canvas.y + 300)
    await expect(page.locator('.selection-dock')).toHaveCount(0)
  })
})
