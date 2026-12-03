/**
 * The Home Assistant side of custom personalities (personas.ts): each one gets its own voice pipeline,
 * "Frog Hub · <Name>", copied from an existing Frog Hub pipeline (same wake word and speech-to-text) with the Piper
 * voice the personality was given. Uses the shared HA token (store.ts), which must belong to an HA admin to change
 * pipelines; without one, the personality still works with the default pipeline's voice.
 */
import { instance } from './instance.ts'
import { sharedSettings, sharedToken } from './store.ts'

const TIMEOUT = 15_000
const PREVIEW_TIMEOUT = 90_000 // a new voice is downloaded the first time it speaks
const PREFIX = 'Frog Hub · '

export type Voice = { id: string; name: string; language: string; speakers?: string[] }
type Pipeline = Record<string, unknown> & { id: string; name: string }
type Call = (msg: Record<string, unknown>) => Promise<any>

const haBase = () => String(sharedSettings().haUrl || instance.haUrl || '').replace(/\/+$/, '')

/** Runs `work` with a call function on HA's websocket, then closes it. Throws a sentence a grown-up can act on. */
async function withHomeAssistant<T>(work: (call: Call) => Promise<T>): Promise<T> {
  const base = haBase()
  const token = sharedToken()
  if (!base || !token) throw new Error('Frog Hub has no Home Assistant token to make the voice with (save one from admin mode on a display).')
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/websocket')
  let id = 0
  const waiting = new Map<number, (m: any) => void>()
  try {
    await within(new Promise<void>((ready, fail) => {
      ws.onmessage = ev => {
        const m = JSON.parse(String(ev.data))
        if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }))
        else if (m.type === 'auth_ok') ready()
        else if (m.type === 'auth_invalid') fail(new Error('Home Assistant said the token is invalid.'))
        else if (m.type === 'result') (waiting.get(m.id)?.(m), waiting.delete(m.id))
      }
      ws.onerror = () => fail(new Error(`Couldn't connect to Home Assistant at ${base}.`))
      ws.onclose = () => fail(new Error('Home Assistant closed the connection.'))
    }), "Home Assistant didn't answer.")
    const call: Call = msg => within(new Promise<any>(done => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ ...msg, id }))
    }), `Home Assistant didn't answer ${String(msg.type)}.`)
    return await work(call)
  } finally {
    ws.close()
  }
}

/** The pipeline to copy: Frog's if there is one, else any Frog Hub one, else HA's preferred one. */
async function template(call: Call): Promise<{ all: Pipeline[]; base: Pipeline }> {
  const r = (await call({ type: 'assist_pipeline/pipeline/list' })).result ?? {}
  const all: Pipeline[] = r.pipelines ?? []
  const base = all.find(p => p.name === `${PREFIX}Frog`) ?? all.find(p => p.name.startsWith(PREFIX)) ??
    all.find(p => p.id === r.preferred_pipeline) ?? all[0]
  if (!base) throw new Error('Home Assistant has no voice pipelines to copy yet (run Frog Hub setup first).')
  return { all, base }
}

/** Every voice of the TTS engine the Frog Hub pipelines use, in every language it has, with the speakers of the
 * voices that have several. */
export async function listVoices(): Promise<Voice[]> {
  return withHomeAssistant(async call => {
    const { base } = await template(call)
    const engine = String(base.tts_engine ?? '')
    const wyoming = await wyomingVoices(call, engine).catch(() => [])
    if (wyoming.length) return wyoming
    // Not a Wyoming engine (or not an admin token): HA's own list, which has no speakers
    const languages: string[] = (await call({ type: 'tts/engine/get', engine_id: engine })).result?.provider?.supported_languages ??
      ['en_GB', 'en_US']
    const voices: Voice[] = []
    for (const language of languages.slice(0, 100)) {
      const r = await call({ type: 'tts/engine/voices', engine_id: engine, language })
      for (const v of r.result?.voices ?? []) voices.push({ id: String(v.voice_id), name: String(v.name), language })
    }
    return voices
  })
}

/** The voices of the Wyoming service (Piper) behind a TTS entity, from wyoming/info (HA admins only), which unlike
 * tts/engine/voices has each voice's speakers. */
async function wyomingVoices(call: Call, engine: string): Promise<Voice[]> {
  const entry = (await call({ type: 'config/entity_registry/get', entity_id: engine })).result?.config_entry_id
  const service = entry && (await call({ type: 'wyoming/info' })).result?.info?.[entry]
  const voices: Voice[] = []
  for (const program of service?.tts ?? []) {
    if (!program.installed) continue
    for (const v of program.voices ?? []) {
      if (!v.installed || typeof v.name !== 'string') continue
      const speakers = (v.speakers ?? []).map((s: { name: unknown }) => String(s.name))
      for (const language of v.languages ?? [])
        voices.push({ id: v.name, name: String(v.description || v.name), language: String(language), ...(speakers.length > 1 ? { speakers } : {}) })
    }
  }
  return voices
}

