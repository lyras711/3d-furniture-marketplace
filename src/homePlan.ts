import { addWallSegment, attachOpening, clamp, emptyProject, eraseWallSegment, fitsFloor, getFloorRegions, isProject, isWallMounted, pointInPolygon, polygonArea, refreshOpenings, wallEndpoints, wallFromPoints, type FloorRegion, type Point, type ProjectRoomLabel, type ProjectState, type RoomFeature, type RoomKind } from './editor'

/**
 * One description of a home that every way in (sentence, floor plan, photos) produces.
 * Rooms are outlines in metres; walls are derived from them, so rooms always close.
 */
export type HomeRoom = { name: string; kind: RoomKind; polygon: Point[]; confidence?: number; /** A floor finish seen in photos. */ floor?: string }
/** `none` means the rooms are open to each other along a–b: no wall there. */
export type HomeOpening = { type: 'door' | 'opening' | 'window' | 'balcony' | 'none'; a: Point; b: Point; height?: number; sillHeight?: number }
export type HomePlan = { rooms: HomeRoom[]; openings: HomeOpening[]; ceilingHeight?: number }

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
export const kindNames: Record<RoomKind, string> = { living: 'Living room', kitchen: 'Kitchen', dining: 'Dining room', bedroom: 'Bedroom', bathroom: 'Bathroom', hall: 'Hall', office: 'Office', studio: 'Studio', balcony: 'Balcony', storage: 'Storage', other: 'Room' }

const kindPatterns: [RoomKind, RegExp][] = [
  ['bathroom', /bath|toilet|shower|\bw\.?\/?c\.?\b|en-?suite|μπανιο|λουτρο|τουαλετα/],
  ['storage', /storage|closet|wardrobe|pantry|laundry|utility|garage|αποθηκη|πλυσταριο|ντουλαπ|γκαραζ/],
  ['balcony', /balcon|terrace|patio|veranda|loggia|deck|μπαλκον|βεραντα/],
  ['kitchen', /kitchen|κουζιν/],
  ['bedroom', /bed|nursery|kids|υπνοδωματι|κρεβατοκαμαρ|παιδικο|^υ\/?δ/],
  ['dining', /dining|τραπεζαρια/],
  ['living', /living|lounge|sitting|family|salon|σαλονι|καθιστικ/],
  ['hall', /hall|entr|corridor|foyer|lobby|passage|landing|χωλ|διαδρομ|εισοδ/],
  ['office', /office|study|desk|γραφει/],
  ['studio', /studio|γκαρσονιερα/],
]
/** Room type from an English or Greek room name. */
export function roomKindOf(name: string): RoomKind {
  const plain = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return kindPatterns.find(([, pattern]) => pattern.test(plain))?.[0] ?? 'other'
}

/**
 * Lines up room outlines that were read separately. Edges within a few degrees of an axis are squared, and
 * coordinates closer than `tolerance` (a wall's thickness) become one shared wall line, so neighbours touch.
 */
