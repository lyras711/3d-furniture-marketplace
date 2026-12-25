import { test, expect } from '@playwright/test'
import { products } from './src/catalog'
import { parseCommand, parseHome } from './src/commands'
import { blockedDoors, fitsFloor, getFloorRegions, isProject, isWallMounted, overlaps, placementWarnings, wallEndpoints, type ProjectState } from './src/editor'
import { emptyRooms, furnishHome, homeStyles, roomObjects } from './src/furnish'
import { buildHome, generateHome, guessRooms, homeArea, homeSizes, moveWall, patchRoom, resizeHome, roomKindOf, roomsOf, setSpan, spanRooms, spanState, wallSpans, type HomePlan } from './src/homePlan'

let ids = 0
const makeId = (prefix: string) => `${prefix}-${++ids}`
const home = (bedrooms: number, area = homeSizes[bedrooms].start) => buildHome(generateHome({ bedrooms, area }), 'Test home', 0.02)
/** Rooms reachable from each other through doors and openings. */
function connected(project: ProjectState) {
  const rooms = roomsOf(project), links = project.features.filter((f) => f.type === 'door').map((door) => [1, -1].map((side) => rooms.findIndex((room) => { const p = { x: door.x + Math.sin(door.rotation) * 0.3 * side, z: door.z + Math.cos(door.rotation) * 0.3 * side }; return getFloorRegions(project.features).find((r) => r.id === room.id)!.points.length > 0 && inside(p, room.region.points) })))
  const seen = new Set([0]), queue = [0]
  while (queue.length) { const at = queue.pop()!; links.forEach(([a, b]) => { const next = a === at ? b : b === at ? a : -1; if (next >= 0 && !seen.has(next)) { seen.add(next); queue.push(next) } }) }
  return seen.size === rooms.length
}
const inside = (p: { x: number; z: number }, ring: { x: number; z: number }[]) => ring.reduce((hit, a, i) => { const b = ring[(i + ring.length - 1) % ring.length]; return (a.z > p.z) !== (b.z > p.z) && p.x < (b.x - a.x) * (p.z - a.z) / (b.z - a.z) + a.x ? !hit : hit }, false)

for (const bedrooms of [0, 1, 2, 3, 4]) test(`generated ${bedrooms}-bedroom homes close, match their size and can be walked through`, () => {
  const { min, max, start } = homeSizes[bedrooms]
  for (const area of [min, start, max]) {
    const project = home(bedrooms, area), rooms = roomsOf(project)
    expect(isProject(project)).toBe(true)
    expect(homeArea(project)).toBeCloseTo(area, 0)
    expect(rooms.filter((room) => room.kind === 'bedroom')).toHaveLength(bedrooms)
    expect(rooms.every((room) => room.labels.length === 1)).toBe(true)
    expect(connected(project)).toBe(true)
    expect(project.features.filter((f) => f.type === 'window').length).toBeGreaterThan(1)
  }
})

test('furnishing keeps every piece inside, apart and clear of doors, at its real size', () => {
  for (const bedrooms of [0, 1, 2, 3, 4]) {
    const project = home(bedrooms), started = Date.now(), { project: full, added } = furnishHome(project, products, { style: homeStyles[bedrooms], makeId })
    expect(Date.now() - started).toBeLessThan(4000)
    expect(added).toBeGreaterThan(10)
    const regions = getFloorRegions(full.features)
    full.objects.forEach((object, i) => {
      expect(fitsFloor(object, full, regions)).toBe(true)
      expect(blockedDoors(object, full, regions)).toEqual([])
      full.objects.slice(i + 1).forEach((other) => expect(overlaps(object, other)).toBe(false))
    })
    expect(placementWarnings(full).map((w) => w.message)).toEqual([])
    const names = roomsOf(full).map((room) => ({ kind: room.kind, has: roomObjects(full, room).map((o) => products.find((p) => p.id === o.productId)!.category) }))
    names.filter((r) => r.kind === 'bedroom').forEach((r) => expect(r.has).toContain('Bed'))
    names.filter((r) => r.kind === 'bathroom').forEach((r) => expect(r.has).toContain('Toilet'))
    names.filter((r) => r.kind === 'kitchen').forEach((r) => expect(r.has).toContain('Kitchen counter'))
    names.filter((r) => r.kind === 'living').forEach((r) => expect(r.has.some((c) => /sofa/i.test(c))).toBe(true))
    expect(full.objects.some((object) => object.inBasket)).toBe(false)
  }
})

