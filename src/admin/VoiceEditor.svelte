<script>
  // The voice part of the personality editor: any of the Piper server's voices (filtered by language and quality),
  // a speaker for voices with several, pitch, speed and volume, the personality's own pronunciations, and "Hear it",
  // which plays sample text with all of that before anything is saved. Displays play replies the same way
  // (voicefx.js and speech.js), so what you hear here is what they say.
  import { onDestroy } from 'svelte'
  import { apiAudio } from './api.svelte.js'
  import { SAY_AS, sayable } from '../lib/speech.js'
  import { VOICE_LIMITS, prepare, voiceSettings } from '../lib/voicefx.js'
  import { LoaderCircle, Play, Plus, RotateCcw, Search, Shuffle, Square, Undo2, X } from '@lucide/svelte'

  /** draft: the personality being edited; voices: from /api/admin/personalities/voices; saved: the saved version, if any */
  let { draft = $bindable(), voices = [], saved = null } = $props()

  const MAX_SAY_AS = 40
  const SAMPLE_MAX = 200
  const QUALITIES = [
    ['x_low', 'Lowest quality (quickest)'],
    ['low', 'Low quality (quick)'],
    ['medium', 'Medium quality'],
    ['high', 'High quality (slower to start)'],
  ]
  const qualityName = (q) => (QUALITIES.find(([id]) => id === q) || [q, q])[1]
  const languageOf = (id) => (/^([a-z]{2}_[A-Z]{2})-/.exec(id || '') || [])[1] || ''

  let language = $state(languageOf(draft.voice) || 'en_GB')
  let quality = $state('')
  let search = $state('')
  let sample = $state(defaultSample())
  let hearing = $state('') // '', 'loading' or 'playing'
  let error = $state('')
  let ctx = null
  let source = null

  function defaultSample() {
    const name = (draft && draft.name) || 'your new friend'
    return `Hello! I'm ${name}. What would you like to do today?`
  }

  const languages = $derived.by(() => {
    const seen = new Map()
    for (const v of voices) {
      const l = seen.get(v.language) || { id: v.language, name: v.languageName || v.language, count: 0 }
      l.count++
      seen.set(v.language, l)
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  })
  const shown = $derived.by(() => {
    const words = search.trim().toLowerCase()
    return voices.filter(
      (v) =>
        (!language || v.language === language) &&
        (!quality || v.quality === quality) &&
        (!words || `${v.name} ${v.id}`.toLowerCase().includes(words)),
    )
  })
  const chosen = $derived(voices.find((v) => v.id === draft.voice))
  const speakers = $derived((chosen && chosen.speakers) || [])
  const pretty = (v) => v.name.replace(/\s*\((x_low|low|medium|high)\)$/, '').replace(/(^|\s)\S/g, (c) => c.toUpperCase())
  const about = (v) =>
    [v.languageName || v.language, qualityName(v.quality), v.speakers ? `${v.speakers.length} speakers` : ''].filter(Boolean).join(' · ')

  function choose(v) {
    draft.voice = v.id
    draft.speaker = ''
    error = ''
  }

  function anotherSpeaker() {
    if (!speakers.length) return
    let next = draft.speaker
    while (speakers.length > 1 && next === draft.speaker) next = speakers[Math.floor(Math.random() * speakers.length)]
    draft.speaker = next
  }

  const fmtPitch = (n) => (n === 1 ? 'normal' : n < 1 ? `${Number(n).toFixed(2)} (deeper)` : `${Number(n).toFixed(2)} (higher)`)
  const fmtSpeed = (n) => (n === 1 ? 'normal' : `${Number(n).toFixed(2)}× (${n < 1 ? 'slower' : 'faster'})`)
  const fmtVolume = (n) => `${Math.round(n * 100)}%${n > 1 ? ' (boosted)' : ''}`

  function addWord() {
    if (draft.pronunciations.length >= MAX_SAY_AS) return
    draft.pronunciations = [...draft.pronunciations, { word: '', say: '' }]
  }
  function removeWord(i) {
    draft.pronunciations = draft.pronunciations.filter((_, j) => j !== i)
  }

  function backToSaved() {
    if (!saved) return
    for (const k of ['voice', 'speaker', 'pitch', 'speed', 'volume']) draft[k] = saved[k]
    draft.pronunciations = saved.pronunciations.map((r) => ({ ...r }))
    language = languageOf(draft.voice) || language
  }

  function stop() {
    if (source) {
      try {
        source.stop()
      } catch {
        // already stopped
      }
    }
    source = null
    hearing = ''
  }

  async function hear() {
    error = ''
    if (hearing === 'playing') return stop()
    const text = sample.trim()
    if (!text) return (error = 'Write something for it to say.')
    // The audio context is made (or woken) here, during the tap: browsers won't start one later without it
    if (!ctx) {
      const Context = window.AudioContext || window.webkitAudioContext
      ctx = new Context()
    }
    if (ctx.state === 'suspended') ctx.resume()
    hearing = 'loading'
    try {
      const data = await apiAudio('/api/admin/personalities/preview', {
        voice: draft.voice,
        speaker: draft.speaker,
        text: sayable(text, draft.pronunciations).slice(0, 300),
      })
      const decoded = await new Promise((ok, bad) => ctx.decodeAudioData(data, ok, bad))
      const { buffer, rate, gain } = prepare(ctx, decoded, voiceSettings(draft))
      const s = ctx.createBufferSource()
      s.buffer = buffer
      s.playbackRate.value = rate
      const g = ctx.createGain()
      g.gain.value = gain
      s.connect(g)
      g.connect(ctx.destination)
      s.onended = () => {
        if (source === s) stop()
      }
      source = s
      hearing = 'playing'
      s.start(0)
    } catch (err) {
      hearing = ''
      error = err.message || 'Could not play it.'
    }
  }

  onDestroy(() => {
    stop()
    if (ctx) ctx.close().catch(() => {})
  })
</script>

<div class="voice">
  <h3>Voice</h3>
  <div class="filters">
    <label>
      Language or accent
      <select bind:value={language}>
        <option value="">All languages ({voices.length})</option>
        {#each languages as l (l.id)}<option value={l.id}>{l.name} ({l.count})</option>{/each}
      </select>
    </label>
    <label>
      Quality
      <select bind:value={quality}>
        <option value="">Any quality</option>
        {#each QUALITIES as [id, name] (id)}<option value={id}>{name}</option>{/each}
      </select>
    </label>
    <label>
      Find a voice
      <span class="search"><Search size={16} /><input bind:value={search} placeholder="e.g. alba" maxlength="40" /></span>
    </label>
  </div>

  <div class="voices" role="listbox" aria-label="Voices">
    {#if !chosen}
      <button class="pick on" role="option" aria-selected="true"><b>{draft.voice}</b><span class="small muted">The voice this personality has now</span></button>
    {/if}
    {#each shown as v (v.id + v.language)}
      <button class="pick" class:on={v.id === draft.voice} role="option" aria-selected={v.id === draft.voice} onclick={() => choose(v)}>
        <b>{pretty(v)}</b><span class="small muted">{about(v)}</span>
      </button>
    {:else}
      <p class="muted small empty">No voices match: try another language or quality.</p>
    {/each}
  </div>
  {#if chosen}
    <p class="small muted">
      <b>{pretty(chosen)}</b> ({chosen.id}): {about(chosen)}. A voice nobody has used yet takes longer the first time, while the voice
      server downloads it.
    </p>
  {/if}

  {#if speakers.length}
    <div class="speaker">
      <label>
        Speaker ({speakers.length} to choose from)
        <select bind:value={draft.speaker}>
          <option value="">The first one ({speakers[0]})</option>
          {#each speakers as s (s)}<option value={s}>{s}</option>{/each}
        </select>
      </label>
      <button class="ghost" onclick={anotherSpeaker}><Shuffle size={16} /> Another one</button>
    </div>
  {/if}

  <div class="sliders">
    <div class="slider">
      <label>
        Pitch: {fmtPitch(draft.pitch)}
        <input type="range" min={VOICE_LIMITS.pitch.min} max={VOICE_LIMITS.pitch.max} step="0.01" bind:value={draft.pitch} />
      </label>
      <button class="link" disabled={draft.pitch === 1} onclick={() => (draft.pitch = 1)}>Reset</button>
    </div>
    <div class="slider">
      <label>
        Speed: {fmtSpeed(draft.speed)}
        <input type="range" min={VOICE_LIMITS.speed.min} max={VOICE_LIMITS.speed.max} step="0.01" bind:value={draft.speed} />
      </label>
      <button class="link" disabled={draft.speed === 1} onclick={() => (draft.speed = 1)}>Reset</button>
    </div>
    <div class="slider">
      <label>
        Volume: {fmtVolume(draft.volume)}
        <input type="range" min={VOICE_LIMITS.volume.min} max={VOICE_LIMITS.volume.max} step="0.05" bind:value={draft.volume} />
      </label>
      <button class="link" disabled={draft.volume === 1} onclick={() => (draft.volume = 1)}>Reset</button>
    </div>
  </div>
  <p class="small muted">
    Pitch and speed are separate: a deeper voice can still talk quickly. Volume goes with each display's own volume; past 100% the
    loudest bits are softened so it doesn't crackle.
  </p>

  <h3>Pronunciations</h3>
  <p class="small muted">
    Words this voice says wrongly, and how to spell them so it says them right (whole words, any capitals). Only for what it says: the
    screen still shows the real word.{#if SAY_AS.length}
      Every personality already says {#each SAY_AS as [w, s], i (w)}"{w}" as "{s}"{i < SAY_AS.length - 1 ? ', ' : ''}{/each}; a word here
      wins over those.{/if}
  </p>
  {#each draft.pronunciations as row, i (i)}
    <div class="say">
      <input aria-label="Word" maxlength="40" placeholder="Word, e.g. Nimbus" bind:value={row.word} />
      <span class="as">says</span>
      <input aria-label="Say it as" maxlength="80" placeholder="Like this, e.g. Nim-buss" bind:value={row.say} />
      <button class="ghost icon" onclick={() => removeWord(i)} aria-label="Remove {row.word || 'this word'}"><X size={16} /></button>
    </div>
  {/each}
  <div class="actions">
    <button class="ghost" disabled={draft.pronunciations.length >= MAX_SAY_AS} onclick={addWord}><Plus size={16} /> Add a word</button>
    {#if draft.pronunciations.length}
      <button class="ghost" onclick={() => (draft.pronunciations = [])}><X size={16} /> Remove them all</button>
    {/if}
  </div>
  {#if draft.pronunciations.length >= MAX_SAY_AS}<p class="small muted">That's the most one personality can have ({MAX_SAY_AS}).</p>{/if}

  <h3>Hear it</h3>
  <label>
    What it says
    <textarea rows="2" maxlength={SAMPLE_MAX} bind:value={sample}></textarea>
  </label>
  <div class="actions hear">
    <button class="primary" disabled={hearing === 'loading' || !draft.voice} onclick={hear}>
      {#if hearing === 'loading'}<LoaderCircle size={16} class="spin" /> Getting it…{:else if hearing === 'playing'}<Square size={16} /> Stop{:else}<Play size={16} /> Hear it{/if}
    </button>
    <button class="ghost" disabled={sample === defaultSample()} onclick={() => (sample = defaultSample())}><RotateCcw size={16} /> Reset the text</button>
    {#if saved}
      <button class="ghost" onclick={backToSaved}><Undo2 size={16} /> Back to the saved voice</button>
    {/if}
  </div>
  <p class="small muted">Plays here, on this device, with the settings above, before you save.</p>
  {#if error}<p class="error">{error}</p>{/if}
</div>

<style>
  h3 {
    margin: 18px 0 8px;
    font-size: 16px;
  }
  h3:first-child {
    margin-top: 4px;
  }
  .filters,
  .sliders {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 12px;
  }
  .search {
    display: flex;
    align-items: center;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding-left: 10px;
    background: rgba(255, 255, 255, 0.05);
  }
  .search input {
    border: 0;
    background: none;
  }
  .voices {
    max-height: 280px;
    overflow-y: auto;
    margin: 10px 0 6px;
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .pick {
    display: block;
    width: 100%;
    padding: 8px 12px;
    border: 0;
    border-top: 1px solid var(--line);
    background: none;
    color: var(--fg);
    font: inherit;
    text-align: left;
  }
  .pick:first-child {
    border-top: 0;
  }
  .pick b,
  .pick span {
    display: block;
  }
  .pick.on {
    background: rgba(91, 209, 107, 0.18);
    box-shadow: inset 4px 0 0 var(--accent);
  }
  .empty {
    margin: 0;
    padding: 12px;
  }
  .speaker {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    margin: 6px 0 4px;
  }
  .speaker label {
    flex: 1;
    min-width: 200px;
    margin: 0 10px 0 0;
  }
  .slider {
    display: flex;
    align-items: flex-end;
  }
  .slider label {
    flex: 1;
    margin-right: 10px;
  }
  .slider input {
    padding: 0;
  }
  .slider .link {
    margin-bottom: 4px;
  }
  .link:disabled {
    opacity: 0.4;
    text-decoration: none;
  }
  .say {
    display: flex;
    align-items: center;
    margin-bottom: 8px;
  }
  .say input {
    flex: 1;
    min-width: 0;
  }
  .say .as {
    margin: 0 8px;
    color: var(--muted);
    font-size: 14px;
  }
  .say .icon {
    margin-left: 8px;
    padding: 8px 10px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
  }
  .actions > * {
    margin: 0 8px 8px 0;
  }
  .hear {
    margin-top: 10px;
  }
  .primary,
  .ghost {
    display: inline-flex;
    align-items: center;
  }
  .primary > :global(.lucide),
  .ghost > :global(.lucide),
  .search > :global(.lucide) {
    margin-right: 6px;
  }
  .small {
    font-size: 13px;
  }
</style>