export function alignRooms(rooms: HomeRoom[], tolerance = 0.32): HomeRoom[] {
  const coordinate = (axis: 'x' | 'z') => {
    const offsets: number[] = [], parent: number[] = [], value: number[] = [], weight: number[] = []
    rooms.forEach((room) => { offsets.push(parent.length); room.polygon.forEach((p) => { parent.push(parent.length); value.push(p[axis]); weight.push(0.01) }) })
    const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]))
    const other = axis === 'x' ? 'z' : 'x'
    rooms.forEach((room, r) => room.polygon.forEach((p, i) => {
      const j = (i + 1) % room.polygon.length, q = room.polygon[j], along = Math.abs(p[other] - q[other]), off = Math.abs(p[axis] - q[axis])
      if (along > off && off <= Math.max(0.12, along * 0.14)) { const a = offsets[r] + i, b = offsets[r] + j; weight[a] += along; weight[b] += along; parent[find(a)] = find(b) }
    }))
    const groups = new Map<number, { sum: number; weight: number }>()
    parent.forEach((_, i) => { const root = find(i), g = groups.get(root) ?? { sum: 0, weight: 0 }; g.sum += value[i] * weight[i]; g.weight += weight[i]; groups.set(root, g) })
    let clusters = [...groups].map(([root, g]) => ({ roots: [root], min: g.sum / g.weight, max: g.sum / g.weight, sum: g.sum, weight: g.weight })).sort((a, b) => a.min - b.min)
    for (;;) {
      let best = -1, gap = Infinity
      for (let i = 0; i + 1 < clusters.length; i++) {
        const a = clusters[i], b = clusters[i + 1], between = b.sum / b.weight - a.sum / a.weight
        if ((b.max - a.min <= tolerance || between < tolerance * 0.45) && between < gap) { gap = between; best = i }
      }
      if (best < 0) break
      const a = clusters[best], b = clusters[best + 1]
      clusters = [...clusters.slice(0, best), { roots: [...a.roots, ...b.roots], min: a.min, max: b.max, sum: a.sum + b.sum, weight: a.weight + b.weight }, ...clusters.slice(best + 2)]
    }
    const final = new Map(clusters.flatMap((c) => c.roots.map((root) => [root, Math.round(c.sum / c.weight * 100) / 100] as const)))
    return (r: number, i: number) => final.get(find(offsets[r] + i))!
  }
  const x = coordinate('x'), z = coordinate('z')
  return rooms.map((room, r) => {
    let polygon = room.polygon.map((_, i) => ({ x: x(r, i), z: z(r, i) }))
    polygon = polygon.filter((p, i) => dist(p, polygon[(i + 1) % polygon.length]) > 0.05)
    polygon = polygon.filter((p, i) => { const a = polygon[(i - 1 + polygon.length) % polygon.length], b = polygon[(i + 1) % polygon.length]; return Math.abs((p.x - a.x) * (b.z - a.z) - (p.z - a.z) * (b.x - a.x)) > 0.005 })
    return { ...room, polygon }
  }).filter((room) => room.polygon.length >= 3 && Math.abs(polygonArea(room.polygon)) > 0.5)
}

/** A point well inside an outline, for its label (the centroid of an L-shaped room can fall outside it). */
export function interiorPoint(polygon: Point[], holes: Point[][] = []): Point {
  const xs = polygon.map((p) => p.x), zs = polygon.map((p) => p.z), minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
  const edges = [polygon, ...holes].flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as const))
  const clearance = (p: Point) => Math.min(...edges.map(([a, b]) => { const dx = b.x - a.x, dz = b.z - a.z, t = clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1); return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t) }))
  let best = polygon[0], score = -1
  for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
    const p = { x: minX + (maxX - minX) * i / 16, z: minZ + (maxZ - minZ) * j / 16 }
    if (!pointInPolygon(p, polygon) || holes.some((hole) => pointInPolygon(p, hole))) continue
    const value = Math.min(clearance(p), 1.2) - dist(p, { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }) * 0.05
    if (value > score) { score = value; best = p }
  }
  return best
}

export type WallSpan = { from: number; to: number }
const alongWall = (wall: RoomFeature, p: Point) => (p.x - wall.x) * Math.cos(wall.rotation) - (p.z - wall.z) * Math.sin(wall.rotation)
const onWall = (wall: RoomFeature, along: number): Point => ({ x: wall.x + along * Math.cos(wall.rotation), z: wall.z - along * Math.sin(wall.rotation) })
const acrossWall = (wall: RoomFeature, p: Point) => (p.x - wall.x) * Math.sin(wall.rotation) + (p.z - wall.z) * Math.cos(wall.rotation)

/** The stretches of a wall between the walls that meet it, as offsets from its centre. Each stretch separates one pair of rooms. */
export function wallSpans(project: ProjectState, wall: RoomFeature): WallSpan[] {
  const half = wall.width / 2, cuts = [-half, half]
  for (const other of project.features) {
    if (other.type !== 'wall' || other.id === wall.id) continue
    const [a, b] = wallEndpoints(other), da = acrossWall(wall, a), db = acrossWall(wall, b)
    if (Math.abs(da) < 0.03) cuts.push(alongWall(wall, a))
    if (Math.abs(db) < 0.03) cuts.push(alongWall(wall, b))
    if (da * db < 0 && Math.abs(da) >= 0.03 && Math.abs(db) >= 0.03) { const t = da / (da - db); cuts.push(alongWall(wall, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })) }
  }
  const sorted = cuts.filter((c) => Math.abs(c) <= half + 0.001).sort((a, b) => a - b).filter((c, i, all) => i === 0 || c - all[i - 1] > 0.05)
  return sorted.slice(1).map((to, i) => ({ from: sorted[i], to }))
}
export const spanAt = (project: ProjectState, wall: RoomFeature, point: Point) => {
  const spans = wallSpans(project, wall), along = alongWall(wall, point)
  return spans.find((s) => along >= s.from && along <= s.to) ?? spans.sort((a, b) => Math.abs((a.from + a.to) / 2 - along) - Math.abs((b.from + b.to) / 2 - along))[0] ?? { from: -wall.width / 2, to: wall.width / 2 }
}

