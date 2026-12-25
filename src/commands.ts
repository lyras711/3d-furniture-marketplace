import type { Product } from './catalog'
import { fitsFloor, floorColors, getFloorRegions, hangOnWall, isWallMounted, overlaps, placeObject, roomItemShape, wallColors, type ProjectState, type RoomKind, type RoomObject } from './editor'
import { bestVariant, emptyRooms, furnishHome, homeStyles, placeProduct, roomObjects, type HomeStyle } from './furnish'
import { homeSizes, inRegion, patchRoom, resizeHome, roomKindOf, type HomeRoomInfo } from './homePlan'

/** What a typed request means. Understood on the device with word rules; anything else becomes a catalogue search. */
export type HomeCommand =
  | { do: 'style'; style: HomeStyle } | { do: 'floor'; finish: string } | { do: 'wall'; finish: string }
  | { do: 'furnish' } | { do: 'reshuffle' } | { do: 'empty' }
  | { do: 'add'; productId: string; count: number } | { do: 'remove'; categories: string[] } | { do: 'swap'; categories: string[]; cheaper: boolean }
  | { do: 'view'; view: '2d' | '3d' | 'walk' } | { do: 'light'; mode: 'day' | 'night' } | { do: 'size'; area: number }
  | { do: 'search'; query: string }

const floors: [string, RegExp][] = [['Carpet', /carpet/], ['Pale oak', /pale|light oak|light wood|bleached/], ['Walnut', /walnut|dark wood/], ['Light stone', /stone|tile|marble/], ['Dark slate', /slate|dark tile|grey tile|gray tile/], ['Terracotta', /terracotta|clay tile/], ['Warm concrete', /concrete|cement|screed/], ['Natural oak', /oak|wood|parquet/]]
const walls: [string, RegExp][] = [['Soft sage', /sage|soft green|light green/], ['Olive', /olive|green/], ['Clay', /clay|terracotta|pink|orange/], ['Charcoal', /charcoal|black|dark|grey|gray/], ['Sand', /sand|beige|cream/], ['Warm white', /white/]]
const nouns: [string[], RegExp][] = [
  [['Sofa', 'Corner sofa', 'Modular sofa'], /sofa|couch|settee/], [['Coffee table'], /coffee table/], [['Nightstand'], /nightstand|bedside/], [['Dining table'], /dining table|desk|\btable/], [['Dining chair'], /chair|seat/],
  [['Rug'], /\brug|carpet/], [['Wall TV', 'TV unit'], /\btv\b|television/], [['Pendant light'], /pendant/], [['Ceiling fan'], /\bfan\b/], [['Floor lamp', 'Pendant light'], /lamp|light/], [['Plant'], /plant|tree|green(?:ery)/],
  [['Wall shelf', 'Shelving'], /wall shel/], [['Shelving', 'Wall shelf'], /shel(?:f|ves|ving)|bookcase|wardrobe/], [['Bed'], /\bbeds?\b/], [['Toilet'], /toilet/], [['Shower'], /shower/], [['Bathtub'], /bath ?tub|\bbath\b/], [['Bathroom vanity'], /vanity|sink|basin/],
  [['Kitchen island'], /island/], [['Kitchen counter'], /counter|worktop/], [['Refrigerator'], /fridge|refrigerator/], [['Wall cabinet'], /cabinet|cupboard/], [['Wall art'], /\bart\b|picture|painting|poster/], [['Mirror'], /mirror/],
]
const numbers: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }

