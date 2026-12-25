import { clamp, floorColors, isProject, polygonArea, roomKinds, type Point, type ProjectState, type RoomKind } from './editor'
import type { OwnedItem } from './furnish'
import { buildFromWalls, buildHome, generateHome, guessRooms, homeArea, homeSizes, kindNames, resizeHome, roomKindOf, type HomeOpening, type HomePlan } from './homePlan'
import { readPlanPixels, type PlanPixels } from './planPixels'

export type ReadPoint = { x: number; y: number }
export type HomeReadImage = { data: string; mimeType: 'image/jpeg' | 'image/png'; width: number; height: number }
export type HomeReadRequest = { images: HomeReadImage[]; area?: number }
/** What the vision model saw. Plan coordinates are 0–1000 across and down the plan image. */
export type HomeRead = {
  planImage: number
  rooms: { name: string; kind: RoomKind; outline: ReadPoint[]; width: number; length: number; area: number; confidence: number; floor?: string }[]
  openings: { type: HomeOpening['type']; a: ReadPoint; b: ReadPoint }[]
  dimensions: { a: ReadPoint; b: ReadPoint; meters: number }[]
  items: OwnedItem[]; totalArea: number; ceilingHeight: number; warnings: string[]
}

export const ownedCategories = ['Sofa', 'Coffee table', 'Dining table', 'Dining chair', 'TV unit', 'Wall TV', 'Shelving', 'Bed', 'Nightstand', 'Rug', 'Floor lamp', 'Pendant light', 'Plant', 'Wall art', 'Mirror', 'Kitchen counter', 'Kitchen island', 'Refrigerator', 'Wall cabinet', 'Toilet', 'Shower', 'Bathtub', 'Bathroom vanity']
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const array = (value: unknown, max: number) => Array.isArray(value) ? value.slice(0, max).map(record) : []
const num = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : 0
const readPoint = (value: unknown): ReadPoint | null => { const p = record(value); return typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= -20 && p.y >= -20 && p.x <= 1020 && p.y <= 1020 ? { x: clamp(p.x, 0, 1000), y: clamp(p.y, 0, 1000) } : null }
const text = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''