const floorTotal = (project: ProjectState) => getFloorRegions(project.features).reduce((sum, region) => sum + region.area, 0)
/** Adds a door or window inside the wall stretch it belongs to; it is moved or narrowed to fit, and dropped if it would sit on another opening. */
function addOpening(project: ProjectState, opening: HomeOpening, id: string): ProjectState {
  const centre = { x: (opening.a.x + opening.b.x) / 2, z: (opening.a.z + opening.b.z) / 2 }, width = dist(opening.a, opening.b)
  const direction = { x: (opening.b.x - opening.a.x) / (width || 1), z: (opening.b.z - opening.a.z) / (width || 1) }
  const wall = project.features.filter((f) => f.type === 'wall' && f.width >= 0.5).map((f) => ({ f, off: Math.abs(acrossWall(f, centre)), over: Math.max(0, Math.abs(alongWall(f, centre)) - f.width / 2), parallel: Math.abs(direction.x * Math.cos(f.rotation) - direction.z * Math.sin(f.rotation)) }))
    .filter((c) => c.off < 0.6 && c.over < 0.4 && (width < 0.2 || c.parallel > 0.85)).sort((a, b) => a.off + a.over - b.off - b.over)[0]?.f
  if (!wall) return project
  if (opening.type === 'none') {
    const from = clamp(alongWall(wall, opening.a), -wall.width / 2, wall.width / 2), to = clamp(alongWall(wall, opening.b), -wall.width / 2, wall.width / 2)
    if (Math.abs(to - from) < 0.3) return project
    let piece = 0
    const opened = eraseWallSegment(project, onWall(wall, Math.min(from, to)), onWall(wall, Math.max(from, to)), () => `${id}-piece-${piece++}`)
    // Opening an outer wall would let the room leak out and disappear.
    return floorTotal(opened) < floorTotal(project) - 0.05 ? project : opened
  }
  const span = spanAt(project, wall, centre), room = span.to - span.from - 0.24
  if (room < 0.45) return project
  const isDoor = opening.type === 'door' || opening.type === 'opening'
  const fitted = Math.min(clamp(width, isDoor ? 0.65 : 0.4, opening.type === 'door' ? 2.4 : 6), room), offset = clamp(alongWall(wall, centre), span.from + 0.12 + fitted / 2, span.to - 0.12 - fitted / 2)
  if (project.features.some((f) => f.wallId === wall.id && Math.abs((f.wallOffset ?? 0) - offset) < (f.width + fitted) / 2 + 0.04)) return project
  const style = opening.type === 'opening' ? 'opening' : opening.type === 'balcony' ? 'balcony' : opening.type === 'door' && fitted >= 1.25 ? 'double' : undefined
  const sillHeight = isDoor || opening.type === 'balcony' ? 0 : opening.sillHeight ?? 0.9
  const feature = attachOpening({ id, type: isDoor ? 'door' : 'window', wallId: wall.id, wallOffset: offset, x: 0, z: 0, rotation: 0, width: fitted, height: opening.height ?? (isDoor ? 2.1 : opening.type === 'balcony' ? 2.2 : 1.4), sillHeight, ...(style ? { style } : {}) }, project)
  return project.features.length >= 200 ? project : { ...project, features: [...project.features, feature] }
}

