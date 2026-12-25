import { openingEvidence, type PixelPoint } from './planImport'

export type PixelSegment = { a: PixelPoint; b: PixelPoint; thickness: number }
/** `support` is the share of the room outlines that is really drawn as a wall, door or window. */
export type PlanPixels = { walls: PixelSegment[]; openings: { type: 'door' | 'opening' | 'window'; a: PixelPoint; b: PixelPoint; /** A gap between two pieces of one wall, so more believable than open space. */ inWall?: boolean }[]; thickness: number; support: number; explained: number; rooms: number; area: number }
type Mask = { bits: Uint8Array; width: number; height: number }
type Run = { at: number; from: number; to: number; thickness: number }

/** Box dilation (`all` false) or erosion (`all` true) of radius r, using an integral image so the cost does not depend on r. */
function box({ bits, width, height }: Mask, r: number, all: boolean): Mask {
  const sums = new Uint32Array((width + 1) * (height + 1)), out = new Uint8Array(bits.length)
  for (let y = 0; y < height; y++) { let row = 0; for (let x = 0; x < width; x++) { row += bits[y * width + x]; sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row } }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(width, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(height, y + r + 1)
    const count = sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]
    out[y * width + x] = all ? Number(count === (x1 - x0) * (y1 - y0)) : Number(count > 0)
  }
  return { bits: out, width, height }
}

