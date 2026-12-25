import { test, expect } from '@playwright/test'
import { products } from './src/catalog'
import { getFloorRegions, isProject, polygonArea, wallEndpoints, type ProjectState } from './src/editor'
import { furnishHome } from './src/furnish'
import { buildHome, generateHome, homeArea, homeSizes, roomsOf } from './src/homePlan'
import { homeFromRead, normalizeHomeRead, planScale, readPlanOnDevice, snapToInk, type GrayImage } from './src/homeRead'

const PX = 80, MARGIN = 90
/** Draws a home the way an architect would: walls (solid or two outlines), window lines and door swings. */
function draw(project: ProjectState, outlined = false) {
  const width = Math.round(project.width * PX) + MARGIN, height = Math.round(project.length * PX) + MARGIN, gray = new Uint8Array(width * height).fill(255)
  const at = (x: number, z: number) => [Math.round(x * PX + width / 2), Math.round(z * PX + height / 2)]
  const fill = (x0: number, z0: number, x1: number, z1: number, tone: number) => { const [a, b] = at(Math.min(x0, x1), Math.min(z0, z1)), [c, d] = at(Math.max(x0, x1), Math.max(z0, z1)); for (let y = b; y <= d; y++) for (let x = a; x <= c; x++) if (x >= 0 && y >= 0 && x < width && y < height) gray[y * width + x] = tone }
  const T = 0.09, walls = project.features.filter((f) => f.type === 'wall').map((f) => wallEndpoints(f))
  for (const [a, b] of walls) fill(Math.min(a.x, b.x) - T, Math.min(a.z, b.z) - T, Math.max(a.x, b.x) + T, Math.max(a.z, b.z) + T, 20)
  if (outlined) for (const [a, b] of walls) fill(Math.min(a.x, b.x) - T + 0.03, Math.min(a.z, b.z) - T + 0.03, Math.max(a.x, b.x) + T - 0.03, Math.max(a.z, b.z) + T - 0.03, 255)
  for (const f of project.features.filter((f) => f.type !== 'wall')) {
    const c = Math.abs(Math.cos(f.rotation)) > 0.5, hx = c ? f.width / 2 : T, hz = c ? T : f.width / 2
    fill(f.x - hx, f.z - hz, f.x + hx, f.z + hz, 255)
    if (f.type === 'window') for (const s of [-1, 0, 1]) c ? fill(f.x - hx, f.z + s * T * 0.8, f.x + hx, f.z + s * T * 0.8, 60) : fill(f.x + s * T * 0.8, f.z - hz, f.x + s * T * 0.8, f.z + hz, 60)
    else if (f.style !== 'opening') for (let i = 0; i <= 200; i++) { const angle = i / 200 * Math.PI / 2, u = -f.width / 2 + Math.cos(angle) * f.width, v = Math.sin(angle) * f.width, [x, y] = c ? at(f.x + u, f.z + v) : at(f.x + v, f.z + u); if (x > 0 && y > 0 && x < width && y < height) gray[y * width + x] = 60 }
  }
  const image: GrayImage = { data: gray, width, height }
  const data = new Uint8ClampedArray(width * height * 4); gray.forEach((v, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255 })
  const toRead = (p: { x: number; z: number }) => ({ x: (p.x * PX + width / 2) / width * 1000, y: (p.z * PX + height / 2) / height * 1000 })
  return { image, rgba: { data, width, height }, toRead }
}
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5 }
/** A model answer for a drawn home, with every corner misplaced by up to `error` thousandths. */
function answer(project: ProjectState, toRead: ReturnType<typeof draw>['toRead'], error: number, seed: number, extra = {}) {
  const noise = random(seed), near = (p: { x: number; z: number }) => { const q = toRead(p); return { x: q.x + noise() * 2 * error, y: q.y + noise() * 2 * error } }
  return { planImage: 0, rooms: roomsOf(project).map((room) => ({ name: room.name, kind: room.kind, outline: room.region.points.map(near), widthMeters: 0, lengthMeters: 0, areaMeters: 0, confidence: 0.9 })),
    openings: project.features.filter((f) => f.type !== 'wall').map((f) => { const d = { x: Math.cos(f.rotation) * f.width / 2, z: -Math.sin(f.rotation) * f.width / 2 }; return { type: f.type === 'window' ? 'window' : f.style === 'opening' ? 'opening' : 'door', a: near({ x: f.x - d.x, z: f.z - d.z }), b: near({ x: f.x + d.x, z: f.z + d.z }) } }),
    dimensions: [], items: [], totalAreaMeters: 0, ceilingHeightMeters: 0, warnings: [], ...extra }
}
const truth = (bedrooms: number) => buildHome(generateHome({ bedrooms, area: homeSizes[bedrooms].start }), 'Truth', 0.02)