/** Slivers left between rooms that were read separately (shafts, thick walls) become part of a neighbouring room. */
function absorbSlivers(project: ProjectState): ProjectState {
  const labels = project.roomLabels ?? []
  for (let round = 0; round < 24; round++) {
    const regions = getFloorRegions(project.features), named = regions.map((region) => labels.some((label) => inRegion(label, region))), total = floorTotal(project)
    let next: ProjectState | null = null
    for (const [index, sliver] of regions.entries()) {
      if (named[index] || sliver.area > 3) continue
      const sides = project.features.filter((f) => f.type === 'wall').flatMap((wall) => wallSpans(project, wall).flatMap((span) => {
        const middle = (span.from + span.to) / 2, at = onWall(wall, middle), n = { x: Math.sin(wall.rotation) * 0.06, z: Math.cos(wall.rotation) * 0.06 }, near = [{ x: at.x + n.x, z: at.z + n.z }, { x: at.x - n.x, z: at.z - n.z }].map((p) => regions.findIndex((region) => inRegion(p, region)))
        return near.includes(index) && near.some((i) => i >= 0 && i !== index) && !project.features.some((f) => f.wallId === wall.id && (f.wallOffset ?? 0) > span.from && (f.wallOffset ?? 0) < span.to) ? [{ wall, span }] : []
      })).sort((a, b) => b.span.to - b.span.from - a.span.to + a.span.from)
      for (const { wall, span } of sides) {
        let piece = 0
        const joined = eraseWallSegment(project, onWall(wall, span.from), onWall(wall, span.to), () => `${wall.id}-s${round}-${piece++}`)
        if (Math.abs(floorTotal(joined) - total) < 0.05 && getFloorRegions(joined.features).length === regions.length - 1) { next = joined; break }
      }
      if (next) break
    }
    if (!next) break
    project = next
  }
  return project
}

const wetFloor: Partial<Record<RoomKind, string>> = { bathroom: 'Light stone', kitchen: 'Light stone', balcony: 'Warm concrete' }
/** Turns a home plan into an editable project centred on the build grid. */
export function buildHome(plan: HomePlan, name: string, tolerance?: number): ProjectState {
  const rooms = alignRooms(plan.rooms, tolerance)
  if (!rooms.length) throw new Error('No rooms were found.')
  const xs = rooms.flatMap((r) => r.polygon.map((p) => p.x)), zs = rooms.flatMap((r) => r.polygon.map((p) => p.z))
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs), cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2
  if (maxX - minX > 38 || maxZ - minZ > 38) throw new Error('This home is larger than the 40 m building area. Check the total size.')
  const move = (p: Point): Point => ({ x: Math.round((p.x - cx) * 1000) / 1000, z: Math.round((p.z - cz) * 1000) / 1000 })
  let project: ProjectState = { ...emptyProject(name.slice(0, 80)), roomType: 'Home', ceilingHeight: clamp(plan.ceilingHeight ?? 2.8, 2.2, 5), width: Math.max(12, Math.ceil(maxX - minX + 2)), length: Math.max(12, Math.ceil(maxZ - minZ + 2)) }
  let wall = 0
  for (const room of rooms) room.polygon.forEach((p, i) => { project = addWallSegment(project, move(p), move(room.polygon[(i + 1) % room.polygon.length]), `home-wall-${wall++}`) })
  // Doors first: a window misread on top of a door must not take its place. Open stretches last, because they split walls.
  const order = { door: 0, opening: 1, balcony: 2, window: 3, none: 4 }
  ;[...plan.openings].sort((a, b) => order[a.type] - order[b.type]).forEach((opening, i) => { project = addOpening(project, { ...opening, a: move(opening.a), b: move(opening.b) }, `home-opening-${i}`) })
  project.roomLabels = rooms.slice(0, 40).map((room, i) => ({ id: `home-room-${i}`, name: room.name, kind: room.kind, ...interiorPoint(room.polygon.map(move)), confidence: clamp(room.confidence ?? 1, 0, 1), ...(room.floor || wetFloor[room.kind] ? { floor: room.floor || wetFloor[room.kind] } : {}) }))
  project = absorbSlivers(project)
  if (!isProject(project) || !getFloorRegions(project.features).length) throw new Error('The rooms could not be closed. Try a clearer image or draw the walls.')
  return project
}