test('emptying a room keeps basket pieces and other rooms', () => {
  const full = furnishHome(home(2), products, { makeId }).project, living = roomsOf(full).find((room) => room.kind === 'living')!
  const kept = roomObjects(full, living)[0], marked = { ...full, objects: full.objects.map((o) => o.id === kept.id ? { ...o, inBasket: true } : o) }
  const emptied = emptyRooms(marked, [living.id])
  expect(roomObjects(emptied, living).map((o) => o.id)).toEqual([kept.id])
  expect(emptied.objects.length).toBe(full.objects.length - roomObjects(full, living).length + 1)
})

test('rooms read separately with gaps, tilt and noise become shared walls', () => {
  const plan: HomePlan = { rooms: [
    { name: 'Σαλόνι', kind: 'living', polygon: [{ x: 0.05, z: 0 }, { x: 4.9, z: 0.06 }, { x: 4.92, z: 4 }, { x: 0, z: 3.95 }] },
    { name: 'Bedroom', kind: 'bedroom', polygon: [{ x: 5.12, z: 0.1 }, { x: 9, z: 0 }, { x: 9.05, z: 4.05 }, { x: 5.1, z: 4 }] },
    { name: 'Bath', kind: 'bathroom', polygon: [{ x: 5.08, z: 4.2 }, { x: 9, z: 4.22 }, { x: 8.95, z: 6.4 }, { x: 5.1, z: 6.4 }] },
  ], openings: [{ type: 'door', a: { x: 5, z: 1 }, b: { x: 5, z: 1.8 } }, { type: 'door', a: { x: 6, z: 4.1 }, b: { x: 6.8, z: 4.1 } }, { type: 'window', a: { x: 1, z: 0 }, b: { x: 2.6, z: 0 } }] }
  const project = buildHome(plan, 'Noisy')
  expect(roomsOf(project).map((room) => room.kind).sort()).toEqual(['bathroom', 'bedroom', 'living'])
  expect(project.features.filter((f) => f.type === 'wall')).toHaveLength(6)
  expect(project.features.filter((f) => f.type === 'door')).toHaveLength(2)
  project.features.filter((f) => f.type === 'wall').forEach((wall) => { const [a, b] = wallEndpoints(wall); expect(Math.min(Math.abs(a.x - b.x), Math.abs(a.z - b.z))).toBeLessThan(0.001) })
  expect(roomKindOf('Υπνοδωμάτιο 2')).toBe('bedroom'); expect(roomKindOf('WC')).toBe('bathroom'); expect(roomKindOf('Κουζίνα')).toBe('kitchen')
})

test('a wall stretch between two rooms switches between wall, door, opening and nothing', () => {
  const project = home(2), rooms = roomsOf(project), found = project.features.filter((f) => f.type === 'wall').flatMap((wall) => wallSpans(project, wall).map((span) => ({ wall, span }))).find(({ wall, span }) => spanRooms(rooms, wall, span).sort().join() === 'Kitchen,Living room')!
  expect(spanState(project, found.wall, found.span)).toBe('opening')
  const solid = setSpan(project, found.wall.id, found.span, 'wall', makeId('span'))
  expect(spanState(solid, found.wall, found.span)).toBe('wall')
  expect(spanState(setSpan(solid, found.wall.id, found.span, 'door', makeId('span')), found.wall, found.span)).toBe('door')
  const open = setSpan(solid, found.wall.id, found.span, 'none', makeId('span'))
  expect(roomsOf(open)).toHaveLength(rooms.length - 1)
  expect(roomsOf(open).some((room) => room.name.includes(' + '))).toBe(true)
})