/** Keeps every usable part of a model answer. Accepts its own output, because the server and the browser both check it. One bad entry is skipped, not a reason to reject the home. */
export function normalizeHomeRead(value: unknown, imageCount: number): HomeRead {
  const raw = record(value), planImage = typeof raw.planImage === 'number' && Number.isInteger(raw.planImage) && raw.planImage >= 0 && raw.planImage < imageCount ? raw.planImage : -1
  const kept = new Map<number, number>(), rooms: HomeRead['rooms'] = []
  array(raw.rooms, 40).forEach((room, index) => {
    const outline = (Array.isArray(room.outline) ? room.outline.slice(0, 24) : []).map(readPoint).filter((p) => p !== null)
    const width = num(room.widthMeters ?? room.width, 0.6, 30), length = num(room.lengthMeters ?? room.length, 0.6, 30), area = num(room.areaMeters ?? room.area, 0.5, 600)
    if (planImage >= 0 ? outline.length < 3 || Math.abs(polygonArea(outline.map((p) => ({ x: p.x, z: p.y })))) < 60 : !width || !length) return
    const name = text(room.name, 60), kind = roomKinds.includes(room.kind as RoomKind) && room.kind !== 'other' ? room.kind as RoomKind : roomKindOf(name)
    kept.set(index, rooms.length)
    rooms.push({ name: name || kindNames[kind], kind, outline, width, length, area, confidence: num(room.confidence, 0, 1) || 0.5, ...(Object.hasOwn(floorColors, String(room.floor)) ? { floor: String(room.floor) } : {}) })
  })
  const openings = array(raw.openings, 150).flatMap((opening) => {
    const a = readPoint(opening.a), b = readPoint(opening.b), type = opening.type as HomeOpening['type']
    return a && b && ['door', 'opening', 'window', 'balcony', 'none'].includes(type) && Math.hypot(a.x - b.x, a.y - b.y) >= 3 ? [{ type, a, b }] : []
  })
  const dimensions = array(raw.dimensions, 60).flatMap((dimension) => { const a = readPoint(dimension.a), b = readPoint(dimension.b), meters = num(dimension.meters, 0.3, 60); return a && b && meters && Math.hypot(a.x - b.x, a.y - b.y) >= 10 ? [{ a, b, meters }] : [] })
  const items = array(raw.items, 40).flatMap((item): OwnedItem[] => {
    const room = kept.get(Number(item.room)), category = text(item.category, 40), width = num(item.widthCm ?? item.width, 5, 600), depth = num(item.depthCm ?? item.depth, 1, 600), height = num(item.heightCm ?? item.height, 1, 350)
    if (room === undefined || !ownedCategories.includes(category) || !width || !depth || !height) return []
    return [{ room, category, name: text(item.name, 60) || category, width: Math.round(width), depth: Math.round(depth), height: Math.round(height), color: /^#[\da-f]{6}$/i.test(String(item.color)) ? String(item.color) : '#bca58a' }]
  })
  const warnings = (Array.isArray(raw.warnings) ? raw.warnings : []).map((warning) => text(warning, 240)).filter(Boolean).slice(0, 8)
  if (!rooms.length) throw new Error('No rooms were recognised in these images.')
  return { planImage, rooms, openings, dimensions, items, totalArea: num(raw.totalAreaMeters ?? raw.totalArea, 8, 1200), ceilingHeight: num(raw.ceilingHeightMeters ?? raw.ceilingHeight, 2, 6), warnings }
}

const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2 }
export type ScaleBasis = 'area' | 'dimensions' | 'rooms' | 'doors' | 'assumed'
/** Metres per pixel, from the most trustworthy clue available. Odd readings are outvoted by the median. */
export function planScale(read: HomeRead, width: number, height: number, area?: number): { scale: number; basis: ScaleBasis } {
  const px = (p: ReadPoint) => ({ x: p.x * width / 1000, z: p.y * height / 1000 }), length = (a: ReadPoint, b: ReadPoint) => Math.hypot(px(a).x - px(b).x, px(a).z - px(b).z)
  const areas = read.rooms.map((room) => Math.abs(polygonArea(room.outline.map(px)))), total = areas.reduce((sum, value) => sum + value, 0)
  if (area) return { scale: Math.sqrt(area / total), basis: 'area' }
  const agree = (values: number[]) => { const mid = median(values), near = values.filter((v) => Math.abs(v / mid - 1) < 0.12); return near.length >= Math.max(1, values.length * 0.5) ? median(near) : 0 }
  const dimensions = read.dimensions.length ? agree(read.dimensions.map((d) => d.meters / length(d.a, d.b))) : 0
  if (dimensions) return { scale: dimensions, basis: 'dimensions' }
  const rooms = read.rooms.flatMap((room, i) => {
    if (room.area) return [Math.sqrt(room.area / areas[i])]
    return room.width && room.length ? [Math.sqrt(room.width * room.length / areas[i])] : []
  })
  const byRoom = rooms.length ? agree(rooms) : 0
  if (byRoom) return { scale: byRoom, basis: 'rooms' }
  if (read.totalArea) return { scale: Math.sqrt(read.totalArea / total), basis: 'area' }
  const doors = read.openings.filter((o) => o.type === 'door').map((o) => length(o.a, o.b))
  const bedrooms = Math.min(4, read.rooms.filter((room) => room.kind === 'bedroom').length)
  const typical = homeSizes[bedrooms].start
  // Doors are small, so a slightly short reading inflates the whole home. Only trust them when the size suits its bedrooms.
  if (doors.length >= 2) { const scale = 0.82 / median(doors), size = total * scale ** 2; if (size > typical * 0.4 && size < typical * 2.5) return { scale, basis: 'doors' } }
  return { scale: Math.sqrt(typical / total), basis: 'assumed' }
}

export type GrayImage = { data: Uint8Array; width: number; height: number }
/**
 * Moves each room edge onto the drawn wall next to it. The model names the rooms; the pixels say exactly where the walls are.
 * Only near-axis edges move, by at most 2.5% of the image, and only onto a line that is dark along most of the edge.
 */
export function snapToInk(outline: ReadPoint[], image: GrayImage): ReadPoint[] {
  const { data, width, height } = image, points = outline.map((p) => ({ x: p.x * width / 1000, y: p.y * height / 1000 })), next = points.map((p) => ({ ...p }))
  const reach = Math.round(Math.max(width, height) * 0.025)
  points.forEach((a, i) => {
    const j = (i + 1) % points.length, b = points[j], dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y), vertical = dy > dx
    if (Math.min(dx, dy) > Math.max(dx, dy) * 0.12 || Math.max(dx, dy) < 12) return
    const from = Math.round(vertical ? Math.min(a.y, b.y) : Math.min(a.x, b.x)), to = Math.round(vertical ? Math.max(a.y, b.y) : Math.max(a.x, b.x)), at = Math.round(vertical ? (a.x + b.x) / 2 : (a.y + b.y) / 2)
    const inset = (to - from) * 0.08, cover: number[] = []
    for (let offset = -reach; offset <= reach; offset++) {
      let dark = 0, count = 0
      for (let t = Math.round(from + inset); t <= to - inset; t += 2) { const x = vertical ? at + offset : t, y = vertical ? t : at + offset; if (x < 0 || y < 0 || x >= width || y >= height) continue; count++; if (data[y * width + x] < 140) dark++ }
      cover.push(count ? dark / count : 0)
    }
    const peak = Math.max(...cover)
    if (peak < 0.4) return
    // The centre of the wall nearest to the reading: neighbouring dark lines count as one wall.
    const strong = cover.map((value, k) => ({ value, offset: k - reach })).filter((c) => c.value >= peak * 0.65), near = [...strong].sort((p, q) => Math.abs(p.offset) - Math.abs(q.offset))[0], gap = Math.max(4, reach * 0.45)
    let low = near.offset, high = near.offset
    for (const c of strong) if (c.offset > high && c.offset - high <= gap) high = c.offset
    for (const c of [...strong].reverse()) if (c.offset < low && low - c.offset <= gap) low = c.offset
    const shift = (low + high) / 2, axis = vertical ? 'x' : 'y'
    next[i][axis] = next[j][axis] = at + shift
  })
  return next.map((p) => ({ x: p.x / width * 1000, y: p.y / height * 1000 }))
}