/** Builds a project from wall lines instead of room outlines (on-device plan reading). */
export function buildFromWalls(walls: { a: Point; b: Point; thickness: number }[], openings: HomeOpening[], name: string): ProjectState {
  const xs = walls.flatMap((w) => [w.a.x, w.b.x]), zs = walls.flatMap((w) => [w.a.z, w.b.z]), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2
  const w = Math.max(...xs) - Math.min(...xs), l = Math.max(...zs) - Math.min(...zs), move = (p: Point): Point => ({ x: Math.round((p.x - cx) * 1000) / 1000, z: Math.round((p.z - cz) * 1000) / 1000 })
  if (w > 38 || l > 38) throw new Error('This home is larger than the 40 m building area. Check the total size.')
  let project: ProjectState = { ...emptyProject(name.slice(0, 80)), roomType: 'Home', width: Math.max(12, Math.ceil(w + 2)), length: Math.max(12, Math.ceil(l + 2)) }
  walls.forEach((wall, i) => { project = addWallSegment(project, move(wall.a), move(wall.b), `home-wall-${i}`) })
  const order = { door: 0, opening: 1, balcony: 2, window: 3, none: 4 }
  ;[...openings].sort((a, b) => order[a.type] - order[b.type]).forEach((opening, i) => { project = addOpening(project, { ...opening, a: move(opening.a), b: move(opening.b) }, `home-opening-${i}`) })
  return project
}

export type HomeRoomInfo = { id: string; region: FloorRegion; labels: ProjectRoomLabel[]; name: string; kind: RoomKind; area: number; at: Point }
export const inRegion = (p: Point, region: FloorRegion) => pointInPolygon(p, region.points) && !region.holes.some((hole) => pointInPolygon(p, hole))
/** An open-plan room is named after its main parts; a closet or hall that opens into it is left out. */
function joinedName(labels: ProjectRoomLabel[]) {
  const main = labels.filter((label) => !['hall', 'storage', 'other'].includes(label.kind ?? roomKindOf(label.name)))
  return [...new Set((main.length ? main : labels).map((label) => label.name))].slice(0, 3).join(' + ')
}
/** The closed rooms of a project with the name and type from the label inside each one. */
export function roomsOf(project: ProjectState, regions = getFloorRegions(project.features)): HomeRoomInfo[] {
  let unnamed = 0
  return regions.map((region) => {
    const labels = (project.roomLabels ?? []).filter((label) => inRegion(label, region))
    const main = labels.find((label) => (label.kind ?? roomKindOf(label.name)) === 'living') ?? labels[0]
    return { id: region.id, region, labels, name: labels.length ? joinedName(labels) : `Room ${++unnamed}`, kind: main ? main.kind ?? roomKindOf(main.name) : 'other', area: region.area, at: main ?? interiorPoint(region.points, region.holes) }
  })
}
/** Sets the name, type or floor of one room, creating its label if it has none. */
export function patchRoom(project: ProjectState, room: HomeRoomInfo, patch: Partial<Pick<ProjectRoomLabel, 'name' | 'kind' | 'floor'>>): ProjectState {
  const labels = project.roomLabels ?? [], ids = new Set(room.labels.map((label) => label.id))
  if (!room.labels.length) return labels.length >= 40 ? project : { ...project, roomLabels: [...labels, { id: `room-${Date.now()}`, name: room.name, x: room.at.x, z: room.at.z, confidence: 1, ...patch }] }
  // A floor belongs to the whole space; a name or type belongs to its first label.
  return { ...project, roomLabels: labels.map((label) => !ids.has(label.id) ? label : 'floor' in patch ? { ...label, floor: patch.floor } : label.id === room.labels[0].id ? { ...label, ...patch, confidence: 1 } : label) }
}
/** Names unnamed rooms by size: the biggest is the living room, small ones are bathrooms or halls, the rest bedrooms. Returns how many were guessed. */
export function guessRooms(project: ProjectState): { project: ProjectState; guessed: number } {
  const rooms = roomsOf(project).filter((room) => !room.labels.length).sort((a, b) => b.area - a.area), named = roomsOf(project).filter((room) => room.labels.length)
  let living = named.some((room) => room.kind === 'living' || room.kind === 'studio'), kitchen = named.some((room) => room.kind === 'kitchen') || rooms.length < 4, bath = named.some((room) => room.kind === 'bathroom'), bedroom = named.filter((room) => room.kind === 'bedroom').length
  const total = rooms.filter((room) => room.area >= 7).length
  // Long narrow spaces are halls. The room joined to the living room by an open passage is most likely the kitchen.
  const narrow = (room: HomeRoomInfo) => { const xs = room.region.points.map((p) => p.x), zs = room.region.points.map((p) => p.z), long = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)); return room.area / long < 1.7 && long > 2.6 * room.area / long }
  const beside = (f: RoomFeature, room: HomeRoomInfo) => [1, -1].some((side) => inRegion({ x: f.x + Math.sin(f.rotation) * 0.3 * side, z: f.z + Math.cos(f.rotation) * 0.3 * side }, room.region))
  const open = rooms.slice(1).find((room) => room.area >= 5 && !narrow(room) && project.features.some((f) => f.type === 'door' && f.style === 'opening' && beside(f, room) && beside(f, rooms[0])))
  const labels = rooms.slice(0, 40 - (project.roomLabels?.length ?? 0)).map((room, i): ProjectRoomLabel => {
    let kind: RoomKind = 'hall'
    if (!living) { kind = 'living'; living = true }
    else if (!kitchen && room === open) { kind = 'kitchen'; kitchen = true }
    else if (narrow(room)) kind = 'hall'
    else if (room.area >= 7) { if (!kitchen && !open && i === total - 1 && total > 2) { kind = 'kitchen'; kitchen = true } else { kind = 'bedroom'; bedroom++ } }
    else if (!bath && room.area >= 2) { kind = 'bathroom'; bath = true }
    else if (room.area < 2) kind = 'storage'
    return { id: `guess-${i}`, name: kind === 'bedroom' ? `Bedroom ${bedroom}` : kindNames[kind], kind, x: room.at.x, z: room.at.z, confidence: 0.4, ...(wetFloor[kind] ? { floor: wetFloor[kind] } : {}) }
  })
  return { project: labels.length ? { ...project, roomLabels: [...(project.roomLabels ?? []), ...labels] } : project, guessed: labels.length }
}