test('sliding a wall resizes both rooms, keeps them closed and takes furniture along', () => {
  const project = furnishHome(home(2), products, { makeId }).project, rooms = roomsOf(project), bed1 = rooms.find((r) => r.name === 'Bedroom 1')!
  const wall = project.features.find((f) => f.type === 'wall' && wallSpans(project, f).some((span) => spanRooms(rooms, f, span).sort().join() === 'Bedroom 1,Bedroom 2'))!
  const moved = moveWall(project, wall.id, 0.3), next = roomsOf(moved)
  expect(next).toHaveLength(rooms.length)
  expect(homeArea(moved)).toBeCloseTo(homeArea(project), 2)
  expect(Math.abs(next.find((r) => r.name === 'Bedroom 1')!.area - bed1.area)).toBeGreaterThan(0.5)
  expect(moveWall(project, wall.id, 30)).toBe(project)
})

test('resizing to a known total area scales rooms but never furniture', () => {
  const project = furnishHome(home(1), products, { makeId }).project, resized = resizeHome(project, 70)!
  expect(homeArea(resized)).toBeCloseTo(70, 1)
  expect(resized.objects.map((o) => o.productId)).toEqual(project.objects.map((o) => o.productId))
  expect(resizeHome(project, 5000)).toBeNull()
})

test('unnamed rooms get editable guesses and names survive edits', () => {
  const project = { ...home(2), roomLabels: undefined }, { project: named, guessed } = guessRooms(project), rooms = roomsOf(named)
  expect(guessed).toBe(rooms.length)
  expect(rooms.filter((room) => room.kind === 'living')).toHaveLength(1)
  const patched = patchRoom(named, rooms[0], { name: 'Library', kind: 'office' })
  expect(roomsOf(patched)[0]).toMatchObject({ name: 'Library', kind: 'office' })
  expect(isProject(patched)).toBe(true)
})

test('typed requests are understood, scoped to rooms, and fall back to search', () => {
  const rooms = roomsOf(home(2)), read = (text: string) => { const { command, rooms: scope } = parseCommand(text, products, rooms); return { ...command, scope: scope?.map((r) => r.name) } }
  expect(read('Make the whole home Japandi')).toMatchObject({ do: 'style', style: { id: 'japandi' }, scope: undefined })
  expect(read('walnut floors in the living room')).toMatchObject({ do: 'floor', finish: 'Walnut', scope: ['Living room'] })
  expect(read('paint the walls olive')).toMatchObject({ do: 'wall', finish: 'Olive' })
  expect(read('add two plants to bedroom 1')).toMatchObject({ do: 'add', productId: 'plant-olive', count: 2, scope: ['Bedroom 1'] })
  expect(read('add a bed to the bedroom')).toMatchObject({ do: 'add', productId: 'bed-cloud' })
  expect(read('remove the sofa')).toMatchObject({ do: 'remove' })
  expect(read('cheaper sofa')).toMatchObject({ do: 'swap', cheaper: true })
  expect(read('empty the kitchen')).toMatchObject({ do: 'empty', scope: ['Kitchen'] })
  expect(read('another look')).toMatchObject({ do: 'reshuffle' })
  expect(read('it is 95 m²')).toMatchObject({ do: 'size', area: 95 })
  expect(read('velvet ottoman')).toMatchObject({ do: 'search', query: 'velvet ottoman' })
  expect(parseHome('3 bed flat, 95 sqm, dark and moody, empty', { bedrooms: 2, area: 82, furnished: true, style: 'warm-minimal' })).toEqual({ bedrooms: 3, area: 95, furnished: false, style: 'dark-moody' })
})