export function parseCommand(text: string, products: Product[], rooms: HomeRoomInfo[]): { command: HomeCommand; rooms?: HomeRoomInfo[] } {
  const plain = text.toLowerCase().trim(), named = roomsNamed(plain, rooms), scope = named.length ? { rooms: named } : {}
  const has = (pattern: RegExp) => pattern.test(plain), result = (command: HomeCommand) => ({ command, ...scope })
  // Room names such as "bedroom" and "bathroom" must not be read as a bed or a bath.
  const things = plain.replace(/(bed|bath|living|dining|family|sitting)[ -]?rooms?( \d)?/g, ' ')
  const noun = nouns.find(([, pattern]) => pattern.test(things))
  const area = plain.match(/(\d{2,3}(?:[.,]\d)?)\s*(?:m2|m²|sqm|sq\.? ?m|square met)/)
  if (area) return result({ do: 'size', area: Number(area[1].replace(',', '.')) })
  if (has(/walk/)) return result({ do: 'view', view: 'walk' })
  if (has(/\b(floor ?plan|2d|top view|plan view)\b/)) return result({ do: 'view', view: '2d' })
  if (has(/\b3d\b/)) return result({ do: 'view', view: '3d' })
  if (has(/\b(floor(?:s|ing)?|parquet)\b/) && !has(/lamp/)) { const floor = floors.find(([, p]) => p.test(plain)); if (floor && floor[0] in floorColors) return result({ do: 'floor', finish: floor[0] }) }
  if (has(/\b(walls?|paint)\b/) && !(noun && has(/\b(add|put|remove|delete|swap|replace)\b/))) { const wall = walls.find(([, p]) => p.test(plain)); if (wall && wall[0] in wallColors) return result({ do: 'wall', finish: wall[0] }) }
  if (has(/\b(remove|delete|take out|get rid of|without)\b/) && noun) return result({ do: 'remove', categories: noun[0] })
  if (has(/\b(empty|clear|unfurnish)/) || (has(/\b(remove|delete)\b/) && has(/everything|all|furniture/))) return result({ do: 'empty' })
  if (noun && has(/\b(swap|change|replace|different|another|cheaper|less expensive|other)\b/)) return result({ do: 'swap', categories: noun[0], cheaper: has(/cheaper|less expensive/) })
  const adding = has(/\b(add|put|place|need|want|give me)\b/)
  if (adding && noun) {
    const product = noun[0].flatMap((category) => products.filter((item) => item.category === category)).sort((a, b) => words(b, plain) - words(a, plain))[0]
    if (product) { const count = things.match(/\b(\d|a|an|one|two|three|four|five|six)\b/)?.[1]; return result({ do: 'add', productId: product.id, count: count ? Math.min(8, numbers[count] ?? (Number(count) || 1)) : 1 }) }
  }
  const style = homeStyles.find((item) => item.words.test(plain))
  if (style) return result({ do: 'style', style })
  if (has(/another look|surprise|shuffle|different look|try again|something else/)) return result({ do: 'reshuffle' })
  if (has(/furnish|fill/)) return result({ do: 'furnish' })
  if (has(/\bnight\b|evening/)) return result({ do: 'light', mode: 'night' })
  if (has(/\bday(light)?\b|morning/)) return result({ do: 'light', mode: 'day' })
  return { command: { do: 'search', query: text.trim() }, ...scope }
}
const words = (product: Product, text: string) => product.name.toLowerCase().split(/\s+/).filter((word) => word.length > 3 && text.includes(word)).length

function roomsNamed(text: string, rooms: HomeRoomInfo[]) {
  const exact = rooms.filter((room) => room.labels.some((label) => /\d/.test(label.name) && text.includes(label.name.toLowerCase())))
  if (exact.length) return exact
  const kind = text.match(/\b(living|lounge|kitchen|bed ?rooms?|bath ?rooms?|hall(?:way)?|dining room|office|studio|balcony)\b/)?.[0]
  if (!kind) return []
  const wanted: RoomKind = roomKindOf(kind)
  return rooms.filter((room) => room.kind === wanted || room.labels.some((label) => label.kind === wanted))
}