export const homeArea = (project: ProjectState) => getFloorRegions(project.features).reduce((sum, region) => sum + region.area, 0)
/** Resizes walls, openings and labels so the closed rooms add up to `area`. Furniture keeps its real size and moves with its room. */
export function resizeHome(project: ProjectState, area: number): ProjectState | null {
  const current = homeArea(project)
  if (!current || !Number.isFinite(area) || area < 4 || area > 1200) return null
  const k = Math.sqrt(area / current), scale = <T extends Point>(p: T): T => ({ ...p, x: p.x * k, z: p.z * k })
  const features = project.features.map((f) => f.type === 'wall' ? { ...f, ...scale(f), width: f.width * k } : { ...f, ...scale(f), width: clamp(f.width * k, 0.3, 6), ...(f.wallOffset === undefined ? {} : { wallOffset: f.wallOffset * k }) })
  const points = features.filter((f) => f.type === 'wall').flatMap(wallEndpoints)
  const next = { ...project, width: Math.max(12, Math.ceil(2 * Math.max(...points.map((p) => Math.abs(p.x))) + 2)), length: Math.max(12, Math.ceil(2 * Math.max(...points.map((p) => Math.abs(p.z))) + 2)), features, objects: project.objects.map((o) => ({ ...scale(o), ...(o.wallOffset === undefined ? {} : { wallOffset: o.wallOffset * k }) })), roomLabels: project.roomLabels?.map(scale) }
  return next.width > 40 || next.length > 40 || !isProject(next) ? null : refreshOpenings(next)
}

export type SpanChoice = 'wall' | 'door' | 'opening' | 'none'
const openingsIn = (project: ProjectState, wall: RoomFeature, span: WallSpan) => project.features.filter((f) => f.wallId === wall.id && (f.wallOffset ?? 0) > span.from && (f.wallOffset ?? 0) < span.to)
export function spanState(project: ProjectState, wall: RoomFeature, span: WallSpan): SpanChoice {
  const door = openingsIn(project, wall, span).find((f) => f.type === 'door')
  return !door ? 'wall' : door.style === 'opening' ? 'opening' : 'door'
}
/** Makes one stretch of wall solid, gives it a door or a wide opening, or removes it. */
export function setSpan(project: ProjectState, wallId: string, span: WallSpan, choice: SpanChoice, id: string): ProjectState {
  const wall = project.features.find((f) => f.id === wallId && f.type === 'wall')
  if (!wall) return project
  const doors = new Set(openingsIn(project, wall, span).filter((f) => f.type === 'door').map((f) => f.id))
  const base = { ...project, features: project.features.filter((f) => !doors.has(f.id)) }
  if (choice === 'wall') return base
  let piece = 0
  if (choice === 'none') return eraseWallSegment(base, onWall(wall, span.from), onWall(wall, span.to), () => `${id}-${piece++}`)
  const length = span.to - span.from, width = choice === 'door' ? 0.8 : Math.min(2.4, length - 0.4), mid = (span.from + span.to) / 2
  return addOpening(base, { type: choice, a: onWall(wall, mid - width / 2), b: onWall(wall, mid + width / 2) }, id)
}
/** The names of the rooms on the two sides of a wall stretch. */
export function spanRooms(rooms: HomeRoomInfo[], wall: RoomFeature, span: WallSpan): string[] {
  const mid = onWall(wall, (span.from + span.to) / 2), nx = Math.sin(wall.rotation) * 0.2, nz = Math.cos(wall.rotation) * 0.2
  return [1, -1].flatMap((side) => rooms.find((room) => inRegion({ x: mid.x + nx * side, z: mid.z + nz * side }, room.region))?.name ?? [])
}

