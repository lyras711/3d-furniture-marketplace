import type { Product, ProductVariant } from './catalog'
import { blockedDoors, fitsFloor, getFloorRegions, hangOnWall, isWallMounted, mountOf, overlaps, placeObject, polygonArea, roomItemShape, wallEndpoints, wallItemClashes, wallThickness, type CustomRoomItem, type Point, type ProjectState, type RoomKind, type RoomObject } from './editor'
import { inRegion, roomsOf, type HomeRoomInfo } from './homePlan'

export type HomeStyle = { id: string; name: string; floor: string; wall: string; tones: string[]; words: RegExp }
/** A style sets the finishes and which catalogue pieces and colours are preferred. It never changes a product. */
export const homeStyles: HomeStyle[] = [
  { id: 'warm-minimal', name: 'warm minimal', floor: 'Natural oak', wall: 'Warm white', tones: ['#c9b9a4', '#d4b58d', '#ded6c6'], words: /warm|minimal/ },
  { id: 'japandi', name: 'Japandi', floor: 'Pale oak', wall: 'Sand', tones: ['#d8cab7', '#bca58a', '#e4ddd0'], words: /japandi|japanese|zen|wabi/ },
  { id: 'scandinavian', name: 'Scandinavian', floor: 'Pale oak', wall: 'Warm white', tones: ['#e7e4dc', '#c3c9cb', '#d9c8ad'], words: /scandi|nordic|bright|light and airy|hygge/ },
  { id: 'dark-moody', name: 'dark and moody', floor: 'Walnut', wall: 'Charcoal', tones: ['#4c4a48', '#5d5148', '#2f4a3e'], words: /dark|moody|dramatic/ },
  { id: 'mid-century', name: 'mid-century', floor: 'Walnut', wall: 'Olive', tones: ['#a8623a', '#8a5a36', '#5e6b45'], words: /mid.?century|retro|vintage/ },
  { id: 'industrial', name: 'industrial', floor: 'Warm concrete', wall: 'Warm white', tones: ['#6e6f70', '#494b4d', '#8a7a68'], words: /industrial|loft|urban/ },
  { id: 'mediterranean', name: 'Mediterranean', floor: 'Terracotta', wall: 'Warm white', tones: ['#d9c3a0', '#b9835a', '#e9e2d2'], words: /mediterran|greek|terracotta|coastal/ },
]
export const styleById = (id?: string) => homeStyles.find((style) => style.id === id) ?? homeStyles[0]

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const toneDistance = (tone: string | undefined, style: HomeStyle) => tone && /^#[\da-f]{6}$/i.test(tone) ? Math.min(...style.tones.map((other) => { const a = rgb(tone), b = rgb(other); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) })) / 441 : 0.4
export function bestVariant(product: Product, style: HomeStyle): ProductVariant | undefined {
  return [...(product.variants ?? [])].sort((a, b) => toneDistance(a.tone, style) - toneDistance(b.tone, style))[0]
}

/** Something the user already owns, recognised in a photo. Sizes are estimates in centimetres. */
export type OwnedItem = { room: number; category: string; name: string; width: number; depth: number; height: number; color: string }
export type FurnishOptions = {
  style?: HomeStyle; /** Region ids to furnish; all rooms when missing. */ rooms?: string[]
  /** Changes which of the suitable products is picked, for "show me another look". */ look?: number
  owned?: OwnedItem[]; /** Place only the owned items, nothing from the catalogue. */ ownedOnly?: boolean; makeId: (prefix: string) => string
}

type Slot = { x: number; z: number; rotation: number }
const front = (rotation: number): Point => ({ x: Math.sin(rotation), z: Math.cos(rotation) })
const side = (rotation: number): Point => ({ x: Math.cos(rotation), z: -Math.sin(rotation) })
const step = (p: Point, d: Point, by: number): Point => ({ x: p.x + d.x * by, z: p.z + d.z * by })
const away = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)

