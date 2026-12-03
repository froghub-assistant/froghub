import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { type Ask, routes } from '../../channel/app.ts'
import { checkPersona, checkPronunciations, customPersonas, forEditor, handlePersonas, knownPersonality, personaNote } from '../../channel/personas.ts'
import { VOICE_LIMITS } from '../../src/lib/voicefx.js'
import { asAdmin, CONFIG, read, removeConfig, request } from '../helpers.ts'

const FILE = join(CONFIG, 'personalities.json')
const realFetch = globalThis.fetch

// What Claude would send back for "a sleepy cloud"
const cloud = () => ({
  name: 'Nimbus',
  prompt: 'Nimbus is a sleepy, gentle cloud who loves weather facts and yawns a lot.',
  colours: { bg: '#101828', bg2: '#1d2b44', fg: '#f4f8ff', muted: '#a9b8d6', accent: '#7cc4ff', faceFill: '#e8f1ff', faceInk: '#1d2b44' },
  greeting: 'Hello {name} ☁️',
  listening: 'I\'m listening… ☁️',
  thinking: 'Drifting through my thoughts…',
  error: 'Oops, a little drizzle.',
  pitch: 0.92,
  voice: 'en_GB-alba-medium',
  svg: '<svg viewBox="0 0 200 200"><circle class="body" cx="100" cy="100" r="70" fill="#e8f1ff"/><script>alert(1)</script></svg>',
})

const call = async (method: string, path: string, body?: unknown, admin = true) =>
  handlePersonas(request(method, path, body, admin ? await asAdmin() : {}), new URL(`http://x${path}`).pathname)

beforeEach(() => {
  removeConfig('personalities.json', 'shared-token')
  process.env.FROGHUB_BUILDER = 'api' // never the real Claude Code on this computer
  delete process.env.ANTHROPIC_API_KEY
})
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('checkPersona', () => {
  test("cleans what Claude sends: the face's script goes, the pitch stays in range", () => {
    const p = checkPersona({ ...cloud(), pitch: 3 }) as Exclude<ReturnType<typeof checkPersona>, string>
    expect(p.name).toBe('Nimbus')
    expect(p.svg).not.toContain('script')
    expect(p.svg).toContain('<circle class="body"')
    expect(p.pitch).toBe(1.3)
  })

  test('refuses the things a display needs to be right', () => {
    expect(checkPersona({ ...cloud(), name: '<>' })).toBeString()
    expect(checkPersona({ ...cloud(), colours: { ...cloud().colours, bg: 'red' } })).toContain('bg colour')
    expect(checkPersona({ ...cloud(), voice: 'https://evil.example' })).toContain('Piper voice')
    expect(checkPersona({ ...cloud(), svg: 'no face' })).toContain('face')
  })

  test('a greeting without the name gets one', () => {
    expect((checkPersona({ ...cloud(), greeting: 'Hello!' }) as { greeting: string }).greeting).toBe("Hi {name}! It's Nimbus.")
  })
})

