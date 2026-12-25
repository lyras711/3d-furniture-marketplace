import { getToken } from 'firebase/app-check'
import { signInAnonymously } from 'firebase/auth'
import { auth, getAppCheck } from './firebase'
import { homeFromRead, normalizeHomeRead, readPlanOnDevice, type GrayImage, type HomeReadImage, type HomeResult } from './homeRead'
import { fileCanvas } from './planImport'

export type HomeMedia = { id: string; name: string; canvas: HTMLCanvasElement; preview: string; drawing: boolean }
export const MAX_MEDIA = 14
export const homeFileTypes = 'image/png,image/jpeg,image/webp,image/svg+xml,image/heic,application/pdf,video/mp4,video/quicktime,video/webm'

const grayscale = (canvas: HTMLCanvasElement): GrayImage => {
  const { data, width, height } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height), gray = new Uint8Array(width * height)
  for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114
  return { data: gray, width, height }
}
/** Drawings are mostly plain paper, or flat fills of one exact colour; photos are neither. */
function looksDrawn(canvas: HTMLCanvasElement) {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  let light = 0, flat = 0, count = 0
  for (let i = 0; i < data.length; i += 4 * 97) { count++; const max = Math.max(data[i], data[i + 1], data[i + 2]), min = Math.min(data[i], data[i + 1], data[i + 2]); if (max > 205 && max - min < 28) light++; if (i >= 12 && [0, 1, 2].every((c) => Math.abs(data[i + c] - data[i - 12 + c]) <= 1)) flat++ }
  return light / count > 0.5 || flat / count > 0.6
}
function toMedia(canvas: HTMLCanvasElement, name: string): HomeMedia {
  const scale = Math.min(1, 220 / Math.max(canvas.width, canvas.height)), small = document.createElement('canvas')
  small.width = Math.max(1, Math.round(canvas.width * scale)); small.height = Math.max(1, Math.round(canvas.height * scale))
  small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height)
  return { id: `${name}-${Math.random().toString(36).slice(2)}`, name, canvas, preview: small.toDataURL('image/jpeg', 0.8), drawing: looksDrawn(canvas) }
}
async function videoFrames(file: File, count = 6): Promise<HomeMedia[]> {
  if (file.size > 300 * 1024 * 1024) throw new Error('Choose a video smaller than 300 MB.')
  const video = document.createElement('video'), url = URL.createObjectURL(file)
  const event = (name: string) => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('This video could not be read. Try a few photos instead.')), 12000)
    video.addEventListener(name, () => { clearTimeout(timer); resolve() }, { once: true })
    video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('This video format is not supported here. Try a few photos instead.')) }, { once: true })
  })
  try {
    video.muted = true; video.playsInline = true; video.preload = 'auto'
    const loaded = event('loadeddata'); video.src = url; await loaded
    const frames: HomeMedia[] = [], scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
    for (let i = 0; i < count; i++) {
      const seeked = event('seeked'); video.currentTime = Math.max(0.01, video.duration * (i + 0.5) / count); await seeked
      const canvas = document.createElement('canvas'); canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale)
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
      frames.push({ ...toMedia(canvas, `${file.name} ${i + 1}`), drawing: false })
    }
    return frames
  } finally { video.removeAttribute('src'); URL.revokeObjectURL(url) }
}
/** Opens images, PDFs (first page) and videos (still frames) on the device. */
export async function openMedia(files: File[]): Promise<{ media: HomeMedia[]; problems: string[] }> {
  const media: HomeMedia[] = [], problems: string[] = []
  for (const file of files) {
    try {
      if (file.type.startsWith('video/')) media.push(...await videoFrames(file))
      else { const { canvas, pageCount } = await fileCanvas(file); media.push(toMedia(canvas, file.name)); if (pageCount > 1) problems.push(`Only the first page of ${file.name} is used.`) }
    } catch (reason) { problems.push(`${file.name}: ${reason instanceof Error && reason.name !== 'EncodingError' ? reason.message : 'this image could not be opened. Save it as JPG or PNG.'}`) }
  }
  return { media, problems }
}

function encode(media: HomeMedia): HomeReadImage {
  const limit = media.drawing ? 1800 : 1024, scale = Math.min(1, limit / Math.max(media.canvas.width, media.canvas.height)), canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(media.canvas.width * scale)); canvas.height = Math.max(1, Math.round(media.canvas.height * scale))
  canvas.getContext('2d')!.drawImage(media.canvas, 0, 0, canvas.width, canvas.height)
  return { data: canvas.toDataURL('image/jpeg', media.drawing ? 0.9 : 0.8).split(',')[1], mimeType: 'image/jpeg', width: canvas.width, height: canvas.height }
}
async function requestRead(media: HomeMedia[], area: number | undefined, signal?: AbortSignal) {
  const appCheck = getAppCheck()
  if (!auth || !appCheck) throw new Error('AI reading is not set up on this site.')
  const user = auth.currentUser || (await signInAnonymously(auth)).user
  const [idToken, appCheckToken] = await Promise.all([user.getIdToken(), getToken(appCheck).catch(() => { throw new Error('AI reading could not confirm this browser. Turn off ad or tracking blockers for this site, or try another browser.') })])
  const response = await fetch('/api/planner/read-home', { method: 'POST', signal, headers: { authorization: `Bearer ${idToken}`, 'x-firebase-appcheck': appCheckToken.token, 'content-type': 'application/json' }, body: JSON.stringify({ images: media.map(encode), ...(area ? { area } : {}) }) })
  const result = await response.json().catch(() => ({})) as { error?: string }
  if (!response.ok) throw new Error(result.error || `AI reading failed (${response.status}).`)
  return normalizeHomeRead(result, media.length)
}

/** Turns plans, photos and video frames into an editable home. Falls back to on-device plan reading when AI is unavailable. */
export async function readHome(media: HomeMedia[], options: { area?: number; name: string; onDevice?: boolean; signal?: AbortSignal }): Promise<HomeResult> {
  const drawing = media.find((item) => item.drawing)
  let failure = 'Reading on this device needs a floor plan drawing. Photos need AI.'
  if (!options.onDevice) {
    try {
      const read = await requestRead(media, options.area, options.signal), plan = media[read.planImage]
      return homeFromRead(read, plan ? { width: plan.canvas.width, height: plan.canvas.height } : { width: 1, height: 1 }, options.name, { area: options.area, ...(plan?.drawing ? { image: grayscale(plan.canvas) } : {}) })
    } catch (reason) {
      if (options.signal?.aborted) throw reason
      failure = reason instanceof Error ? reason.message : 'AI reading is unavailable.'
    }
  }
  if (!drawing) throw new Error(failure)
  try {
    const local = readPlanOnDevice(drawing.canvas.getContext('2d')!.getImageData(0, 0, drawing.canvas.width, drawing.canvas.height), options.name, options.area)
    return options.onDevice ? local : { ...local, warnings: [`${failure} The plan was read on this device instead.`, ...local.warnings] }
  } catch (reason) { throw new Error(options.onDevice ? reason instanceof Error ? reason.message : failure : `${failure} On this device: ${reason instanceof Error ? reason.message : 'the plan could not be read.'}`) }
}