export type HomeResult = { project: ProjectState; items: OwnedItem[]; basis: ScaleBasis; source: 'plan' | 'photos' | 'device'; warnings: string[] }
/** Builds the editable home from what was read. */
export function homeFromRead(read: HomeRead, size: { width: number; height: number }, name: string, options: { area?: number; image?: GrayImage } = {}): HomeResult {
  if (read.planImage < 0) return homeFromPhotos(read, name, options.area)
  const { image } = options, snapped = image ? { ...read, rooms: read.rooms.map((room) => ({ ...room, outline: snapToInk(room.outline, image) })) } : read
  const { scale, basis } = planScale(snapped, size.width, size.height, options.area)
  const metres = (p: ReadPoint): Point => ({ x: p.x * size.width / 1000 * scale, z: p.y * size.height / 1000 * scale })
  const plan: HomePlan = { rooms: snapped.rooms.map((room) => ({ name: room.name, kind: room.kind, polygon: room.outline.map(metres), confidence: room.confidence, floor: room.floor })), openings: read.openings.map((o) => ({ type: o.type, a: metres(o.a), b: metres(o.b) })), ...(read.ceilingHeight ? { ceilingHeight: read.ceilingHeight } : {}) }
  const built = buildHome(plan, name)
  // Lining rooms up closes wall gaps, which adds a little area; an area the user typed should still come out exactly.
  const project = options.area ? resizeHome(built, options.area) ?? built : built
  return { project: { ...project, planImport: { provider: 'vertex-ai', confidence: median(read.rooms.map((room) => room.confidence)), scaleCalibrated: basis === 'area' || basis === 'dimensions' || basis === 'rooms' } }, items: read.items, basis, source: 'plan', warnings: read.warnings }
}