/** Slides a whole wall sideways by `delta` metres. Walls that meet it stretch or shrink, and furniture in the way moves along. */
export function moveWall(project: ProjectState, wallId: string, delta: number): ProjectState {
  const wall = project.features.find((f) => f.id === wallId && f.type === 'wall')
  if (!wall || !delta) return project
  const shift = { x: Math.sin(wall.rotation) * delta, z: Math.cos(wall.rotation) * delta }, moved = (p: Point) => ({ x: p.x + shift.x, z: p.z + shift.z })
  const features = project.features.map((f) => {
    if (f.type !== 'wall') return f
    if (f.id === wallId) return { ...f, ...moved(f) }
    const [a, b] = wallEndpoints(f), touching = (p: Point) => Math.abs(acrossWall(wall, p)) < 0.01 && Math.abs(alongWall(wall, p)) <= wall.width / 2 + 0.01
    const na = touching(a) ? moved(a) : a, nb = touching(b) ? moved(b) : b
    return na === a && nb === b ? f : { ...f, ...wallFromPoints(f.id, na, nb, f.height), thickness: f.thickness }
  })
  const before = getFloorRegions(project.features), after = getFloorRegions(features)
  const inside = (p: Point) => Math.abs(p.x) <= project.width / 2 && Math.abs(p.z) <= project.length / 2
  if (after.length !== before.length || after.some((region) => region.area < 0.8) || features.some((f) => f.type === 'wall' && (f.width < 0.25 || !wallEndpoints(f).every(inside)))) return project
  const next = refreshOpenings({ ...project, features })
  return { ...next, objects: next.objects.map((object) => {
    if (isWallMounted(object) || fitsFloor(object, next, after) || !fitsFloor(object, project, before)) return object
    const pushed = { ...object, ...moved(object) }
    return fitsFloor(pushed, next, after) ? pushed : object
  }) }
}

export type HomeSpec = { bedrooms: number; area: number }
export const homeTypes = ['studio', 'one bedroom apartment', 'two bedroom apartment', 'three bedroom apartment', 'four bedroom apartment']
/** Sensible size limits per home type, so a generated home never has unusable rooms. */
export const homeSizes = [{ min: 24, start: 32, max: 60 }, { min: 40, start: 52, max: 95 }, { min: 62, start: 82, max: 140 }, { min: 85, start: 110, max: 180 }, { min: 115, start: 145, max: 240 }]