/** Furnishes rooms from the catalogue with simple interior rules: backs to walls, doors clear, nothing scaled, nothing overlapping. */
export function furnishHome(project: ProjectState, products: Product[], options: FurnishOptions): { project: ProjectState; added: number } {
  const style = options.style ?? homeStyles[0], look = options.look ?? 0, regions = getFloorRegions(project.features)
  const rooms = roomsOf(project, regions).filter((room) => !options.rooms || options.rooms.includes(room.id))
  let current = project, added = 0
  const homeHas = (kind: RoomKind) => roomsOf(project, regions).some((room) => room.labels.some((label) => label.kind === kind))
  for (const room of rooms) {
    const kinds: RoomKind[] = room.labels.length > 1 ? [...new Set(room.labels.map((label) => label.kind ?? 'other'))] : [room.kind]
    const owned = (options.owned ?? []).filter((item) => room.labels.some((label) => label.id === `home-room-${item.room}`))
    const designer = new RoomDesigner(current, room, products, style, look, owned, Boolean(options.ownedOnly), options.makeId)
    kinds.forEach((kind) => designer.furnish(kind, homeHas('dining')))
    designer.placeLeftovers()
    added += designer.project.objects.length - current.objects.length
    current = designer.project
  }
  return { project: current, added }
}