/** Straight wall bodies in one direction: long runs of ink in neighbouring rows, merged into boxes. */
function bodies(mask: Mask, horizontal: boolean, minLength: number, maxThickness: number): Run[] {
  const { bits, width, height } = mask, rows = horizontal ? height : width, span = horizontal ? width : height
  type Body = { from: number; to: number; first: number; last: number; mass: number }
  const done: Body[] = []; let active: Body[] = []
  for (let row = 0; row <= rows; row++) {
    const next: Body[] = []
    for (let col = 0, start = -1; row < rows && col <= span; col++) {
      const ink = col < span && bits[horizontal ? row * width + col : col * width + row]
      if (ink && start < 0) start = col
      if (ink || start < 0) continue
      const from = start, to = col - 1; start = -1
      if (to - from + 1 < minLength) continue
      const body = active.find((b) => !next.includes(b) && Math.min(b.to, to) - Math.max(b.from, from) > 0.6 * Math.max(b.to - b.from, to - from))
      if (body) { body.from = Math.min(body.from, from); body.to = Math.max(body.to, to); body.last = row; body.mass += to - from + 1; next.push(body) }
      else next.push({ from, to, first: row, last: row, mass: to - from + 1 })
    }
    done.push(...active.filter((b) => !next.includes(b))); active = next
  }
  return done.map((b) => ({ at: (b.first + b.last) / 2, from: b.from, to: b.to, thickness: b.last - b.first + 1, fill: b.mass / ((b.to - b.from + 1) * (b.last - b.first + 1)) })).filter((b) => b.thickness <= maxThickness && b.fill > 0.6)
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const uncross = (horizontal: boolean, at: number, along: number): PixelPoint => horizontal ? { x: along, y: at } : { x: at, y: along }

function readAt(ink: Mask, gray: Uint8Array, close: number): PlanPixels | null {
  const { width, height } = ink, big = Math.min(width, height), padded = close ? box(box(ink, close, false), close, true) : ink
  // Keep only ink at least 5 px thick (3 px in small images): window lines, door swings, text and furniture outlines disappear.
  const strokes = (r: number) => {
    const solid = box(box(padded, r, true), r, false), found = [true, false].map((horizontal) => bodies(solid, horizontal, Math.max(14, big * 0.018), Math.max(10, big * 0.07)))
    // Weighted by area, so slivers along wall edges do not count as walls.
    const byArea = found.flat().filter((run) => run.to - run.from > run.thickness * 3).sort((a, b) => a.thickness - b.thickness), half = byArea.reduce((sum, run) => sum + (run.to - run.from) * run.thickness, 0) / 2
    let seen = 0
    return { solid, found, count: byArea.length, thickness: byArea.find((run) => (seen += (run.to - run.from) * run.thickness) >= half)?.thickness ?? 0 }
  }
  const r = big >= 500 ? 2 : 1, first = strokes(r)
  if (first.count < 4) return null
  // Once the wall thickness is known, anything much thinner (text, furniture, dimension lines) can go.
  const finer = Math.floor(first.thickness * 0.3), second = finer > r ? strokes(finer) : first, { solid, found, thickness } = second.count >= 4 ? second : first
  const lines = found.map((runs) => {
    const kept = runs.filter((run) => run.thickness >= thickness * 0.4 && run.thickness <= thickness * 2.6 && run.to - run.from + 1 >= Math.max(run.thickness * 1.3, thickness * 1.2)).sort((a, b) => a.at - b.at), groups: Run[][] = []
    for (const run of kept) { const group = groups.find((g) => Math.abs(g[0].at - run.at) <= thickness * 0.7); if (group) group.push(run); else groups.push([run]) }
    return groups.map((group) => ({ at: group.reduce((sum, run) => sum + run.at * (run.to - run.from), 0) / group.reduce((sum, run) => sum + run.to - run.from, 0), thickness: middle(group.map((run) => run.thickness)), runs: group.sort((a, b) => a.from - b.from) }))
  })
  const kindOf = (horizontal: boolean, line: { at: number; thickness: number }, from: number, to: number) => openingEvidence({ a: uncross(horizontal, line.at, from), b: uncross(horizontal, line.at, to), horizontal, thickness: line.thickness }, gray, width, height)
  // Door swings give the drawing's scale: a gap up to three doors wide between two aligned walls is a passage; anything wider is just open space.
  const swings = lines.flatMap((group, index) => group.flatMap((line) => line.runs.slice(1).flatMap((run, i) => { const from = line.runs[i].to, size = run.from - from; return size > thickness * 1.5 && size < big * 0.2 && kindOf(index === 0, line, from, run.from) === 'door' ? [size] : [] })))
  const passage = swings.length ? middle(swings) * 3.1 : Math.max(thickness * 11, big * 0.12)
  const maxGap = big * 0.34, walls: PixelSegment[] = [], openings: PlanPixels['openings'] = []
  lines.forEach((group, index) => {
    const horizontal = index === 0, crossing = lines[1 - index]
    const joins = (at: number, end: number) => crossing.some((line) => Math.abs(line.at - end) <= thickness * 1.3 && line.runs.some((run) => at >= run.from - thickness && at <= run.to + thickness))
    for (const line of group) {
      const gapKind = (from: number, to: number) => kindOf(horizontal, line, from, to)
      // Outlined walls are two lines; where a third line runs between them there is a window.
      const glazing = (wall: { at: number; thickness: number }, from: number, to: number): PlanPixels['openings'] => {
        const half = wall.thickness / 2 + 2, result: PlanPixels['openings'] = []; let begin = -1, misses = 0
        for (let t = Math.ceil(from); t <= to + 4; t++) {
          let count = 0, dark = false
          for (let c = Math.floor(wall.at - half); c <= wall.at + half; c++) { const p = uncross(horizontal, c, t), on = t <= to && p.x >= 0 && p.y >= 0 && p.x < width && p.y < height && ink.bits[p.y * width + p.x] === 1; if (on && !dark) count++; dark = on }
          if (count >= 3) { if (begin < 0) begin = t; misses = 0 } else if (begin >= 0 && ++misses > 3) { if (t - misses - begin > thickness * 1.5) result.push({ type: 'window', a: uncross(horizontal, wall.at, begin), b: uncross(horizontal, wall.at, t - misses) }); begin = -1; misses = 0 }
        }
        return result
      }
      let start = line.runs[0].from, end = line.runs[0].to
      const flush = () => {
        // Doors beside a corner leave a gap between a wall's end and the wall it should meet.
        for (const side of [-1, 1]) {
          const tip = side < 0 ? start : end
          if (joins(line.at, tip)) continue
          const target = crossing.filter((other) => (other.at - tip) * side > 0 && Math.abs(other.at - tip) < maxGap * 0.6 && other.runs.some((run) => line.at >= run.from - thickness && line.at <= run.to + thickness)).sort((a, b) => Math.abs(a.at - tip) - Math.abs(b.at - tip))[0]
          if (!target) continue
          const edge = target.at - side * target.thickness / 2, kind = gapKind(Math.min(tip, edge), Math.max(tip, edge)), size = Math.abs(edge - tip)
          if (kind === 'unconfirmed' && size > thickness * 6) continue
          if (size > thickness * 1.5) openings.push({ type: kind === 'unconfirmed' ? 'opening' : kind as 'door' | 'window', a: uncross(horizontal, line.at, Math.min(tip, edge)), b: uncross(horizontal, line.at, Math.max(tip, edge)), inWall: true })
          if (side < 0) start = target.at; else end = target.at
        }
        // Wall ends stop at the centre of the wall they meet.
        const snap = (tip: number) => crossing.filter((other) => Math.abs(other.at - tip) <= thickness * 1.3 && other.runs.some((run) => line.at >= run.from - thickness && line.at <= run.to + thickness)).sort((a, b) => Math.abs(a.at - tip) - Math.abs(b.at - tip))[0]?.at ?? tip
        const a = snap(start), b = snap(end)
        if (close) openings.push(...glazing(line, a, b))
        if (b - a >= thickness * 1.5) walls.push({ a: uncross(horizontal, line.at, a), b: uncross(horizontal, line.at, b), thickness: line.thickness })
      }
      for (const run of line.runs.slice(1)) {
        const size = run.from - end
        if (size <= thickness * 0.6) { end = Math.max(end, run.to); continue }
        const kind = size < maxGap ? gapKind(end, run.from) : 'unconfirmed'
        if (kind !== 'unconfirmed' || size < passage) {
          openings.push({ type: kind === 'unconfirmed' ? 'opening' : kind as 'door' | 'window', a: uncross(horizontal, line.at, end), b: uncross(horizontal, line.at, run.from), inWall: true })
          end = run.to
        } else { flush(); start = run.from; end = run.to }
      }
      flush()
    }
  })
  if (walls.length < 3) return null
  const plan = tidy(connected(walls, thickness), openings, thickness, solid)
  if (!plan) return null
  // How much of the wall-like ink ended up as a wall. A reading that explains little of the drawing missed most of the home.
  let used = 0, all = 0
  found.forEach((runs, index) => runs.filter((run) => run.thickness >= thickness * 0.5 && run.thickness <= thickness * 2 && run.to - run.from > run.thickness * 3).forEach((run) => {
    const size = run.to - run.from, middleOf = (run.from + run.to) / 2; all += size
    if (plan.walls.some((w) => { const flat = Math.abs(w.a.x - w.b.x) >= Math.abs(w.a.y - w.b.y); if (flat !== (index === 0)) return false; const [at, from, to] = flat ? [w.a.y, w.a.x, w.b.x] : [w.a.x, w.a.y, w.b.y]; return Math.abs(at - run.at) <= thickness * 1.2 && middleOf > from - thickness && middleOf < to + thickness })) used += size
  }))
  return { ...plan, explained: all ? used / all : 0 }
}

/** Keeps the largest group of touching walls; legends, scale bars and title blocks fall away. */
function connected(walls: PixelSegment[], thickness: number): PixelSegment[] {
  const group = walls.map((_, i) => i), find = (i: number): number => group[i] === i ? i : (group[i] = find(group[i])), pad = thickness
  const bounds = (w: PixelSegment) => [Math.min(w.a.x, w.b.x) - pad, Math.min(w.a.y, w.b.y) - pad, Math.max(w.a.x, w.b.x) + pad, Math.max(w.a.y, w.b.y) + pad]
  walls.forEach((a, i) => walls.forEach((b, j) => { if (j <= i) return; const p = bounds(a), q = bounds(b); if (p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3]) group[find(i)] = find(j) }))
  const size = new Map<number, number>()
  walls.forEach((w, i) => size.set(find(i), (size.get(find(i)) ?? 0) + Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y)))
  const main = [...size].sort((a, b) => b[1] - a[1])[0][0]
  return walls.filter((_, i) => find(i) === main)
}