const rect = (x0: number, z0: number, x1: number, z1: number): Point[] => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]
/** A plausible apartment for a type and size. It is a starting point to edit, not a survey of a real home. */
export function generateHome({ bedrooms, area }: HomeSpec): HomePlan {
  const n = clamp(Math.round(bedrooms), 0, 4), size = clamp(area, homeSizes[n].min, homeSizes[n].max), rooms: HomeRoom[] = [], openings: HomeOpening[] = []
  const room = (name: string, kind: RoomKind, polygon: Point[]) => rooms.push({ name, kind, polygon })
  const horizontal = (type: HomeOpening['type'], z: number, centre: number, width: number, extra = {}) => openings.push({ type, a: { x: centre - width / 2, z }, b: { x: centre + width / 2, z }, ...extra })
  const vertical = (type: HomeOpening['type'], x: number, centre: number, width: number, extra = {}) => openings.push({ type, a: { x, z: centre - width / 2 }, b: { x, z: centre + width / 2 }, ...extra })
  const small = { height: 0.6, sillHeight: 1.4 }
  if (n <= 1) {
    const W = Math.sqrt(size * 1.25), D = size / W, side = n ? Math.max(2.9, W * 0.44) : Math.max(2, W * 0.32), main = W - side, wet = n ? clamp(D * 0.4, 2.3, 3) : D * 0.5, split = D - wet
    const bath = n ? Math.max(1.7, side * 0.55) : side
    if (n) {
      const cook = clamp(D * 0.36, 2.3, 3.2)
      room('Kitchen', 'kitchen', rect(0, 0, main, cook)); room('Living room', 'living', rect(0, cook, main, D))
      horizontal('opening', cook, main / 2, Math.min(2.4, main - 0.8)); horizontal('window', 0, main / 2, 1.4); vertical('window', 0, (cook + D) / 2, 1.8); horizontal('balcony', D, main / 2, 1.8)
      room('Bedroom', 'bedroom', rect(main, 0, W, split)); room('Hall', 'hall', rect(main, split, W - bath, D)); room('Bathroom', 'bathroom', rect(W - bath, split, W, D))
      horizontal('window', 0, main + side / 2, 1.5); horizontal('door', split, main + (side - bath) / 2, 0.8); vertical('opening', main, split + wet * 0.45, 0.9); vertical('door', W - bath, split + wet * 0.55, 0.7); horizontal('door', D, main + (side - bath) / 2, 0.9); vertical('window', W, split + wet / 2, 0.6, small)
    } else {
      room('Studio', 'studio', rect(0, 0, main, D)); room('Bathroom', 'bathroom', rect(main, 0, W, split)); room('Hall', 'hall', rect(main, split, W, D))
      horizontal('window', 0, main / 2, 1.8); vertical('window', 0, D / 2, 1.8); vertical('opening', main, split + wet / 2, 1); horizontal('door', split, main + side / 2, 0.7); vertical('door', W, split + wet / 2, 0.9); vertical('window', W, split / 2, 0.6, small)
    }
    return { rooms, openings }
  }
  const W = Math.sqrt(size * (n === 2 ? 1.36 : 1.5)), D = size / W, hall = 1.25, day = (D - hall) * 0.52, night = day + hall
  const cook = clamp(W * 0.34, 2.8, 4.4)
  // Night side, left to right: bathroom(s) and bedrooms sharing the hall.
  const baths = size >= 105 ? 2 : 1, bathWidth = clamp(W * 0.17, 1.9, 2.4), bed = (W - baths * bathWidth) / (n + 0.15)
  const cells: { name: string; kind: RoomKind; width: number }[] = [{ name: 'Bathroom', kind: 'bathroom', width: bathWidth }]
  for (let i = 1; i <= n; i++) { cells.push({ name: `Bedroom ${i}`, kind: 'bedroom', width: i === 1 ? bed * 1.15 : bed }); if (i === 1 && baths > 1) cells.push({ name: 'Bathroom 2', kind: 'bathroom', width: bathWidth }) }
  const last = W - cells[cells.length - 1].width, hallEnd = Math.min(W - 1.2, last + 1.25)
  room('Kitchen', 'kitchen', rect(0, 0, cook, day))
  room('Living room', 'living', [{ x: cook, z: 0 }, { x: W, z: 0 }, { x: W, z: night }, { x: hallEnd, z: night }, { x: hallEnd, z: day }, { x: cook, z: day }])
  room('Hall', 'hall', rect(0, day, hallEnd, night))
  vertical('opening', cook, day * 0.55, Math.min(1.8, day - 0.7)); horizontal('opening', day, (cook + hallEnd) / 2, 1.4); vertical('door', 0, day + hall / 2, 0.9)
  horizontal('window', 0, cook / 2, 1.4); horizontal('window', 0, cook + (W - cook) * 0.28, 1.6); horizontal('balcony', 0, cook + (W - cook) * 0.72, 1.8); vertical('window', W, night * 0.5, 1.8)
  let x = 0
  cells.forEach((cell, i) => {
    room(cell.name, cell.kind, rect(x, night, x + cell.width, D))
    const wet = cell.kind === 'bathroom'
    horizontal('door', night, i === cells.length - 1 ? x + 0.62 : x + (wet ? cell.width / 2 : 0.7), wet ? 0.7 : 0.8)
    horizontal('window', D, x + cell.width / 2, wet ? 0.6 : 1.5, wet ? small : {})
    x += cell.width
  })
  return { rooms, openings }
}