/** Photos show rooms but not how they connect, so the rooms seen are laid out like a typical home of that size. */
function homeFromPhotos(read: HomeRead, name: string, area?: number): HomeResult {
  // Rooms only glimpsed through a door are guesses; leave them out when others were seen properly.
  const sure = read.rooms.filter((room) => room.confidence >= 0.25), seen = sure.length ? sure : read.rooms, number = new Map(read.rooms.map((room, i) => [i, seen.indexOf(room)]))
  const owned = read.items.flatMap((item) => { const room = number.get(item.room)!; return room >= 0 ? [{ ...item, room }] : [] })
  const sum = seen.reduce((total, room) => total + room.width * room.length, 0)
  const import_ = (project: ProjectState): ProjectState => ({ ...project, planImport: { provider: 'vertex-ai', confidence: 0.35, scaleCalibrated: false } })
  if (seen.length === 1) {
    const room = seen[0], w = clamp(room.width, 1.2, 20), l = clamp(room.length, 1.2, 20)
    const project = buildHome({ rooms: [{ name: room.name, kind: room.kind, confidence: room.confidence, floor: room.floor, polygon: [{ x: 0, z: 0 }, { x: w, z: 0 }, { x: w, z: l }, { x: 0, z: l }] }], openings: [{ type: 'door', a: { x: 0.5, z: l }, b: { x: 1.3, z: l } }, { type: 'window', a: { x: w / 2 - 0.7, z: 0 }, b: { x: w / 2 + 0.7, z: 0 } }] }, name)
    return { project: import_(area ? resizeHome(project, area) ?? project : project), items: owned, basis: area ? 'area' : 'assumed', source: 'photos', warnings: read.warnings }
  }
  const bedrooms = Math.min(4, seen.filter((room) => room.kind === 'bedroom').length), limits = homeSizes[bedrooms]
  const plan = generateHome({ bedrooms, area: clamp(area ?? sum * 1.12, limits.min, limits.max) }), used = new Set<number>(), renamed = new Map<number, number>()
  plan.rooms.forEach((room, index) => { const match = seen.findIndex((other, i) => !used.has(i) && other.kind === room.kind); if (match >= 0) { used.add(match); renamed.set(match, index); room.name = seen[match].name; room.confidence = seen[match].confidence; room.floor = seen[match].floor } })
  // A dining area without its own room is part of the living room, and so is its furniture.
  const lounge = plan.rooms.findIndex((room) => room.kind === 'living' || room.kind === 'studio')
  seen.forEach((room, i) => { if (!used.has(i) && lounge >= 0 && (room.kind === 'dining' || room.kind === 'living' || (room.kind === 'kitchen' && plan.rooms[lounge].kind === 'studio'))) { used.add(i); renamed.set(i, lounge) } })
  const project = buildHome(plan, name, 0.02), missing = seen.filter((_, i) => !used.has(i)).map((room) => room.name)
  return { project: import_(area && Math.abs(homeArea(project) - area) > 1 ? resizeHome(project, area) ?? project : project), items: owned.flatMap((item) => renamed.has(item.room) ? [{ ...item, room: renamed.get(item.room)! }] : []), basis: area ? 'area' : 'assumed', source: 'photos', warnings: [...read.warnings, ...(missing.length ? [`Not placed yet: ${missing.join(', ')}.`] : [])] }
}

/** Reads a clean, upright floor plan without AI: walls, doors and windows, but no names, slanted walls or furniture. */
export function readPlanOnDevice(image: { data: ArrayLike<number>; width: number; height: number }, name: string, area?: number): HomeResult {
  const long = Math.max(image.width, image.height), metres = (plan: PlanPixels, scale: number) => buildFromWalls(plan.walls.map((wall) => ({ a: { x: wall.a.x * scale, z: wall.a.y * scale }, b: { x: wall.b.x * scale, z: wall.b.y * scale }, thickness: wall.thickness * scale })), plan.openings.map((o) => ({ type: o.type, a: { x: o.a.x * scale, z: o.a.y * scale }, b: { x: o.b.x * scale, z: o.b.y * scale } })), name)
  const plan = readPlanPixels(image)
  if (!plan) throw new Error('This drawing has too much detail to read on this device. AI reading handles it better, or draw the walls yourself.')
  const doors = plan.openings.filter((o) => o.type === 'door').map((o) => Math.hypot(o.a.x - o.b.x, o.a.y - o.b.y)), measured = doors.length ? 0.82 / median(doors) : 0
  // Small arcs in furniture can look like doors. Walls are 7–32 cm thick, which shows whether the size makes sense.
  const byDoor = plan.thickness * measured >= 0.07 && plan.thickness * measured <= 0.32 ? measured : 0
  // Openings and wall joints have minimum real sizes, so build at a realistic scale before setting the final area.
  let project = metres(plan, 12 / long), basis: ScaleBasis = 'assumed'
  const target = area ?? (byDoor ? homeArea(project) * (byDoor / (12 / long)) ** 2 : 80)
  if (area) basis = 'area'; else if (byDoor && target >= 10 && target <= 500) basis = 'doors'
  if (basis === 'doors' && (target / plan.rooms < 4 || target / plan.rooms > 45)) basis = 'assumed'
  const wanted = basis === 'assumed' ? 80 : target
  project = metres(plan, Math.min(37.9 / long, 12 / long * Math.sqrt(wanted / homeArea(project))))
  project = resizeHome(project, wanted) ?? project
  if (!isProject(project)) throw new Error('This plan is too detailed to read on the device. Crop it to one floor.')
  return { project: { ...guessRooms(project).project, planImport: { provider: 'local', confidence: 0.5, scaleCalibrated: basis === 'area' } }, items: [], basis, source: 'device', warnings: ['Read on this device without AI: room names are guesses, and slanted walls are not recognised.'] }
}