/** `message` said by `voice` (and `speaker`), through the Frog Hub pipelines' TTS engine, for the voice editor to play
 * before anything is saved: HA's TTS media source, which takes the voice and speaker as options. A voice that's never
 * been used is downloaded by the Piper server first, which can take a while. */
export async function previewSpeech(voice: string, speaker: string, message: string): Promise<{ audio: ArrayBuffer; type: string }> {
  const url = await withHomeAssistant(async call => {
    const { base } = await template(call)
    if (!base.tts_engine) throw new Error("The Frog Hub voice pipelines have no text-to-speech engine.")
    const language = /^([a-z]{2}_[A-Z]{2})-/.exec(voice)?.[1] ?? String(base.tts_language ?? 'en_GB')
    const options = { voice, ...(speaker ? { speaker } : {}) }
    const id = `media-source://tts/${String(base.tts_engine)}?message=${encodeURIComponent(message)}` +
      `&language=${encodeURIComponent(language)}&tts_options=${encodeURIComponent(JSON.stringify(options))}`
    const r = await call({ type: 'media_source/resolve_media', media_content_id: id })
    if (!r.success || !r.result?.url) throw new Error(`Home Assistant wouldn't make the speech: ${String(r.error?.message ?? 'no address for it')}`)
    return String(r.result.url)
  })
  const r = await fetch(new URL(url, haBase() + '/'), { signal: AbortSignal.timeout(PREVIEW_TIMEOUT) }).catch(err => {
    throw new Error(err?.name === 'TimeoutError' ? 'The voice took too long (a new voice is downloaded first: try again in a minute).' :
      `Couldn't fetch the speech from Home Assistant: ${(err as Error).message}`)
  })
  if (!r.ok) throw new Error(`Home Assistant couldn't make the speech (${r.status}): is the voice server running?`)
  const audio = await r.arrayBuffer()
  if (audio.byteLength < 100) throw new Error('The voice came back silent.')
  return { audio, type: r.headers.get('content-type') || 'audio/wav' }
}

/** Makes (or updates) "Frog Hub · <name>" with `voice`. Returns what happened, for the admin page. */
export async function savePipeline(name: string, voice: string, previousName?: string): Promise<string> {
  const pipelineName = PREFIX + name
  return withHomeAssistant(async call => {
    const { all, base } = await template(call)
    const language = /^([a-z]{2}_[A-Z]{2})-/.exec(voice)?.[1] ?? String(base.tts_language ?? 'en_GB')
    const fields: Record<string, unknown> = {}
    for (const k of ['language', 'conversation_engine', 'conversation_language', 'stt_engine', 'stt_language', 'tts_engine',
      'wake_word_entity', 'wake_word_id', 'prefer_local_intents']) if (k in base) fields[k] = base[k]
    Object.assign(fields, { name: pipelineName, tts_language: language, tts_voice: voice })
    const same = all.find(p => p.name === pipelineName) ?? (previousName ? all.find(p => p.name === PREFIX + previousName) : undefined)
    const r = same
      ? await call({ type: 'assist_pipeline/pipeline/update', pipeline_id: same.id, ...fields })
      : await call({ type: 'assist_pipeline/pipeline/create', ...fields })
    if (!r.success) {
      const why = String(r.error?.message ?? r.error?.code ?? 'unknown error')
      throw new Error(/unauthori[sz]ed|admin/i.test(why)
        ? "Home Assistant wouldn't let Frog Hub's token change pipelines (it needs to belong to an HA admin)."
        : `Home Assistant wouldn't make the pipeline: ${why}`)
    }
    return `${same ? 'Updated' : 'Made'} the "${pipelineName}" voice pipeline in Home Assistant.`
  })
}

/** Removes "Frog Hub · <name>" if it's there. Never touches the four built-in ones. */
export async function deletePipeline(name: string): Promise<void> {
  if (['Frog', 'Verity', 'Falsity', 'Lovity'].includes(name)) return
  await withHomeAssistant(async call => {
    const { all } = await template(call)
    const same = all.find(p => p.name === PREFIX + name)
    if (same) await call({ type: 'assist_pipeline/pipeline/delete', pipeline_id: same.id })
  })
}

/** The promise, or a rejection with `why` after the time limit. */
function within<T>(promise: Promise<T>, why: string): Promise<T> {
  let timer: Timer | undefined
  return Promise.race([promise, new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(why)), TIMEOUT) })])
    .finally(() => clearTimeout(timer))
}