/**
 * Turns wall lines into rooms and removes what is not really there. The lines cut the drawing into a grid of cells;
 * cells without a wall between them are one room. A boundary with little ink on it is open space, so its rooms join.
 */
function tidy(walls: PixelSegment[], openings: PlanPixels['openings'], thickness: number, solid: Mask): PlanPixels | null {
  const cluster = (values: number[]) => { const groups: number[][] = []; for (const v of values.sort((a, b) => a - b)) { const last = groups.at(-1); if (last && v - last[0] <= thickness * 0.7) last.push(v); else groups.push([v]) } return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length) }
  const xs = cluster(walls.flatMap((w) => [w.a.x, w.b.x])), ys = cluster(walls.flatMap((w) => [w.a.y, w.b.y])), cols = xs.length - 1, rows = ys.length - 1
  if (cols < 1 || rows < 1) return null
  const nearest = (list: number[], v: number) => list.reduce((best, value, i) => Math.abs(value - v) < Math.abs(list[best] - v) ? i : best, 0)
  // An edge is one grid step of wall. Cell -1 is outside.
  type Edge = { horizontal: boolean; line: number; step: number; length: number; drawn: number; thickness: number; a: number; b: number }
  const edges = new Map<string, Edge>(), cell = (c: number, r: number) => c < 0 || r < 0 || c >= cols || r >= rows ? 0 : 1 + r * cols + c, half = Math.ceil(thickness / 2)
  const drawnAt = (horizontal: boolean, at: number, t: number) => {
    const passage = openings.find((o) => { const flat = Math.abs(o.a.x - o.b.x) >= Math.abs(o.a.y - o.b.y); if ((o.type === 'opening' && !o.inWall) || flat !== horizontal) return false; const [across, from, to] = flat ? [o.a.y, o.a.x, o.b.x] : [o.a.x, o.a.y, o.b.y]; return Math.abs(across - at) <= thickness && t >= from - 1 && t <= to + 1 })
    if (passage) return passage.type === 'opening' ? 0.5 : 1
    for (let c = -half; c <= half; c++) { const x = Math.round(horizontal ? t : at + c), y = Math.round(horizontal ? at + c : t); if (x >= 0 && y >= 0 && x < solid.width && y < solid.height && solid.bits[y * solid.width + x]) return 1 }
    return 0
  }
  for (const wall of walls) {
    const horizontal = Math.abs(wall.a.x - wall.b.x) >= Math.abs(wall.a.y - wall.b.y), along = horizontal ? xs : ys, line = nearest(horizontal ? ys : xs, horizontal ? wall.a.y : wall.a.x)
    const from = nearest(along, horizontal ? wall.a.x : wall.a.y), to = nearest(along, horizontal ? wall.b.x : wall.b.y)
    for (let step = Math.min(from, to); step < Math.max(from, to); step++) {
      const key = `${horizontal}:${line}:${step}`, length = along[step + 1] - along[step], at = horizontal ? wall.a.y : wall.a.x
      let drawn = 0; const samples = Math.max(3, Math.round(length / 2))
      for (let i = 0; i < samples; i++) drawn += drawnAt(horizontal, at, along[step] + (i + 0.5) / samples * length)
      const edge = { horizontal, line, step, length, drawn: drawn / samples * length, thickness: wall.thickness, a: horizontal ? cell(step, line - 1) : cell(line - 1, step), b: horizontal ? cell(step, line) : cell(line, step) }
      const known = edges.get(key); if (!known || known.drawn < edge.drawn) edges.set(key, edge)
    }
  }
  const parent = Array.from({ length: cols * rows + 1 }, (_, i) => i), find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const join = (a: number, b: number) => { const p = find(a), q = find(b); if (p !== q) { if (p === find(0)) parent[q] = p; else parent[p] = q } }
  for (let line = 0; line <= rows; line++) for (let step = 0; step < cols; step++) if (!edges.has(`true:${line}:${step}`)) join(cell(step, line - 1), cell(step, line))
  for (let line = 0; line <= cols; line++) for (let step = 0; step < rows; step++) if (!edges.has(`false:${line}:${step}`)) join(cell(line - 1, step), cell(line, step))
  const doors = openings.filter((o) => o.type === 'door').map((o) => Math.hypot(o.a.x - o.b.x, o.a.y - o.b.y)), door = Math.min(thickness * 8, Math.max(thickness * 3, doors.length >= 2 ? middle(doors) : thickness * 5))
  const smallest = Math.max((thickness * 3) ** 2, door * door * 0.9), narrow = Math.max(thickness * 2, door * 0.6)
  for (let round = 0; round < 400; round++) {
    type Room = { area: number; edge: number; drawn: number; beside: Map<number, { length: number; drawn: number }> }
    const rooms = new Map<number, Room>()
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const id = find(cell(c, r)); if (id === find(0)) continue; const room = rooms.get(id) ?? { area: 0, edge: 0, drawn: 0, beside: new Map() }; room.area += (xs[c + 1] - xs[c]) * (ys[r + 1] - ys[r]); rooms.set(id, room) }
    for (const edge of edges.values()) {
      const a = find(edge.a), b = find(edge.b); if (a === b) continue
      for (const [own, other] of [[a, b], [b, a]]) { const room = rooms.get(own); if (!room) continue; room.edge += edge.length; room.drawn += edge.drawn; const side = room.beside.get(other) ?? { length: 0, drawn: 0 }; side.length += edge.length; side.drawn += edge.drawn; room.beside.set(other, side) }
    }
    // Fix the least believable boundary first, then look again: joining rooms changes the others.
    let worst: { a: number; b: number; value: number } | null = null
    for (const [id, room] of rooms) {
      const sides = [...room.beside], share = (s: { length: number; drawn: number }) => s.drawn / s.length
      const tiny = room.area < smallest || room.area / (room.edge / 2) < narrow * 0.55
      for (const [other, side] of sides) if (share(side) < (other === find(0) ? 0.3 : 0.27) && (!worst || share(side) < worst.value)) worst = { a: id, b: other, value: share(side) }
      if (tiny && sides.length) { const [other, side] = sides.sort((p, q) => (q[1].length - q[1].drawn * 0.5) - (p[1].length - p[1].drawn * 0.5))[0], value = 0.6 + share(side) * 0.1; if (!worst || value < worst.value) worst = { a: id, b: other, value } }
    }
    if (!worst) {
      const kept = [...edges.values()].filter((edge) => find(edge.a) !== find(edge.b)), result: PixelSegment[] = []
      if (!rooms.size) return null
      for (const horizontal of [true, false]) for (const [line, at] of (horizontal ? ys : xs).entries()) {
        const along = horizontal ? xs : ys, steps = kept.filter((edge) => edge.horizontal === horizontal && edge.line === line).sort((p, q) => p.step - q.step)
        for (let i = 0, start = 0; i < steps.length; i++) if (i + 1 === steps.length || steps[i + 1].step !== steps[i].step + 1) { result.push({ a: uncross(horizontal, at, along[steps[start].step]), b: uncross(horizontal, at, along[steps[i].step + 1]), thickness: middle(steps.slice(start, i + 1).map((edge) => edge.thickness)) }); start = i + 1 }
      }
      const total = kept.reduce((sum, edge) => sum + edge.length, 0), standing = openings.filter((o) => { const x = (o.a.x + o.b.x) / 2, y = (o.a.y + o.b.y) / 2, flat = Math.abs(o.a.x - o.b.x) >= Math.abs(o.a.y - o.b.y); return result.some((w) => { const level = Math.abs(w.a.x - w.b.x) >= Math.abs(w.a.y - w.b.y); return level === flat && (level ? Math.abs(w.a.y - y) <= thickness && x > w.a.x && x < w.b.x : Math.abs(w.a.x - x) <= thickness && y > w.a.y && y < w.b.y) }) })
      return { walls: result, openings: standing, thickness, support: kept.reduce((sum, edge) => sum + edge.drawn, 0) / total, explained: 1, rooms: rooms.size, area: [...rooms.values()].reduce((sum, room) => sum + room.area, 0) }
    }
    join(worst.a, worst.b)
  }
  return null
}

