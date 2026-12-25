import { useEffect, useState, type ReactNode } from 'react'
import { Html } from '@react-three/drei'
import { floorColors, roomKinds, wallThickness, type ProjectState, type RoomKind } from './editor'
import { kindNames, spanRooms, spanState, type HomeRoomInfo, type SpanChoice, type WallSpan } from './homePlan'
import { formatPrice, Icon } from './ui'

/** One line that changes the whole home, one room, or finds a product. */
export function CommandBar({ rooms, scopeId, onScope, suggestions, onRun, compact }: { rooms: HomeRoomInfo[]; scopeId: string | null; onScope: (id: string | null) => void; suggestions: string[]; onRun: (text: string) => void; compact: boolean }) {
  const [text, setText] = useState(''), room = rooms.find((item) => item.id === scopeId)
  return <div className="command">
    <div className="command-suggestions" role="group" aria-label="Suggestions">{suggestions.map((item) => <button key={item} type="button" onClick={() => onRun(item)}>{item}</button>)}</div>
    <form onSubmit={(event) => { event.preventDefault(); if (!text.trim()) return; onRun(text); setText('') }}>
      <span className="command-scope"><select aria-label="Change applies to" value={room?.id ?? ''} onChange={(event) => onScope(event.target.value || null)}><option value="">Whole home</option>{rooms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></span>
      <input aria-label="Change your home" value={text} onChange={(event) => setText(event.target.value)} placeholder={compact ? 'Change or find anything' : `Change ${room ? `the ${room.name.toLowerCase()}` : 'the whole home'}, or find a product`} enterKeyHint="go" />
      <button type="submit" className="command-send" aria-label="Apply change" disabled={!text.trim()}><Icon name="send" size={18} /></button>
    </form>
  </div>
}

export function RoomCard({ room, project, count, basketTotal, onPatch, onFurnish, onEmpty, onBuy, onClose }: {
  room: HomeRoomInfo; project: ProjectState; count: { pieces: number; toBuy: number }; basketTotal: number | null
  onPatch: (patch: { name?: string; kind?: RoomKind; floor?: string }) => void; onFurnish: (again: boolean) => void; onEmpty: () => void; onBuy: () => void; onClose: () => void
}) {
  const label = room.labels[0], [name, setName] = useState(label?.name ?? room.name)
  useEffect(() => setName(label?.name ?? room.name), [label?.name, room.name])
  const xs = room.region.points.map((p) => p.x), zs = room.region.points.map((p) => p.z), floor = label?.floor ?? project.floorMaterial
  const commit = () => { const next = name.trim().slice(0, 60); if (next && next !== (label?.name ?? room.name)) onPatch({ name: next }); else setName(label?.name ?? room.name) }
  return <div className="room-card">
    <div className="inspector-heading"><div><span className="eyebrow">Room</span><input className="room-card-name" aria-label="Room name" value={name} onChange={(event) => setName(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></div><button type="button" className="icon-button" aria-label="Close room" onClick={onClose}><Icon name="close" /></button></div>
    <p className="room-card-size"><strong>{room.area.toFixed(1)} m²</strong> {(Math.max(...xs) - Math.min(...xs)).toFixed(2)} × {(Math.max(...zs) - Math.min(...zs)).toFixed(2)} m</p>
    <label className="field-label">Used as<select value={label?.kind ?? room.kind} onChange={(event) => onPatch({ kind: event.target.value as RoomKind, ...(label && label.name.replace(/ \d+$/, '') !== kindNames[label.kind ?? 'other'] ? {} : { name: kindNames[event.target.value as RoomKind] }) })}>{roomKinds.map((kind) => <option key={kind} value={kind}>{kindNames[kind]}</option>)}</select></label>
    <div className="room-card-floor" role="group" aria-label="Floor in this room">{Object.entries(floorColors).map(([finish, color]) => <button key={finish} type="button" title={finish} aria-label={finish} aria-pressed={floor === finish} style={{ background: color }} onClick={() => onPatch({ floor: finish })} />)}</div>
    <div className="room-card-actions">
      <button type="button" className="secondary-button" onClick={() => onFurnish(count.pieces > 0)}><Icon name="spark" /> {count.pieces ? 'Another look' : 'Furnish this room'}</button>
      {count.pieces > 0 && <button type="button" className="ghost-button" onClick={onEmpty}>Empty room</button>}
    </div>
    {count.toBuy > 0 && <button type="button" className="primary-button wide" onClick={onBuy}><Icon name="shopping" /> Add {count.toBuy} {count.toBuy === 1 ? 'piece' : 'pieces'} to basket{basketTotal === null ? '' : ` · ${formatPrice(basketTotal)}`}</button>}
  </div>
}

export type SpanTarget = { wallId: string; span: WallSpan }
const choices: [SpanChoice, string][] = [['wall', 'Wall'], ['door', 'Door'], ['opening', 'Opening'], ['none', 'No wall']]
/** The stretch of wall between two rooms, highlighted, with one tap to change what it is. */
export function SpanEditor({ project, rooms, target, plan, onChoose, onDetails, onClose }: { project: ProjectState; rooms: HomeRoomInfo[]; target: SpanTarget; plan: boolean; onChoose: (choice: SpanChoice) => void; onDetails: () => void; onClose: () => void }): ReactNode {
  const wall = project.features.find((feature) => feature.id === target.wallId)
  if (!wall) return null
  const { from, to } = target.span, mid = (from + to) / 2, names = spanRooms(rooms, wall, target.span), state = spanState(project, wall, target.span), height = plan ? 0.16 : 1.25
  return <group position={[wall.x, 0, wall.z]} rotation={[0, wall.rotation, 0]}>
    <mesh position={[mid, height / 2, 0]} raycast={() => null}><boxGeometry args={[to - from, height, wallThickness(wall) + 0.05]} /><meshBasicMaterial color="#2f6bff" transparent opacity={plan ? 0.9 : 0.45} /></mesh>
    <Html position={[mid, height + 0.1, 0]} center zIndexRange={[9, 8]}><div className="span-card" role="group" aria-label="Change this wall" onPointerDown={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <div><strong>{names.length === 2 ? `Between ${names[0]} and ${names[1]}` : names.length ? `Outer wall of ${names[0]}` : 'Wall'}</strong><button type="button" aria-label="Close wall options" onClick={onClose}><Icon name="close" size={13} /></button></div>
      <div className="span-choices">{choices.map(([choice, text]) => <button key={choice} type="button" aria-pressed={state === choice} onClick={() => onChoose(choice)}>{text}</button>)}</div>
      <button type="button" className="text-button" onClick={onDetails}>Exact size and position</button>
    </div></Html>
  </group>
}

/** After an import, one number corrects the scale of the whole home. */
export function SizeCheck({ area, note, onSet, onClose }: { area: number; note: string; onSet: (area: number) => void; onClose: () => void }) {
  const [value, setValue] = useState(String(Math.round(area))), number = Number(value.replace(',', '.'))
  return <form className="size-check" aria-label="Check the size" onSubmit={(event) => { event.preventDefault(); if (Math.abs(number - area) < 0.5) onClose(); else if (number > 0) onSet(number) }}>
    <span><strong>Is your home about this big?</strong><small>{note}</small></span>
    <label><input aria-label="Correct home size in square metres" inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} /> m²</label>
    <button type="submit" className="primary-button">{Math.abs(number - area) < 0.5 ? 'Looks right' : 'Resize'}</button>
  </form>
}