class RoomDesigner {
  private local: ProjectState
  private centre: Point
  private focus: Point
  constructor(public project: ProjectState, private room: HomeRoomInfo, private products: Product[], private style: HomeStyle, private look: number, private owned: OwnedItem[], private ownedOnly: boolean, private makeId: (prefix: string) => string) {
    const xs = room.region.points.map((p) => p.x), zs = room.region.points.map((p) => p.z)
    const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    this.centre = this.focus = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }
    // Only walls that touch this room matter for its placement checks.
    const near = new Set(project.features.filter((f) => f.type === 'wall').filter((f) => { const [a, b] = wallEndpoints(f); return Math.max(a.x, b.x) > minX - 0.3 && Math.min(a.x, b.x) < maxX + 0.3 && Math.max(a.z, b.z) > minZ - 0.3 && Math.min(a.z, b.z) < maxZ + 0.3 }).map((f) => f.id))
    this.local = { ...project, features: project.features.filter((f) => near.has(f.id) || (f.wallId && near.has(f.wallId))) }
  }

  private get objects() { return this.project.objects }
  private inRoom(object: RoomObject) {
    const out = isWallMounted(object) ? step(object, front(object.rotation), 0.15) : object
    return inRegion(out, this.room.region)
  }
  private existing(...categories: string[]) { return this.objects.find((object) => categories.includes(roomItemShape(object)?.category ?? '') && this.inRoom(object)) }
  private commit(object: RoomObject) { this.project = { ...this.project, objects: [...this.project.objects, object] }; return object }
  private ok(object: RoomObject) {
    return fitsFloor(object, this.local, [this.room.region]) && !this.objects.some((other) => overlaps(object, other)) && !blockedDoors(object, this.local, [this.room.region]).length
  }

  /** Items to try for a role, best first: something the user owns, then catalogue pieces by style. */
  private pick(categories: string[], limit = { width: Infinity, depth: Infinity }): RoomObject[] {
    const base = { x: 0, z: 0, rotation: 0, inBasket: false }
    const mine = this.owned.find((item) => categories.includes(item.category))
    if (mine) return [{ ...base, id: this.makeId('object'), custom: ownedToCustom(mine) }]
    if (this.ownedOnly) return []
    const fitting = this.products.filter((product) => categories.includes(product.category) && product.width / 100 <= limit.width && product.depth / 100 <= limit.depth)
      .map((product) => { const variant = bestVariant(product, this.style); return { product, variant, score: toneDistance(variant?.tone ?? product.tone, this.style) + categories.indexOf(product.category) * 0.05 - (product.price !== null ? 0.12 : 0) } })
      .sort((a, b) => a.score - b.score)
    const turn = fitting.length ? this.look % fitting.length : 0
    return [...fitting.slice(turn), ...fitting.slice(0, turn)].map(({ product, variant }) => ({ ...base, id: this.makeId('object'), productId: product.id, ...(variant ? { variantId: variant.id } : {}) }))
  }
  private use(object: RoomObject) {
    if (object.custom) { const index = this.owned.findIndex((item) => item.name === object.custom!.name && item.category === object.custom!.category); if (index >= 0) this.owned = this.owned.filter((_, i) => i !== index) }
    return this.commit(object)
  }

  /** Every position along the room's walls with the item's back to the wall. */
  private wallSlots(object: RoomObject) {
    const shape = roomItemShape(object)!, w = shape.width / 100, d = shape.depth / 100, slots: (Slot & { run: number; offset: number; window: number })[] = []
    const ring = this.room.region.points, turn = polygonArea(ring) > 0 ? 1 : -1
    for (const points of [ring, ...this.room.region.holes]) points.forEach((a, i) => {
      const b = points[(i + 1) % points.length], length = away(a, b), dir = { x: (b.x - a.x) / length, z: (b.z - a.z) / length }, flip = points === ring ? turn : -turn, n = { x: -dir.z * flip, z: dir.x * flip }
      const wall = this.local.features.find((f) => f.type === 'wall' && [a, b].every((p) => Math.abs((p.x - f.x) * Math.sin(f.rotation) + (p.z - f.z) * Math.cos(f.rotation)) < 0.02))
      const half = (wall ? wallThickness(wall) : 0.12) / 2, usable = length - 2 * half
      if (usable < w + 0.04) return
      const windows = this.local.features.filter((f) => f.type === 'window' && f.wallId === wall?.id && (f.sillHeight ?? 0) < shape.height / 100)
      const count = Math.max(1, Math.round((usable - w - 0.04) / 0.12))
      for (let k = 0; k <= count; k++) {
        const t = half + 0.02 + w / 2 + (usable - w - 0.04) * k / count, p = step(step(a, dir, t), n, half + d / 2 + 0.02)
        const covered = windows.reduce((sum, f) => sum + Math.max(0, (f.width + w) / 2 - Math.abs((f.x - a.x) * dir.x + (f.z - a.z) * dir.z - t)), 0)
        slots.push({ ...p, rotation: Math.atan2(n.x, n.z), run: length, offset: Math.abs(t - length / 2), window: covered })
      }
    })
    return slots
  }
  private againstWall(candidates: RoomObject[], score: (slot: Slot & { run: number; offset: number; window: number }) => number) {
    for (const object of candidates) {
      const best = this.wallSlots(object).map((slot) => ({ slot, value: score(slot) - slot.window * 1.2 - away(slot, this.focus) * (this.focus === this.centre ? 0 : 0.5) })).sort((a, b) => b.value - a.value)
        .map(({ slot }) => ({ ...object, x: slot.x, z: slot.z, rotation: slot.rotation })).find((placed) => this.ok(placed))
      if (best) return this.use(best)
    }
    return undefined
  }
  private at(candidates: RoomObject[], slots: Slot[]) {
    for (const object of candidates) for (const slot of slots) {
      const placed = placeObject({ ...object, ...slot }, this.local)
      if (this.ok(placed)) return this.use(placed)
    }
    return undefined
  }
  private corner(candidates: RoomObject[]) { return this.againstWall(candidates, (slot) => slot.offset / slot.run * 4 - (this.nearest(slot) < 0.7 ? 1 : 0)) }
  private nearest(p: Point) { return Math.min(9, ...this.objects.filter((object) => this.inRoom(object) && roomItemShape(object)?.category !== 'Rug').map((object) => away(object, p))) }
  /** Hangs an item on the wall behind a piece of furniture, centred on it. */
  private above(candidates: RoomObject[], anchor: RoomObject | undefined, spread = 0) {
    const shape = anchor && roomItemShape(anchor)
    if (!anchor || !shape) return undefined
    const back = step(anchor, front(anchor.rotation), -shape.depth / 200 + 0.05)
    for (const object of candidates) for (const offset of [spread, 0, -spread]) {
      const hung = hangOnWall(object, this.local, step(back, side(anchor.rotation), offset), 'floor')
      if (hung && away(hung, back) < 0.35 + Math.abs(offset) && (hung.elevation ?? 0) > shape.height / 100 - 0.02 && !wallItemClashes(hung, { ...this.local, objects: this.objects }).length) return this.use(hung)
    }
    return undefined
  }
  /** Free-standing positions, most central first. */
  private open(object: RoomObject, clearance: number, prefer: (p: Point) => number): RoomObject | undefined {
    const shape = roomItemShape(object)!, xs = this.room.region.points.map((p) => p.x), zs = this.room.region.points.map((p) => p.z), slots: Slot[] = []
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.2) for (let z = Math.min(...zs); z <= Math.max(...zs); z += 0.2) for (const rotation of [0, Math.PI / 2]) slots.push({ x, z, rotation })
    slots.sort((a, b) => prefer(b) - prefer(a))
    // A stand-in block with the walking space around it must fit before the real piece is placed.
    const block: CustomRoomItem = { name: 'space', width: shape.width + clearance * 200, depth: shape.depth + clearance * 200, height: 80, color: '#ffffff', kind: 'furniture' }
    const slot = slots.find((s) => this.ok({ id: '', custom: block, ...s }))
    return slot && this.use({ ...object, ...slot })
  }

  private seating() {
    if (this.existing('Sofa', 'Corner sofa', 'Modular sofa')) return this.existing('Sofa', 'Corner sofa', 'Modular sofa')
    const longest = Math.max(...this.wallSlots({ id: '', x: 0, z: 0, rotation: 0, custom: { name: 'x', width: 60, depth: 60, height: 60, color: '#ffffff', kind: 'furniture' } }).map((slot) => slot.run), 0)
    const sofas = this.pick(['Sofa', 'Corner sofa', 'Modular sofa'], { width: Math.min(longest * 0.72, this.room.area / 5.5), depth: Math.max(1, this.room.area / 14) })
    const depth = (slot: Slot) => { let reach = 0; while (reach < 6 && inRegion(step(slot, front(slot.rotation), reach + 0.4), this.room.region)) reach += 0.4; return Math.min(reach, 3.4) }
    return this.againstWall(sofas, (slot) => depth(slot) * 1.2 - slot.offset * 0.7 + Math.min(slot.run, 5) * 0.2)
  }
  private living(withDining: boolean) {
    const sofa = this.seating()
    if (sofa) {
      const shape = roomItemShape(sofa)!, out = front(sofa.rotation), edge = shape.depth / 200
      const tables = this.existing('Coffee table') ? [] : this.pick(['Coffee table'])
      const table = tables[0] && this.at(tables, [0.4, 0.3, 0.55].map((gap) => ({ ...step(sofa, out, edge + gap + roomItemShape(tables[0])!.depth / 200), rotation: sofa.rotation })))
      if (table && !this.existing('Rug')) this.at(this.pick(['Rug']), [0, 0.2, -0.2, 0.4].map((d) => ({ ...step(table, out, d), rotation: sofa.rotation })))
      if (!this.existing('TV unit')) {
        const eye = step(sofa, out, 2.6)
        const tv = this.againstWall(this.pick(['TV unit']), (slot) => { const f = front(slot.rotation), lateral = Math.abs((slot.x - sofa.x) * side(sofa.rotation).x + (slot.z - sofa.z) * side(sofa.rotation).z); return -(f.x * out.x + f.z * out.z) * 5 - lateral * 1.5 - away(slot, eye) * 0.3 })
        // A screen above the unit, unless there is a window behind it.
        if (tv && !this.existing('Wall TV')) this.above(this.pick(['Wall TV']), tv)
      }
      if (!this.existing('Wall art')) this.above(this.pick(['Wall art']), sofa)
      if (!this.existing('Floor lamp')) { const lamps = this.pick(['Floor lamp']), by = lamps[0] ? shape.width / 200 + roomItemShape(lamps[0])!.width / 200 + 0.08 : 0; if (!this.at(lamps, [1, -1].map((s) => ({ ...step(step(sofa, side(sofa.rotation), s * by), out, -edge + 0.3), rotation: sofa.rotation })))) this.corner(lamps) }
    }
    if (withDining && this.room.area > 20) this.dining()
    if (this.room.area > 18 && !this.existing('Shelving')) this.againstWall(this.pick(['Shelving']), (slot) => slot.offset * 0.4 + Math.min(this.nearest(slot), 1.5))
    if (!this.existing('Plant')) this.corner(this.pick(['Plant']))
  }
  private dining() {
    if (this.existing('Dining table')) return
    const sofa = this.existing('Sofa', 'Corner sofa', 'Modular sofa')
    for (const candidate of this.pick(['Dining table'])) {
      const table = this.open(candidate, 0.62, (p) => (sofa ? Math.min(away(p, sofa), 4) : 0) - away(p, this.room.at) * (sofa ? 0.15 : 1))
      if (!table) continue
      const shape = roomItemShape(table)!, chairs = this.pick(['Dining chair']), chair = chairs[0] && roomItemShape(chairs[0])
      if (chair) {
        const perSide = Math.max(1, Math.min(3, Math.floor(shape.width / (chair.width + 14))))
        for (const s of [1, -1]) for (let i = 0; i < perSide; i++) {
          const spot = step(step(table, side(table.rotation), (i - (perSide - 1) / 2) * shape.width / 100 / perSide), front(table.rotation), s * (shape.depth / 200 + chair.depth / 200 + 0.03))
          this.at(this.pick(['Dining chair']), [{ ...spot, rotation: table.rotation + (s === 1 ? Math.PI : 0) }])
        }
      }
      if (!this.existing('Pendant light')) this.at(this.pick(['Pendant light']), [{ x: table.x, z: table.z, rotation: 0 }])
      return
    }
  }
  private bedroom() {
    const bed = this.existing('Bed') ?? this.againstWall(this.pick(['Bed']), (slot) => Math.min(slot.run, 4) * 0.4 - slot.offset * 1.2)
    if (bed) {
      const shape = roomItemShape(bed)!
      if (!this.existing('Nightstand')) for (const s of [1, -1]) {
        const stands = this.pick(['Nightstand']), stand = stands[0] && roomItemShape(stands[0])
        if (stand) this.at(stands, [{ ...step(step(bed, side(bed.rotation), s * (shape.width / 200 + stand.width / 200 + 0.05)), front(bed.rotation), -(shape.depth - stand.depth) / 200), rotation: bed.rotation }])
      }
      if (!this.existing('Rug')) this.at(this.pick(['Rug']), [0.55, 0.3, 0].map((d) => ({ ...step(bed, front(bed.rotation), d), rotation: bed.rotation })))
      if (!this.existing('Wall art')) this.above(this.pick(['Wall art']), bed)
    }
    if (!this.existing('Wardrobe', 'Shelving')) this.againstWall(this.pick(['Wardrobe', 'Shelving']), (slot) => slot.offset * 0.6 + (bed ? Math.min(away(slot, bed), 3) * 0.5 : 0))
    if (this.room.area > 12 && !this.existing('Plant')) this.corner(this.pick(['Plant']))
  }
  private kitchen() {
    const counter = this.existing('Kitchen counter') ?? this.againstWall(this.pick(['Kitchen counter']), (slot) => slot.run * 0.3 + slot.offset * 0.5)
    if (!this.existing('Refrigerator')) this.againstWall(this.pick(['Refrigerator']), (slot) => counter ? -away(slot, counter) + (Math.abs(slot.rotation - counter.rotation) < 0.1 ? 1 : 0) : slot.offset)
    if (counter && !this.existing('Wall cabinet')) for (const spread of [0.62, -0.62]) this.above(this.pick(['Wall cabinet']), counter, spread)
    if (!this.existing('Kitchen island') && this.room.area > 13) {
      const [island] = this.pick(['Kitchen island'])
      const placed = island && this.open(island, 0.8, (p) => -away(p, this.room.at))
      if (placed) this.at(this.pick(['Pendant light']), [{ x: placed.x, z: placed.z, rotation: 0 }])
    }
    if (!this.existing('Plant') && this.room.area > 9) this.corner(this.pick(['Plant']))
  }
  private bathroom() {
    if (!this.existing('Shower', 'Bathtub')) this.againstWall(this.pick(this.room.area > 6.5 ? ['Bathtub', 'Shower'] : ['Shower', 'Bathtub']), (slot) => slot.offset / slot.run * 5)
    const vanity = this.existing('Bathroom vanity') ?? this.againstWall(this.pick(['Bathroom vanity']), (slot) => -slot.offset * 0.4)
    if (!this.existing('Toilet')) this.againstWall(this.pick(['Toilet']), (slot) => slot.offset * 0.3)
    if (!this.existing('Mirror')) this.above(this.pick(['Mirror']), vanity)
  }
  private office() {
    const [desk] = this.existing('Dining table') ? [] : this.pick(['Desk', 'Dining table'])
    const placed = desk && this.againstWall([desk], (slot) => -slot.offset)
    if (placed) this.at(this.pick(['Dining chair']), [{ ...step(placed, front(placed.rotation), roomItemShape(placed)!.depth / 200 + 0.3), rotation: placed.rotation + Math.PI }])
    if (!this.existing('Shelving')) this.againstWall(this.pick(['Shelving']), (slot) => slot.offset)
    if (!this.existing('Plant')) this.corner(this.pick(['Plant']))
  }
  furnish(kind: RoomKind, homeHasDining: boolean) {
    const label = this.room.labels.length > 1 ? this.room.labels.find((item) => item.kind === kind) : undefined
    this.focus = label ?? this.centre
    if (kind === 'living') this.living(!homeHasDining)
    else if (kind === 'studio') { this.bedroom(); this.living(false); this.kitchen(); this.dining() }
    else if (kind === 'dining') { this.dining(); if (!this.existing('Plant')) this.corner(this.pick(['Plant'])) }
    else if (kind === 'bedroom') this.bedroom()
    else if (kind === 'kitchen') this.kitchen()
    else if (kind === 'bathroom') this.bathroom()
    else if (kind === 'office') this.office()
    else if (kind === 'balcony' || (kind === 'hall' && this.room.area > 5)) { if (!this.existing('Plant')) this.corner(this.pick(['Plant'])) }
    this.focus = this.centre
  }
  placeOne(product: Product): RoomObject | undefined {
    const variantId = product.variants?.[0]?.id, object: RoomObject = { id: this.makeId('object'), productId: product.id, ...(variantId ? { variantId } : {}), x: 0, z: 0, rotation: 0, inBasket: false }
    if (product.mount === 'wall') {
      for (const wall of this.local.features.filter((f) => f.type === 'wall').sort((a, b) => b.width - a.width)) for (let k = 0; k <= 10; k++) {
        const along = (k % 2 ? 1 : -1) * Math.ceil(k / 2) / 10 * wall.width, dir = side(wall.rotation), n = front(wall.rotation), at = step(wall, dir, along)
        for (const face of [1, -1] as const) {
          if (!inRegion(step(at, n, face * 0.2), this.room.region)) continue
          const hung = hangOnWall({ ...object, wallId: wall.id }, this.local, at, face)
          if (hung && this.inRoom(hung) && !wallItemClashes(hung, { ...this.local, objects: this.objects }).length) return this.commit(hung)
        }
      }
      return undefined
    }
    if (product.mount === 'ceiling' || /Rug|Coffee table|Dining table|Kitchen island/.test(product.category)) return this.open(object, 0.02, (p) => -away(p, this.centre))
    return this.againstWall([object], (slot) => -slot.offset * 0.1 + Math.min(this.nearest(slot), 1.2)) ?? this.open(object, 0.02, (p) => -away(p, this.centre))
  }
  /** Owned items that no recipe asked for still belong in the room. */
  placeLeftovers() {
    for (const item of [...this.owned]) {
      const object: RoomObject = { id: this.makeId('object'), custom: ownedToCustom(item), x: 0, z: 0, rotation: 0, inBasket: false }
      if (mountOf(object) === 'floor') this.againstWall([object], (slot) => -slot.offset * 0.2) ?? this.open(object, 0.05, (p) => -away(p, this.room.at))
    }
  }
}