for (const outlined of [false, true]) test(`a misread ${outlined ? 'outlined' : 'solid'} plan is corrected onto its drawn walls`, () => {
  const report: string[] = []
  for (const bedrooms of [1, 2, 3]) for (const seed of [1, 2, 3]) {
    const real = truth(bedrooms), { image, toRead } = draw(real, outlined), read = normalizeHomeRead(answer(real, toRead, 9, seed), 1)
    const { project } = homeFromRead(read, image, 'Read', { image, area: homeArea(real) }), rooms = roomsOf(project)
    expect(isProject(project)).toBe(true)
    expect(rooms.map((r) => r.name).sort()).toEqual(roomsOf(real).map((r) => r.name).sort())
    const worst = Math.max(...roomsOf(real).map((r) => Math.abs(rooms.find((o) => o.name === r.name)!.area / r.area - 1)))
    const openings = (p: ProjectState) => p.features.filter((f) => f.type !== 'wall').length
    report.push(`${bedrooms} bed: worst room ${(worst * 100).toFixed(1)}%, openings ${openings(project)}/${openings(real)}`)
    expect(worst).toBeLessThan(0.06)
    expect(openings(project)).toBeGreaterThanOrEqual(openings(real) - 1)
  }
  console.log(report.join('\n'))
})

test('scale comes from the best clue: typed size, printed dimensions, room sizes, then doors', () => {
  const real = truth(2), { image, toRead } = draw(real), size = homeArea(real), read = (extra = {}) => normalizeHomeRead(answer(real, toRead, 0, 1, extra), 1)
  const [a, b] = wallEndpoints(real.features.find((f) => f.type === 'wall' && f.width > 6)!), meters = Math.hypot(a.x - b.x, a.z - b.z), dimension = { a: toRead(a), b: toRead(b), meters }
  expect(homeArea(homeFromRead(read(), image, 'x', { area: 95 }).project)).toBeCloseTo(95, 1)
  const printed = homeFromRead(read({ dimensions: [dimension, dimension, { ...dimension, meters: meters * 3 }] }), image, 'x')
  expect(printed.basis).toBe('dimensions'); expect(homeArea(printed.project) / size).toBeCloseTo(1, 1)
  const doors = homeFromRead(read(), image, 'x')
  expect(doors.basis).toBe('doors'); expect(Math.abs(homeArea(doors.project) / size - 1)).toBeLessThan(0.25)
  expect(planScale(read({ totalAreaMeters: size }), image.width, image.height)).toMatchObject({ basis: 'area' })
})

test('one bad entry in a model answer is skipped and checking twice changes nothing', () => {
  const real = truth(1), { toRead } = draw(real), good = answer(real, toRead, 0, 1, { totalAreaMeters: 52, items: [{ room: 1, category: 'Sofa', name: 'Blue sofa', widthCm: 210, depthCm: 90, heightCm: 80, color: '#345678' }, { room: 99, category: 'Sofa' }, { room: 0, category: 'Spaceship', widthCm: 10, depthCm: 10, heightCm: 10 }] })
  const messy = { ...good, rooms: [{ name: 'Broken', outline: [{ x: 1, y: 1 }] }, ...good.rooms, null], openings: [...good.openings, { type: 'door', a: { x: 5 } }, { type: 'portal', a: { x: 1, y: 1 }, b: { x: 90, y: 1 } }], dimensions: [{ a: null }], warnings: [5, 'Blurry corner'] }
  const read = normalizeHomeRead(messy, 1)
  expect(read.rooms).toHaveLength(good.rooms.length); expect(read.openings).toHaveLength(good.openings.length); expect(read.items).toHaveLength(1)
  expect(read.items[0].room).toBe(0)
  expect(normalizeHomeRead(JSON.parse(JSON.stringify(read)), 1)).toEqual(read)
  expect(() => normalizeHomeRead({ rooms: [] }, 1)).toThrow('No rooms')
})