export type HomeSentence = { bedrooms: number; area: number; furnished: boolean; style: string }
/** Fills the start sentence from free text, e.g. "3 bed flat, 95 m², dark, empty". Missing parts keep their current value. */
export function parseHome(text: string, current: HomeSentence): HomeSentence {
  const plain = text.toLowerCase(), count = plain.match(/\b(\d|one|two|three|four|five)[ -]?(?:double )?(?:bed|bd|br\b)/)?.[1]
  const bedrooms = /studio/.test(plain) ? 0 : count ? Math.min(4, numbers[count] ?? Number(count)) : current.bedrooms
  const size = plain.match(/(\d{2,3})\s*(?:m2|m²|sqm|sq|square|m\b)/)?.[1], limits = homeSizes[bedrooms]
  const area = size ? Number(size) : bedrooms === current.bedrooms ? current.area : limits.start
  return { bedrooms, area: Math.max(limits.min, Math.min(limits.max, area)), furnished: /unfurnished|empty/.test(plain) ? false : /furnished/.test(plain) ? true : current.furnished, style: homeStyles.find((style) => style.words.test(plain))?.id ?? current.style }
}

/** The style whose floor and wall finish a home has, if any. */
export const styleOf = (project: ProjectState) => homeStyles.find((style) => style.floor === project.floorMaterial && style.wall === project.wallMaterial) ?? homeStyles[0]
const family = (category: string) => /sofa/i.test(category) ? 'Sofa' : /Shelving|Wall shelf/.test(category) ? 'Shelving' : category
/** Other products that could stand in for one of this category, closest in size first. */
export function alternatives(products: Product[], category: string, width: number, exceptId?: string) {
  return products.filter((product) => product.id !== exceptId && family(product.category) === family(category)).sort((a, b) => Number(b.category === category) - Number(a.category === category) || Math.abs(a.width - width) - Math.abs(b.width - width))
}

export type CommandContext = { products: Product[]; rooms: HomeRoomInfo[]; scope?: HomeRoomInfo[]; look: number; makeId: (prefix: string) => string }
/** Applies a request that changes the home. Returns null for requests the editor handles itself (view, light, search). */
export function applyCommand(project: ProjectState, command: HomeCommand, { products, rooms, scope, look, makeId }: CommandContext): { project: ProjectState; message: string } | null {
  const ids = scope?.map((room) => room.id), where = scope ? scope.map((room) => room.name).join(' and ') : 'your home', targets = scope ?? rooms
  const inScope = (object: RoomObject) => !scope || scope.some((room) => roomObjects(project, room).includes(object))
  const pieces = (count: number) => `${count} ${count === 1 ? 'piece' : 'pieces'}`
  if (command.do === 'style') {
    const { style } = command, floors = (value: ProjectState) => targets.reduce((next, room) => room.kind === 'bathroom' || room.kind === 'balcony' ? next : patchRoom(next, room, { floor: style.floor }), value)
    const base = scope ? floors(project) : { ...floors(project), floorMaterial: style.floor, wallMaterial: style.wall }
    const objects = base.objects.map((object) => { const product = object.productId && !object.inBasket && inScope(object) ? products.find((item) => item.id === object.productId) : undefined, variant = product && bestVariant(product, style); return variant ? { ...object, variantId: variant.id } : object })
    return { project: { ...base, objects }, message: `${style.name[0].toUpperCase()}${style.name.slice(1)}: ${style.floor.toLowerCase()} floors${scope ? '' : `, ${style.wall.toLowerCase()} walls`} and matching colours in ${where}.` }
  }
  if (command.do === 'floor') {
    const next = targets.reduce((value, room) => patchRoom(value, room, { floor: command.finish }), scope ? project : { ...project, floorMaterial: command.finish })
    return { project: next, message: `${command.finish} floors in ${where}.` }
  }
  if (command.do === 'wall') return { project: { ...project, wallMaterial: command.finish }, message: `Walls painted ${command.finish.toLowerCase()}${scope ? '. Paint covers the whole home for now' : ''}.` }
  if (command.do === 'empty') {
    const next = emptyRooms(project, ids), kept = next.objects.filter(inScope).length, removed = project.objects.length - next.objects.length
    return { project: next, message: removed ? `Removed ${pieces(removed)} from ${where}.${kept ? ' Your own and basket items stayed.' : ''}` : `There was nothing to remove from ${where}.` }
  }
  if (command.do === 'furnish' || command.do === 'reshuffle') {
    const base = command.do === 'furnish' ? project : emptyRooms(project, ids), { project: next, added } = furnishHome(base, products, { style: styleOf(project), rooms: ids, look: command.do === 'furnish' ? 0 : look, makeId })
    return { project: next, message: added ? `${command.do === 'furnish' ? 'Added' : 'New look with'} ${pieces(added)} in ${where}.` : `No more pieces fit in ${where}.` }
  }
  if (command.do === 'add') {
    const product = products.find((item) => item.id === command.productId)
    if (!product) return null
    let next = project, count = 0
    while (count < command.count) { const placed = placeProduct(next, product, makeId, ids); if (!placed) break; next = placed.project; count++ }
    return { project: next, message: count ? `Added ${count > 1 ? `${count} × ` : ''}${product.name}.${count < command.count ? ' No space for more.' : ''}` : `There is no free space for ${product.name} in ${where}.` }
  }
  const matches = 'categories' in command ? project.objects.filter((object) => command.categories.includes(roomItemShape(object)?.category ?? '') && inScope(object)) : []
  if (command.do === 'remove') {
    const gone = new Set(matches.map((object) => object.id))
    return { project: { ...project, objects: project.objects.filter((object) => !gone.has(object.id)) }, message: gone.size ? `Removed ${pieces(gone.size)}.` : `No ${command.categories[0].toLowerCase()} in ${where}.` }
  }
  if (command.do === 'swap') {
    if (!matches.length) return { project, message: `No ${command.categories[0].toLowerCase()} in ${where} to swap.` }
    let next = project, swapped = '', count = 0
    for (const object of matches) {
      const current = products.find((item) => item.id === object.productId), shape = roomItemShape(object)!
      const options = alternatives(products, shape.category, shape.width, object.productId).filter((item) => !command.cheaper || (item.price !== null && current?.price != null && item.price < current.price)).sort((a, b) => command.cheaper ? a.price! - b.price! : 0)
      for (const option of options) {
        const replaced = replaceWith(next, object, option)
        if (replaced) { next = replaced; swapped = option.name; count++; break }
      }
    }
    return { project: next, message: count ? `Swapped ${count > 1 ? pieces(count) : `for ${swapped}`}.` : command.cheaper ? 'No cheaper piece with a known price fits there.' : 'No other piece fits there yet.' }
  }
  if (command.do === 'size') {
    const next = resizeHome(project, command.area)
    return { project: next ?? project, message: next ? `Your home is now ${command.area} m². Furniture kept its real size.` : 'That size does not work for this home.' }
  }
  return null
}