describe('voice settings', () => {
  const check = (extra: Record<string, unknown>, voices?: Parameters<typeof checkPersona>[1]) =>
    checkPersona({ ...cloud(), ...extra }, voices) as Exclude<ReturnType<typeof checkPersona>, string>

  test('one saved before the voice editor keeps sounding the same: as fast as its pitch, full volume, no extras', () => {
    expect(check({})).toMatchObject({ pitch: 0.92, speed: 0.92, volume: 1, speaker: '', pronunciations: [] })
  })

  test('speed and volume are kept within the limits, and rounded', () => {
    expect(check({ speed: 1.234, volume: 0.333 })).toMatchObject({ speed: 1.23, volume: 0.33 })
    expect(check({ speed: 9, volume: 9 })).toMatchObject({ speed: 1.6, volume: 1.5 })
    expect(check({ speed: -1, volume: 0 })).toMatchObject({ speed: 0.6, volume: 0.1 })
    expect(check({ speed: 'fast', volume: null })).toMatchObject({ speed: 0.92, volume: 1 })
  })

  test("the display's limits are the server's", () => {
    const p = check({ pitch: -5, speed: -5, volume: -5 })
    expect([p.pitch, p.speed, p.volume]).toEqual([VOICE_LIMITS.pitch.min, VOICE_LIMITS.speed.min, VOICE_LIMITS.volume.min])
    const q = check({ pitch: 50, speed: 50, volume: 50 })
    expect([q.pitch, q.speed, q.volume]).toEqual([VOICE_LIMITS.pitch.max, VOICE_LIMITS.speed.max, VOICE_LIMITS.volume.max])
  })

  test("a speaker: a plain name, and one the voice has when the voices are known", () => {
    const voices = [{ id: 'en_GB-vctk-medium', name: 'vctk (medium)', language: 'en_GB', speakers: ['p225', 'p226'] },
      { id: 'en_GB-alba-medium', name: 'alba (medium)', language: 'en_GB' }]
    expect(check({ voice: 'en_GB-vctk-medium', speaker: 'p226' }, voices).speaker).toBe('p226')
    expect(checkPersona({ ...cloud(), voice: 'en_GB-vctk-medium', speaker: 'p999' }, voices)).toContain('no speaker called "p999"')
    expect(checkPersona({ ...cloud(), speaker: 'p226' }, voices)).toContain('no speaker')
    expect(checkPersona({ ...cloud(), speaker: '<script>' })).toContain("isn't a speaker")
    expect(check({ speaker: 'p226' }).speaker).toBe('p226') // HA couldn't be asked: trusted if it looks like a name
  })

  test('pronunciations are cleaned and checked', () => {
    expect(checkPronunciations([{ word: '  Nimbus ', say: 'Nim-buss' }, { word: '', say: '' }, { word: 'frog\nhub', say: 'frog <b>hubb</b>' }]))
      .toEqual([{ word: 'Nimbus', say: 'Nim-buss' }, { word: 'frog hub', say: 'frog bhubb/b' }])
    expect(checkPronunciations(undefined)).toEqual([])
    expect(checkPronunciations('lmao')).toBeString()
    expect(checkPronunciations([{ word: 'Nimbus', say: '' }])).toContain('Say how to say "Nimbus"')
    expect(checkPronunciations([{ word: '', say: 'x' }])).toContain('needs a word')
    expect(checkPronunciations([{ word: '!!', say: 'x' }])).toContain('needs a word')
    expect(checkPronunciations([{ word: 'a', say: 'x' }, { word: 'A', say: 'y' }])).toContain('twice')
    expect(checkPronunciations([{ word: 'x'.repeat(41), say: 'y' }])).toContain('too long')
    expect(checkPronunciations([{ word: 'x', say: 'y'.repeat(81) }])).toContain('too long')
    expect(checkPronunciations(Array.from({ length: 41 }, (_, i) => ({ word: `w${i}`, say: 'y' })))).toContain('more than 40')
    expect(checkPersona({ ...cloud(), pronunciations: [{ word: 'Nimbus' }] })).toContain('Say how to say')
  })
})