const wallCategories = new Set(['Wall art', 'Mirror', 'Wall shelf', 'Wall TV', 'Wall cabinet']), ceilingCategories = new Set(['Pendant light', 'Ceiling fan'])
function ownedToCustom(item: OwnedItem): CustomRoomItem {
  return { name: item.name, width: item.width, depth: item.depth, height: item.height, color: item.color, category: item.category, kind: item.category === 'Rug' ? 'rug' : wallCategories.has(item.category) ? 'wall' : ceilingCategories.has(item.category) ? 'ceiling' : 'furniture' }
}

/** Removes furniture from the given rooms (all when missing). Things the user owns or put in the basket stay unless `everything`. */
export function emptyRooms(project: ProjectState, rooms?: string[], everything = false): ProjectState {
  const regions = roomsOf(project).filter((room) => !rooms || rooms.includes(room.id)).map((room) => room.region)
  return { ...project, objects: project.objects.filter((object) => {
    if (!everything && (object.inBasket || object.custom)) return true
    const at = isWallMounted(object) ? step(object, front(object.rotation), 0.15) : object
    return rooms ? !regions.some((region) => inRegion(at, region)) : false
  }) }
}
export const roomObjects = (project: ProjectState, room: HomeRoomInfo) => project.objects.filter((object) => inRegion(isWallMounted(object) ? step(object, front(object.rotation), 0.15) : object, room.region))

const usualRoom: [RegExp, RoomKind[]][] = [[/toilet|bath|shower|vanity|mirror/i, ['bathroom']], [/kitchen|refrigerator|cabinet/i, ['kitchen', 'studio']], [/bed|nightstand/i, ['bedroom', 'studio']], [/dining/i, ['dining', 'living', 'kitchen', 'studio']], [/./, ['living', 'studio']]]
/** Puts one product in the best free spot of a room (or of the room that usually has it). Returns null when nothing fits. */
export function placeProduct(project: ProjectState, product: Product, makeId: (prefix: string) => string, rooms?: string[]): { project: ProjectState; object: RoomObject } | null {
  const kinds = usualRoom.find(([pattern]) => pattern.test(product.category))![1], all = roomsOf(project)
  const rank = (room: HomeRoomInfo) => { const at = kinds.indexOf(room.kind); return (at < 0 ? 100 : at * 10) - room.area / 100 }
  for (const room of (rooms ? all.filter((r) => rooms.includes(r.id)) : all).sort((a, b) => rank(a) - rank(b))) {
    const designer = new RoomDesigner(project, room, [product], homeStyles[0], 0, [], false, makeId), object = designer.placeOne(product)
    if (object) return { project: designer.project, object }
  }
  return null
}
