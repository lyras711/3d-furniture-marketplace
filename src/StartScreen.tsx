import { useEffect, useRef, useState, type ReactNode } from 'react'
import { parseHome, type HomeSentence } from './commands'
import { homeStyles } from './furnish'
import { homeSizes, homeTypes, roomsOf } from './homePlan'
import type { HomeResult } from './homeRead'
import { homeFileTypes, MAX_MEDIA, openMedia, readHome, type HomeMedia } from './readHome'
import { Icon, type IconName } from './ui'

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))
export type StartOption = { label: string; icon: IconName; onClick: () => void }

/** The first thing people see: describe a home in one sentence, or drop in a plan or photos. The live 3D home behind it is what opens. */
export default function StartScreen({ sentence, onSentence, onOpen, onHome, options, onBack, initialFiles, blocked }: {
  sentence: HomeSentence; onSentence: (sentence: HomeSentence) => void; onOpen: () => void; onHome: (result: HomeResult) => void
  options: StartOption[]; onBack?: () => void; initialFiles?: File[]; blocked: boolean
}) {
  const [describing, setDescribing] = useState(false), [description, setDescription] = useState('')
  const [size, setSize] = useState(String(sentence.area))
  const [media, setMedia] = useState<HomeMedia[]>([]), [area, setArea] = useState('')
  const [dragging, setDragging] = useState(false), [error, setError] = useState(''), [opening, setOpening] = useState(false)
  const [progress, setProgress] = useState<{ stage: number; rooms: string[]; onDevice: boolean } | null>(null)
  const input = useRef<HTMLInputElement>(null), abort = useRef<AbortController | null>(null), alive = useRef(true)
  useEffect(() => setSize(String(sentence.area)), [sentence.area])
  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort() } }, [])

  const addFiles = async (files: File[]) => {
    if (!files.length || progress) return
    setOpening(true); setError('')
    const { media: added, problems } = await openMedia(files)
    if (!alive.current) return
    setOpening(false)
    setMedia((current) => { const all = [...current, ...added]; if (all.length > MAX_MEDIA) problems.push(`Only the first ${MAX_MEDIA} images are used.`); return all.slice(0, MAX_MEDIA) })
    if (problems.length) setError(problems.join(' '))
  }
  const latest = useRef(addFiles)
  latest.current = addFiles
  useEffect(() => { if (initialFiles?.length) void latest.current(initialFiles) }, [initialFiles])
  useEffect(() => {
    if (blocked) return
    const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'))
    const over = (event: DragEvent) => { if (hasFiles(event)) { event.preventDefault(); setDragging(true) } }
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false) }
    const drop = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); setDragging(false); void latest.current([...event.dataTransfer!.files]) }
    const paste = (event: ClipboardEvent) => { const files = [...event.clipboardData?.files ?? []]; if (files.length) { event.preventDefault(); void latest.current(files) } }
    window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop); window.addEventListener('paste', paste)
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); window.removeEventListener('paste', paste) }
  }, [blocked])

  const build = async (onDevice: boolean) => {
    const total = area.trim() ? Number(area.replace(',', '.')) : undefined
    if (total !== undefined && !(total >= 8 && total <= 1200)) { setError('Enter the total size in square metres, for example 82, or leave it empty.'); return }
    const controller = new AbortController()
    abort.current = controller; setError(''); setProgress({ stage: 0, rooms: [], onDevice })
    try {
      await wait(60)
      const result = await readHome(media, { area: total, name: 'My home', onDevice, signal: controller.signal })
      if (controller.signal.aborted) return
      setProgress({ stage: 1, rooms: roomsOf(result.project).map((room) => room.name), onDevice })
      await wait(900)
      if (!controller.signal.aborted) onHome(result)
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'This home could not be read.')
    } finally { if (abort.current === controller && alive.current) setProgress(null) }
  }
  const loadSample = async () => {
    setOpening(true); setError('')
    try { const response = await fetch('/samples/floor-plan.svg'); if (!response.ok) throw new Error(); await addFiles([new File([await response.blob()], 'Sample floor plan.svg', { type: 'image/svg+xml' })]); setArea('90') } catch { setError('The sample plan could not be loaded.'); setOpening(false) }
  }

  const limits = homeSizes[sentence.bedrooms]
  const patch = (value: Partial<HomeSentence>) => onSentence({ ...sentence, ...value })
  const commitSize = () => { const value = Math.round(Math.max(limits.min, Math.min(limits.max, Number(size) || sentence.area))); setSize(String(value)); if (value !== sentence.area) patch({ area: value }) }
  const chip = (label: string, value: string | number, choices: [string | number, string][], onChange: (value: string) => void): ReactNode => <span className="start-chip"><select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>{choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></span>
  const hasDrawing = media.some((item) => item.drawing)

  return <section className={`start ${media.length ? 'start-with-media' : ''}`} aria-label="Start your home" inert={blocked}>
    <header className="start-head">
      <a className="brand" href="/" aria-label="Formivo home"><span className="brand-mark"><span /><span /><span /><span /></span><strong>FORMIVO</strong></a>
      <nav>{onBack && <button type="button" className="ghost-button" onClick={onBack}>Back to my home</button>}<a className="ghost-button start-shops" href="/for-business">For shops</a><a className="ghost-button" href="/profile">My saved designs</a></nav>
    </header>
    {progress ? <div className="start-card" role="status" aria-label="Reading your home">
      <h1>{progress.stage ? 'Building your home' : `Reading your ${media.length === 1 ? hasDrawing ? 'floor plan' : 'photo' : `${media.length} images`}`}</h1>
      <ol className="start-steps"><li className="done"><Icon name="check" /> Images opened</li><li className={progress.stage ? 'done' : 'now'}>{progress.stage ? <Icon name="check" /> : <span className="start-spin" />} {progress.stage ? `Found ${progress.rooms.length} ${progress.rooms.length === 1 ? 'room' : 'rooms'}` : progress.onDevice ? 'Finding walls and doors on this device' : 'Finding rooms, doors and furniture'}</li><li className={progress.stage ? 'now' : ''}>{progress.stage ? <span className="start-spin" /> : <span className="start-dot" />} Rebuilding it in 3D</li></ol>
      <div className="start-thumbs">{media.slice(0, 7).map((item) => <img key={item.id} src={item.preview} alt="" />)}</div>
      {progress.rooms.length > 0 && <div className="start-found">{progress.rooms.map((name, i) => <span key={`${name}-${i}`}>{name}</span>)}</div>}
      <button type="button" className="secondary-button" onClick={() => { abort.current?.abort(); setProgress(null) }}>Cancel</button>
    </div> : <div className="start-body">
      <h1>{media.length ? 'Ready to rebuild your home' : 'See your home in 3D in under a minute'}</h1>
      {media.length ? <div className="start-media">
        <ul>{media.map((item) => <li key={item.id}><img src={item.preview} alt={item.name} /><button type="button" className="start-kind" aria-label={`${item.name}: ${item.drawing ? 'floor plan' : 'photo'}, change type`} onClick={() => setMedia((all) => all.map((other) => other.id === item.id ? { ...other, drawing: !other.drawing } : other))}>{item.drawing ? 'Floor plan' : 'Photo'}</button><button type="button" className="start-remove" aria-label={`Remove ${item.name}`} onClick={() => setMedia((all) => all.filter((other) => other.id !== item.id))}><Icon name="close" size={12} /></button></li>)}
          {media.length < MAX_MEDIA && <li><button type="button" className="start-more" onClick={() => input.current?.click()}><Icon name="plus" size={18} />Add more</button></li>}</ul>
        <label className="start-area">Total size, if you know it<span><input aria-label="Total home size in square metres" inputMode="decimal" value={area} onChange={(event) => setArea(event.target.value)} placeholder="82" /> m²</span></label>
        <div className="start-actions"><button type="button" className="start-go" onClick={() => void build(false)}>Build my home</button>{hasDrawing && <button type="button" className="ghost-button" onClick={() => void build(true)}>Read on this device only</button>}<button type="button" className="ghost-button" onClick={() => { setMedia([]); setError(''); setArea('') }}>Start over</button></div>
        <p className="start-note">“Build my home” sends these images to Google Vertex AI to recognise rooms and furniture. Formivo does not keep them. {hasDrawing ? 'Reading on this device works for clear plans and sends nothing.' : 'Avoid photos with people or documents.'}</p>
      </div> : <>
        <form onSubmit={(event) => { event.preventDefault(); if (Number(size) !== sentence.area) { commitSize(); return } onOpen() }}>
          {describing ? <label className="start-describe">Describe your home<input autoFocus aria-label="Describe your home" value={description} onChange={(event) => { setDescription(event.target.value); onSentence(parseHome(event.target.value, sentence)) }} placeholder="Three bedrooms, 95 m², dark and moody, empty" /><small>{homeTypes[sentence.bedrooms]} · {sentence.area} m² · {sentence.furnished ? 'furnished' : 'left empty'} · {homeStyles.find((style) => style.id === sentence.style)!.name}</small></label>
            : <p className="start-sentence">A {chip('Home type', sentence.bedrooms, homeTypes.map((name, i) => [i, name]), (value) => patch({ bedrooms: Number(value), area: homeSizes[Number(value)].start }))} of about <span className="start-chip start-size"><input aria-label="Home size in square metres" type="number" min={limits.min} max={limits.max} value={size} onChange={(event) => { setSize(event.target.value); const value = Number(event.target.value); if (Number.isInteger(value) && value >= limits.min && value <= limits.max) patch({ area: value }) }} onBlur={commitSize} />m²</span>, {chip('Furniture', sentence.furnished ? 'yes' : 'no', [['yes', 'furnished'], ['no', 'left empty']], (value) => patch({ furnished: value === 'yes' }))} in a {chip('Style', sentence.style, homeStyles.map((style) => [style.id, style.name]), (value) => patch({ style: value }))} style.</p>}
          <div className="start-actions"><button type="submit" className="start-go">Open my home <kbd>↵</kbd></button><button type="button" className="ghost-button" onClick={() => setDescribing(!describing)}>{describing ? 'Use the sentence' : 'Describe it'}</button></div>
        </form>
        <div className="start-own">
          <strong>Or rebuild your own place</strong><span>Drop in a floor plan, room photos or a short video.</span>
          <div className="start-actions"><button type="button" className="secondary-button" onClick={() => input.current?.click()} disabled={opening}><Icon name="upload" /> {opening ? 'Opening…' : 'Upload plan or photos'}</button><button type="button" className="ghost-button" disabled={opening} onClick={() => void loadSample()}>Try a sample plan</button></div>
        </div>
        <div className="start-options" role="group" aria-label="Other ways to start">{options.map((option) => <button key={option.label} type="button" onClick={option.onClick}><Icon name={option.icon} />{option.label}</button>)}</div>
      </>}
      {error && <p className="start-error" role="alert">{error}</p>}
    </div>}
    <input ref={input} className="visually-hidden" tabIndex={-1} aria-label="Floor plan, photos or video" type="file" multiple accept={homeFileTypes} onChange={(event) => { const files = [...event.target.files ?? []]; event.target.value = ''; void addFiles(files) }} />
    {dragging && <div className="start-drop"><strong>Drop your plan, photos or video</strong><span>One photo per room works well. A floor plan gives the best sizes.</span></div>}
  </section>
}