test('photos become a home of the rooms seen, with the owner’s own furniture in them', () => {
  const read = normalizeHomeRead({ planImage: -1, rooms: [{ name: 'Lounge', kind: 'living', widthMeters: 4.5, lengthMeters: 5 }, { name: 'Main bedroom', kind: 'bedroom', widthMeters: 3.5, lengthMeters: 4 }, { name: 'Kitchen', kind: 'kitchen', widthMeters: 3, lengthMeters: 3 }, { name: 'Shower room', kind: 'bathroom', widthMeters: 2, lengthMeters: 2 }], items: [{ room: 0, category: 'Sofa', name: 'Blue sofa', widthCm: 210, depthCm: 90, heightCm: 80, color: '#345678' }, { room: 1, category: 'Bed', name: 'Oak bed', widthCm: 160, depthCm: 205, heightCm: 90, color: '#a08060' }] }, 4)
  const { project, items, source } = homeFromRead(read, { width: 1, height: 1 }, 'Photos')
  expect(source).toBe('photos'); expect(project.planImport?.scaleCalibrated).toBe(false)
  let id = 0
  const { project: full } = furnishHome(project, products, { owned: items, ownedOnly: true, makeId: (p) => `${p}-${id++}` })
  expect(full.objects.map((o) => o.custom?.name).sort()).toEqual(['Blue sofa', 'Oak bed'])
  expect(full.objects.every((o) => !o.productId && !o.inBasket)).toBe(true); expect(isProject(full)).toBe(true)
  const single = homeFromRead(normalizeHomeRead({ planImage: -1, rooms: [{ name: 'Bedroom', kind: 'bedroom', widthMeters: 3, lengthMeters: 4 }] }, 1), { width: 1, height: 1 }, 'One').project
  expect(homeArea(single)).toBeCloseTo(12, 1)
})

for (const outlined of [false, true]) test(`${outlined ? 'outlined' : 'solid'} plans are read on the device into closed, named rooms of the right size`, () => {
  for (const bedrooms of [0, 1, 2, 3, 4]) {
    const real = truth(bedrooms), { rgba } = draw(real, outlined), { project } = readPlanOnDevice(rgba, 'Local', homeArea(real)), unsized = readPlanOnDevice(rgba, 'Local')
    const areas = (p: ProjectState) => getFloorRegions(p.features).map((r) => r.area).sort((a, b) => a - b), count = (p: ProjectState, type: string) => p.features.filter((f) => f.type === type).length
    console.log(bedrooms, 'bed', areas(project).map((v) => v.toFixed(1)).join(' '), '| real', areas(real).map((v) => v.toFixed(1)).join(' '), `| doors ${count(project, 'door')}/${count(real, 'door')} windows ${count(project, 'window')}/${count(real, 'window')} | size from ${unsized.basis}: ${homeArea(unsized.project).toFixed(0)} of ${homeArea(real).toFixed(0)}`)
    expect(areas(project)).toHaveLength(areas(real).length)
    areas(project).forEach((area, i) => expect(Math.abs(area / areas(real)[i] - 1)).toBeLessThan(0.08))
    expect(roomsOf(project).every((room) => room.labels.length === 1)).toBe(true)
    expect(count(project, 'door')).toBeGreaterThanOrEqual(count(real, 'door') - 1)
    expect(count(project, 'window')).toBeGreaterThanOrEqual(count(real, 'window') - 1)
    expect(Math.abs(homeArea(unsized.project) / homeArea(real) - 1)).toBeLessThan(0.3)
  }
})

test('a cluttered drawing is refused on the device instead of becoming dozens of rooms', () => {
  const { rgba } = draw(truth(2)), noise = random(7), { width, height, data } = rgba
  for (let n = 0; n < 260; n++) { // furniture, text and tiles as heavy as the walls
    const x = Math.round((noise() + 0.5) * (width - 160)), y = Math.round((noise() + 0.5) * (height - 160)), w = 20 + Math.round((noise() + 0.5) * 120), h = 6 + Math.round((noise() + 0.5) * 12), upright = noise() > 0
    for (let a = 0; a < (upright ? h : w); a++) for (let b = 0; b < (upright ? w : h); b++) { const i = ((y + b) * width + x + a) * 4; data[i] = data[i + 1] = data[i + 2] = 20 }
  }
  expect(() => readPlanOnDevice(rgba, 'Busy')).toThrow('too much detail')
})