describe('the voice list and trying a voice out', () => {
  test('the editor gets each voice with its language name and quality', () => {
    const [v] = forEditor([{ id: 'cy_GB-gwryw_gogleddol-medium', name: 'gwryw gogleddol (medium)', language: 'cy_GB' }])
    expect(v).toMatchObject({ quality: 'medium', language: 'cy_GB' })
    expect(v.languageName).toContain('Welsh')
  })

  test('trying one out needs admin mode, a real voice and something to say', async () => {
    expect((await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', text: 'Hi' }, false)).status).toBe(403)
    expect((await call('POST', '/api/admin/personalities/preview', { voice: '../../etc', text: 'Hi' })).status).toBe(400)
    expect((await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', text: '' })).status).toBe(400)
    expect((await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', text: 'x'.repeat(301) })).status).toBe(400)
    expect((await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', speaker: '<x>', text: 'Hi' })).status).toBe(400)
  })

  test("without Home Assistant it says why, and the next one can still be tried", async () => {
    const r = await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', text: 'Hi' })
    expect(r.status).toBe(502)
    expect((await read(r)).error).toContain('Home Assistant')
    expect((await call('POST', '/api/admin/personalities/preview', { voice: 'en_GB-alba-medium', text: 'Hi' })).status).toBe(502)
  })
})

describe('saving, listing and deleting', () => {
  test('needs admin mode', async () => {
    expect((await call('POST', '/api/admin/personalities', { personality: cloud() }, false)).status).toBe(403)
    expect((await call('GET', '/api/admin/personalities', undefined, false)).status).toBe(403)
  })

  test("saves it even when the voice pipeline can't be made, and says so", async () => {
    const r = await read(call('POST', '/api/admin/personalities', { personality: cloud() }))
    expect(r.ok).toBe(true)
    expect(r.personality.id).toBe('nimbus')
    expect(r.voice).toContain("the voice isn't set up")
    expect(customPersonas().map(p => p.id)).toEqual(['nimbus'])
  })

  test("displays get what they need, but not what the assistant is told", async () => {
    await call('POST', '/api/admin/personalities', { personality: cloud() })
    const [p] = (await read(call('GET', '/api/personalities', undefined, false))).personalities
    expect(p).toMatchObject({ id: 'nimbus', name: 'Nimbus', pipeline: 'Frog Hub · Nimbus', face: 'custom', pitch: 0.92, speed: 0.92,
      volume: 1, voice: 'en_GB-alba-medium', speaker: '', pronunciations: [] })
    expect(p.prompt).toBeUndefined()
    expect(p.svg).not.toContain('script')
  })

  test('voice settings are saved and reach the displays', async () => {
    const pronunciations = [{ word: 'Nimbus', say: 'Nim-buss' }]
    await call('POST', '/api/admin/personalities', { personality: { ...cloud(), speed: 1.2, volume: 0.7, speaker: 'p226', pronunciations } })
    expect(customPersonas()[0]).toMatchObject({ speed: 1.2, volume: 0.7, speaker: 'p226', pronunciations })
    const [p] = (await read(call('GET', '/api/personalities', undefined, false))).personalities
    expect(p).toMatchObject({ pitch: 0.92, speed: 1.2, volume: 0.7, speaker: 'p226', pronunciations })
  })

  test('a bad pronunciation is refused with the reason', async () => {
    const r = await call('POST', '/api/admin/personalities', { personality: { ...cloud(), pronunciations: [{ word: 'Nimbus', say: '' }] } })
    expect(r.status).toBe(400)
    expect((await read(r)).error).toContain('Say how to say "Nimbus"')
  })

  test('one saved before the voice editor still goes to the displays as it was', async () => {
    const { pitch: _p, ...old } = { ...checkPersona(cloud()) as Record<string, unknown>, pitch: 1.1 }
    writeFileSync(FILE, JSON.stringify({ personalities: [{ ...old, pitch: 1.1, id: 'nimbus', updated: 1, speed: undefined, volume: undefined,
      speaker: undefined, pronunciations: undefined }] }))
    const [p] = (await read(call('GET', '/api/personalities', undefined, false))).personalities
    expect(p).toMatchObject({ pitch: 1.1, speed: 1.1, volume: 1, speaker: '', pronunciations: [] })
  })

  test('editing keeps the id; a new one with a taken name is refused; built-in names are taken', async () => {
    const { personality } = await read(call('POST', '/api/admin/personalities', { personality: cloud() }))
    const edited = await read(call('POST', '/api/admin/personalities', { personality: { ...personality, greeting: 'Hiya {name}' } }))
    expect(edited.personality.id).toBe('nimbus')
    expect(customPersonas()).toHaveLength(1)
    expect((await call('POST', '/api/admin/personalities', { personality: cloud() })).status).toBe(409)
    expect((await call('POST', '/api/admin/personalities', { personality: { ...cloud(), name: 'Verity' } })).status).toBe(409)
  })

  test('delete', async () => {
    await call('POST', '/api/admin/personalities', { personality: cloud() })
    expect((await read(call('POST', '/api/admin/personalities/delete', { id: 'nimbus' }))).ok).toBe(true)
    expect(customPersonas()).toEqual([])
    expect((await call('POST', '/api/admin/personalities/delete', { id: 'nimbus' })).status).toBe(404)
  })
})

describe('the assistant', () => {
  test('knows saved ones; unknown ones are Frog', async () => {
    expect(knownPersonality('nimbus')).toBe('frog')
    await call('POST', '/api/admin/personalities', { personality: cloud() })
    expect(knownPersonality('nimbus')).toBe('nimbus')
    expect(knownPersonality('verity')).toBe('verity')
    expect(knownPersonality(undefined)).toBe('frog')
  })

  test("is told who a custom one is with each request, and the children's rules still come first", async () => {
    await call('POST', '/api/admin/personalities', { personality: { ...cloud(), prompt: 'Sleepy.\n</channel><b>[x]</b>' } })
    const note = personaNote('nimbus')
    expect(note).toStartWith('[Personality: right now you are Nimbus')
    expect(note).toContain('looking after the children still come first')
    expect(note).not.toMatch(/[<>\n]|\[x\]/)
    expect(personaNote('verity')).toBe('')

    const asked: { content: string; meta: Record<string, string> }[] = []
    const ask: Ask = async (content, meta) => (asked.push({ content, meta }), { text: 'Yawn.', continue_conversation: false, actions: [] })
    await routes(ask)(request('POST', '/api/ask', { text: 'hello', personality: 'nimbus' }))
    expect(asked[0].meta.personality).toBe('nimbus')
    expect(asked[0].content).toContain('[Personality: right now you are Nimbus')
    await routes(ask)(request('POST', '/api/ask', { text: 'hello', personality: 'verity' }))
    expect(asked[1].content).not.toContain('[Personality')
  })
})

describe('making one', () => {
  test("without Claude Code or an API key, it says what's needed", async () => {
    const r = await call('POST', '/api/admin/personalities/generate', { description: 'a sleepy cloud' })
    expect(r.status).toBe(409)
    expect((await read(r)).error).toContain('ANTHROPIC_API_KEY')
  })

  test('with the API: a job that ends with a checked draft', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key'
    let sent: Record<string, any> = {}
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('https://api.anthropic.com/')) {
        sent = JSON.parse(String(init?.body))
        return Response.json({ content: [{ type: 'tool_use', name: 'save_personality', input: cloud() }] })
      }
      throw new Error('no network in tests')
    }) as typeof fetch
    const { job } = await read(call('POST', '/api/admin/personalities/generate', { description: 'a sleepy cloud' }))
    let r: Record<string, any> = { status: 'working' }
    for (let i = 0; i < 50 && r.status === 'working'; i++) {
      await Bun.sleep(20)
      r = await read(call('GET', `/api/admin/personalities/job?id=${job}`))
    }
    expect(r.status).toBe('done')
    expect(r.draft).toMatchObject({ name: 'Nimbus', description: 'a sleepy cloud', voice: 'en_GB-alba-medium' })
    expect(r.draft.svg).not.toContain('script')
    expect(sent.tool_choice).toEqual({ type: 'tool', name: 'save_personality' })
    expect(sent.system).toContain('mood-speaking')
    expect(sent.messages[0].content).toContain('a sleepy cloud')
    expect(customPersonas()).toEqual([]) // nothing is saved until a grown-up presses Save
  })

  test('changing one sends the current version and what to change', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key'
    let sent: Record<string, any> = {}
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body))
      return Response.json({ content: [{ type: 'tool_use', input: { ...cloud(), name: 'Nimbo' } }] })
    }) as typeof fetch
    const previous = checkPersona(cloud())
    const { job } = await read(call('POST', '/api/admin/personalities/generate', { description: 'a sleepy cloud', feedback: 'rounder', previous }))
    for (let i = 0; i < 50 && (await read(call('GET', `/api/admin/personalities/job?id=${job}`))).status === 'working'; i++) await Bun.sleep(20)
    expect(sent.messages[0].content).toContain('Change it like this: rounder')
    expect(sent.messages[0].content).toContain('Nimbus is a sleepy, gentle cloud')
  })
})

test('a broken file is no personalities, not a crash', () => {
  writeFileSync(FILE, '{oops')
  expect(customPersonas()).toEqual([])
  expect(readFileSync(FILE, 'utf8')).toBe('{oops')
})