/** Puts another product where an object stands. A piece against a wall keeps its back at the wall. Null when it does not fit there. */
export function replaceWith(project: ProjectState, object: RoomObject, product: Product): ProjectState | null {
  const old = roomItemShape(object), variant = bestVariant(product, styleOf(project)), others = project.objects.filter((item) => item.id !== object.id)
  if (!old) return null
  const { custom: _custom, variantId: _variant, mirrored, ...rest } = object
  const swapped: RoomObject = { ...rest, productId: product.id, inBasket: Boolean(object.inBasket && object.productId), ...(variant ? { variantId: variant.id } : {}), ...(mirrored && /^(Corner|Modular) sofa$/i.test(product.category) ? { mirrored } : {}) }
  const behind = { x: object.x - Math.sin(object.rotation) * (old.depth / 200 + 0.2), z: object.z - Math.cos(object.rotation) * (old.depth / 200 + 0.2) }, atWall = !getFloorRegions(project.features).some((region) => inRegion(behind, region))
  const back = (product.depth - old.depth) / 200, mounted = isWallMounted(swapped)
  const placed = mounted ? hangOnWall(swapped, project) : (atWall ? [back, 0] : [0, back]).map((shift) => placeObject({ ...swapped, x: object.x + Math.sin(object.rotation) * shift, z: object.z + Math.cos(object.rotation) * shift }, project)).find((item) => fitsFloor(item, project) && !others.some((other) => overlaps(item, other)))
  return placed ? { ...project, objects: project.objects.map((item) => item.id === object.id ? placed : item) } : null
}