test('open-plan rooms never leak through an outer wall, and gaps between rooms do not become rooms', () => {
  const square = (x0: number, z0: number, x1: number, z1: number) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]
  const project = buildHome({ rooms: [{ name: 'Living', kind: 'living', polygon: square(0, 0, 5, 4) }, { name: 'Kitchen', kind: 'kitchen', polygon: square(5, 0, 8, 4) }, { name: 'Bath', kind: 'bathroom', polygon: square(0, 4, 3, 6) }, { name: 'Bedroom', kind: 'bedroom', polygon: square(3.8, 4, 8, 6) }],
    openings: [{ type: 'none', a: { x: 5, z: 0 }, b: { x: 5, z: 4 } }, { type: 'none', a: { x: 0, z: 0 }, b: { x: 0, z: 4 } }] }, 'Open')
  expect(roomsOf(project).map((room) => room.name).sort()).toEqual(['Bath', 'Bedroom', 'Living + Kitchen'])
  expect(homeArea(project)).toBeGreaterThan(32 + 6 + 8.4 - 0.1)
})

test('photos keep an open dining area with its furniture, use the floors seen, and skip rooms only glimpsed', () => {
  const read = normalizeHomeRead({ planImage: -1, rooms: [{ name: 'Lounge', kind: 'living', widthMeters: 4.5, lengthMeters: 5, confidence: 0.6, floor: 'Carpet' }, { name: 'Dining', kind: 'dining', widthMeters: 4, lengthMeters: 3, confidence: 0.6 }, { name: 'Kitchen', kind: 'kitchen', widthMeters: 3, lengthMeters: 3, confidence: 0.5 }, { name: 'Bedroom', kind: 'bedroom', widthMeters: 3.5, lengthMeters: 4, confidence: 0.6, floor: 'Lava' }, { name: 'Glimpsed', kind: 'bedroom', widthMeters: 3, lengthMeters: 3, confidence: 0.1 }, { name: 'Bathroom', kind: 'bathroom', widthMeters: 2, lengthMeters: 2.5, confidence: 0.6 }],
    items: [{ room: 1, category: 'Dining table', name: 'Our table', widthCm: 150, depthCm: 90, heightCm: 75 }, { room: 4, category: 'Bed', name: 'Not ours', widthCm: 160, depthCm: 200, heightCm: 60 }, { room: 5, category: 'Mirror', name: 'Wide mirror', widthCm: 180, depthCm: 3, heightCm: 90 }] }, 6)
  const { project, items, warnings } = homeFromRead(read, { width: 1, height: 1 }, 'Photos'), rooms = roomsOf(project)
  expect(rooms.filter((room) => room.kind === 'bedroom').map((room) => room.name)).toEqual(['Bedroom'])
  expect(rooms.find((room) => room.name === 'Lounge')!.labels[0].floor).toBe('Carpet')
  expect(rooms.find((room) => room.name === 'Bedroom')!.labels[0].floor).toBeUndefined()
  expect(items.map((item) => item.name)).toEqual(['Our table', 'Wide mirror']); expect(warnings.join()).not.toContain('Dining')
  let id = 0
  const table = furnishHome(project, products, { owned: items, ownedOnly: true, makeId: (p) => `${p}-${id++}` }).project.objects.find((o) => o.custom?.name === 'Our table')!
  expect(table).toBeTruthy()
})

test('doors read too narrow do not blow the home up to a mansion', () => {
  const room = (name: string, kind: string, x: number, y: number) => ({ name, kind, confidence: 0.9, outline: [{ x, y }, { x: x + 300, y }, { x: x + 300, y: y + 300 }, { x, y: y + 300 }] })
  const read = (door: number) => normalizeHomeRead({ planImage: 0, rooms: [room('Living', 'living', 100, 100), room('Bed', 'bedroom', 400, 100), room('Kitchen', 'kitchen', 100, 400), room('Bath', 'bathroom', 400, 400)], openings: [200, 500].map((x) => ({ type: 'door', a: { x, y: 400 }, b: { x: x + door, y: 400 } })) }, 1)
  expect(planScale(read(70), 1000, 1000).basis).toBe('doors')
  const tooSmall = planScale(read(20), 1000, 1000)
  expect(tooSmall.basis).toBe('assumed'); expect(360_000 * tooSmall.scale ** 2).toBeLessThan(100)
})

test('snapping leaves an edge alone when there is no wall near it', () => {
  const blank: GrayImage = { data: new Uint8Array(400 * 300).fill(255), width: 400, height: 300 }, square = [{ x: 100, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 500 }, { x: 100, y: 500 }]
  snapToInk(square, blank).forEach((p, i) => { expect(p.x).toBeCloseTo(square[i].x, 6); expect(p.y).toBeCloseTo(square[i].y, 6) })
  expect(Math.abs(polygonArea(square.map((p) => ({ x: p.x, z: p.y }))))).toBe(160000)
})