/** Doors in one home are about the same size and 2.5–10 walls wide. In a reading of furniture, text or tiles they are random. */
function believable(plan: PlanPixels) {
  const doors = plan.openings.filter((o) => o.type === 'door').map((o) => Math.hypot(o.a.x - o.b.x, o.a.y - o.b.y))
  if (plan.support < 0.66 || plan.explained < 0.9 || plan.rooms > 18 || plan.rooms < 2 || doors.length < 2) return false
  const usual = middle(doors), alike = doors.filter((size) => size > usual * 0.6 && size < usual * 1.6).length
  return alike >= doors.length * 0.7 && usual >= plan.thickness * 2.4 && usual <= plan.thickness * 10
}

/** Marks lines whatever the paper or fill colour: a line is darker than the lightest pixel close to it. */
function lineInk(gray: Uint8Array, width: number, height: number): Uint8Array {
  const reach = 3, across = new Uint8Array(gray.length), out = new Uint8Array(gray.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { let top = 0; for (let k = Math.max(0, x - reach); k <= Math.min(width - 1, x + reach); k++) top = Math.max(top, gray[y * width + k]); across[y * width + x] = top }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { let top = 0; for (let k = Math.max(0, y - reach); k <= Math.min(height - 1, y + reach); k++) top = Math.max(top, across[k * width + x]); const v = gray[y * width + x]; out[y * width + x] = v < 90 || top - v > 22 ? 0 : 255 }
  return out
}

/** Otsu's threshold: the grey value that best separates dark from light, among values below `top`. */
function split(histogram: Uint32Array, top = 256) {
  let total = 0, count = 0, best = 0, cut = 0, below = 0, sum = 0
  for (let t = 0; t < top; t++) { total += t * histogram[t]; count += histogram[t] }
  for (let t = 0; t < top; t++) { below += histogram[t]; sum += t * histogram[t]; const above = count - below; if (!below || !above) continue; const spread = below * above * (sum / below - (total - sum) / above) ** 2; if (spread > best) { best = spread; cut = t } }
  return cut + 1
}

/** Finds the rooms, walls, doors and windows of an upright floor plan, or nothing when the drawing is too detailed to be sure. */
export function readPlanPixels(image: { data: ArrayLike<number>; width: number; height: number }): PlanPixels | null {
  const { width, height, data } = image, gray = new Uint8Array(width * height), histogram = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) { const p = i * 4, alpha = data[p + 3] / 255; gray[i] = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) * alpha + 255 * (1 - alpha); histogram[gray[i]]++ }
  // The first cut separates ink from paper; the darker one separates walls from coloured or grey floors.
  const paper = Math.min(215, Math.max(60, split(histogram))), dark = Math.max(40, split(histogram, paper)), black = Math.max(30, split(histogram, dark)), lines = lineInk(gray, width, height)
  let winner: PlanPixels | null = null, score = 0
  for (const limit of [paper, dark, black].filter((value, i, all) => !i || all[i - 1] - value > 12)) {
    const bits = new Uint8Array(gray.length)
    for (let i = 0; i < gray.length; i++) bits[i] = Number(gray[i] < limit)
    // Solid walls first; then fill between ever wider pairs of lines for plans that only outline their walls.
    for (const close of [0, 3, 6, 10, 15]) {
      const plan = readAt({ bits, width, height }, lines, close)
      if (!plan || !believable(plan)) continue
      const value = Math.sqrt(Math.min(plan.rooms, 16)) * plan.area * plan.support ** 3
      if (value > score * 1.12) { score = value; winner = plan }
    }
  }
  return winner
}
