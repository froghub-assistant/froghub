<script>
  import { onMount, untrack } from 'svelte'
  import Face from './lib/Face.svelte'
  import Settings from './lib/Settings.svelte'
  import PinPad from './lib/PinPad.svelte'
  import Onboarding from './lib/Onboarding.svelte'
  import Tiles from './lib/Tiles.svelte'
  import MusicSearch from './lib/MusicSearch.svelte'
  import NowPlaying from './lib/NowPlaying.svelte'
  import Screensaver from './lib/Screensaver.svelte'
  import { cleanSaver, fromApp, shouldShow } from './lib/screensaver.js'
  import { HomeAssistant } from './lib/ha.js'
  import { currentPersonality, refreshCustoms } from './lib/customs.svelte.js'
  import { settings, saveSettings, pullShared } from './lib/settings.svelte.js'
  import { house } from './lib/house.svelte.js'
  import { alarm, startAlarms, finish as finishAlarm } from './lib/alarms.svelte.js'
  import { voice, startVoice, startTextOnly, stopVoice, setPersonality, tapToTalk, askText, clearConversation, sayUnasked, setMicMuted, setVolume } from './lib/assist.svelte.js'
  import { startAnnouncements, otherDisplays, sendMessage } from './lib/announce.js'
  import { player, playAudio, stopAudio, setAudioVolume, duck } from './lib/player.svelte.js'
  import { music, startMusic, stopMusic, unlockMusic, duckMusic, stopMusicPlaying } from './lib/music.svelte.js'
  import Icon from './lib/Icon.svelte'
  import { icons as I } from './lib/icons.js'

  const WEATHER = {
    'clear-night': '🌙', cloudy: '☁️', fog: '🌫️', hail: '🌨️', lightning: '🌩️', 'lightning-rainy': '⛈️',
    partlycloudy: '⛅', pouring: '🌧️', rainy: '🌦️', snowy: '❄️', 'snowy-rainy': '🌨️', sunny: '☀️',
    windy: '💨', 'windy-variant': '💨', exceptional: '⚠️',
  }
  const TILE_DOMAINS = ['light', 'switch', 'fan', 'media_player']
  const MUSIC_PLATFORMS = ['music_assistant', 'alexa_devices'] // media players play_music can play a song on by name
  const DEMO = import.meta.env.MODE === 'demo' // the try-it-in-a-browser demo (src/demo/): no microphone

  let ha = null
  let states = $state({})
  let areas = $state([])
  let areaEntities = $state([])
  let entityDevice = {} // entity_id -> device_id, for actions that address a device (Alexa text commands)
  let entityPlatform = {} // entity_id -> its integration, e.g. music_assistant: how play_music reaches it
  let maEntry = $state('') // Music Assistant's config entry in HA, for searching it (MusicSearch)
  let maPlayers = $state([]) // its speakers this display may use: { id, device, inRoom }
  let connection = $state('connecting') // connecting | ok | error | none (no Home Assistant set up)
  let connectionError = $state('')
  let needsTap = $state(false)
  // A new display gets the welcome; ?welcome shows it again to try it out.
  const setUp = () => settings.setUp || Boolean(settings.token)
  let showOnboarding = $state(!setUp() || new URLSearchParams(location.search).has('welcome'))
  let showSettings = $state(false)
  let showPin = $state(false)
  let adminToken = $state(null) // set while admin mode is unlocked (checked on the server)
  let now = $state(new Date())
  let typing = $state(false) // the keyboard box is open
  let typed = $state('')
  let messaging = $state(false) // the megaphone's message box is open
  let message = $state('')
  let messageTo = $state('') // a display id, or '' for all of them
  let messageTargets = $state([])
  let messageNote = $state('')

  let p = $derived(currentPersonality(settings.personality))
  // This display, as the other displays see it (for messages): its own name, or its room's.
  let areaName = $derived((areas.find((a) => a.area_id === settings.area) || {}).name || '')
  let me = $derived({
    id: settings.deviceId,
    name: settings.deviceName || areaName || 'Frog Hub',
    area: settings.area,
    areaName,
    who: settings.name,
    personality: settings.personality,
    micMuted: settings.micMuted,
    volume: settings.volume,
    ready: setUp() && !showOnboarding, // the welcome finished
  })
  let showVolume = $state(false) // the speaker button's slider
  let showMusic = $state(false) // MusicSearch
  let showPlaying = $state(false) // NowPlaying, from the now-playing pill

  $effect(() => (setVolume(settings.volume), setAudioVolume(settings.volume)))
  $effect(() => duck(busy))
  $effect(() => duckMusic(busy))
  // A Music Assistant speaker named after this display, once it's set up (again when the name changes)
  let speakerName = $derived(house.musicAssistant && settings.maSpeaker && me.ready ? me.name : '')
  $effect(() => {
    if (!speakerName) return
    const name = speakerName
    untrack(() => startMusic(name).catch(() => {})) // it reads and sets music's own state, which mustn't restart it
    return () => untrack(stopMusic)
  })

  // Where MusicSearch can play: this display's own speaker first, then the Music Assistant speakers in its room
  let musicPlayers = $derived(
    maPlayers
      .map((pl) => ({ ...pl, here: !!speakerName && pl.device.toLowerCase() === speakerName.toLowerCase() }))
      .filter((pl) => (pl.here || pl.inRoom) && states[pl.id] && states[pl.id].state !== 'unavailable')
      .sort((a, b) => b.here - a.here)
      .map((pl) => ({ id: pl.id, here: pl.here, name: states[pl.id].attributes.friendly_name || pl.id })),
  )

  let herePlayer = $derived(musicPlayers.find((pl) => pl.here)) // this display's own Music Assistant speaker

  // The microphone button: the microphone off (or on again), kept across restarts
  function toggleMic() {
    settings.micMuted = !settings.micMuted
    saveSettings()
    setMicMuted(settings.micMuted)
  }
  // The house's time zone from the server: a tablet's own can be wrong (e.g. stuck on GMT on a debloated Fire).
  let TZ = $derived(house.timeZone)
  let hour = $derived(Number(now.toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ }).slice(0, 2)) % 24)
  // After goodnight (sleepUntil), it's night until the morning, or until someone talks to it.
  let sleepUntil = $state(loadSleep())
  let wokeAt = $state(0) // good morning ended night mode early (for three hours, so it's well past nightEnd)
  let night = $derived(
    now < sleepUntil || (now - wokeAt > 3 * 3600000 && (settings.nightStart > settings.nightEnd
      ? hour >= settings.nightStart || hour < settings.nightEnd
      : hour >= settings.nightStart && hour < settings.nightEnd)),
  )
  let weather = $derived(Object.values(states).find((s) => s.entity_id.startsWith('weather.')))
  let calendars = $derived(
    Object.values(states)
      .filter((s) => s.entity_id.startsWith('calendar.'))
      .map((s) => ({ id: s.entity_id, name: s.attributes.friendly_name || s.entity_id })),
  )
  let partOfDay = $derived(hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening')
  let busy = $derived(['listening', 'thinking', 'speaking'].includes(voice.status))
  // Its moods: tired at bedtime, sad when it can't hear or nobody's talked to it for ages, otherwise happy.
  const LONELY_MS = 3 * 60 * 60 * 1000
  let lastTalked = $state(Date.now())
  $effect(() => {
    if (busy) lastTalked = Date.now()
  })
  const forcedFeeling = new URLSearchParams(location.search).get('feeling') // ?feeling=sad to preview a mood
  let feeling = $derived(
    forcedFeeling || night ? forcedFeeling || 'tired' : voice.status === 'error' || now - lastTalked > LONELY_MS ? 'sad' : 'happy',
  )
  let caption = $derived(
    voice.status === 'listening' ? p.listening
    : voice.status === 'thinking' ? p.thinking
    : voice.status === 'error' ? p.error
    : '',
  )

  // The screensaver (Screensaver.svelte, screensaver.js): after a few idle minutes, unless something's going on. Inside
  // the Android app its settings are the app's own (the five-tap dialog), if the app is new enough to have them.
  const appSaver = () => {
    try {
      const app = window.FrogHubApp
      return app && typeof app.getScreensaverSettings === 'function' ? fromApp(app.getScreensaverSettings()) : null
    } catch {
      return null
    }
  }
  let fromTheApp = $state(appSaver())
  let saver = $derived(fromTheApp || cleanSaver(settings))
  let lastActive = $state(Date.now())
  const stillHere = () => (lastActive = Date.now())
  let saverBlocked = $derived(
    busy || !!alarm.ringing || needsTap || showSettings || showPin || showOnboarding || showMusic || showPlaying
      || typing || messaging || cardFull || !!goodnight,
  )
  $effect(() => {
    if (saverBlocked) lastActive = now.getTime() // counts from when whatever it was has finished
  })
  let saverShown = $derived(
    !DEMO && shouldShow({
      s: saver, idleMs: now - lastActive, blocked: saverBlocked,
      minuteOfDay: saver.saverOn && saver.saverHours ? houseClock(now).minutes : 0, // only worked out when it matters
      screenOffMinutes: (fromTheApp && fromTheApp.screenOffMinutes) || 0,
    }),
  )
  // It stays a moment after waking, fading, so the rest of the waking tap lands on it rather than a button underneath
  let saverLeaving = $state(false)
  let saverWas = false
  $effect(() => {
    const shown = saverShown
    if (saverWas && !shown) {
      saverLeaving = true
      const t = setTimeout(() => (saverLeaving = false), 600)
      saverWas = shown
      return () => clearTimeout(t)
    }
    saverWas = shown
    if (shown) saverLeaving = false
  })
  // In the app, dim the backlight itself while it's on, and put it back when it goes
  let appDims = $derived(!!window.FrogHubApp && typeof window.FrogHubApp.dimScreen === 'function')
  $effect(() => {
    if (!saverShown || !saver.saverDim || !appDims) return
    window.FrogHubApp.dimScreen(true)
    return () => window.FrogHubApp.dimScreen(false)
  })

  $effect(() => {
    // The voice loop uses the personality's pipeline (voice) and pitch.
    setPersonality(p)
    document.title = `${p.name} · Frog Hub`
  })

  async function connect() {
    if (ha) {
      ha.onclose = null
      ha.close()
      ha = null
    }
    if (!settings.token) {
      // No Home Assistant: no voice, room buttons or weather, but typed questions, alarms and messages still work
      connection = 'none'
      states = {}
      areas = []
      areaEntities = []
      if (setUp()) startTextOnly(voiceOptions())
      return
    }
    connection = 'connecting'
    ha = new HomeAssistant(settings.haUrl, settings.token)
    ha.onclose = () => {
      connection = 'error'
      connectionError = 'Lost connection to Home Assistant, retrying…'
      stopVoice()
      setTimeout(connect, 5000)
    }
    try {
      await ha.connect()
      const list = await ha.call({ type: 'get_states' })
      states = Object.fromEntries(list.map((s) => [s.entity_id, s]))
      ha.subscribe({ type: 'subscribe_events', event_type: 'state_changed' }, (event) => {
        const { entity_id, new_state } = event.data
        if (new_state) states[entity_id] = new_state
        else delete states[entity_id]
      })
      await loadAreas()
      connection = 'ok'
      await beginVoice()
    } catch (err) {
      connection = 'error'
      connectionError = err.message
    }
  }

  async function loadAreas() {
    const [areaList, devices, entities] = await Promise.all([
      ha.call({ type: 'config/area_registry/list' }),
      ha.call({ type: 'config/device_registry/list' }),
      ha.call({ type: 'config/entity_registry/list' }),
    ])
    areas = areaList
    const deviceArea = Object.fromEntries(devices.map((d) => [d.id, d.area_id]))
    entityDevice = Object.fromEntries(entities.map((e) => [e.entity_id, e.device_id]))
    entityPlatform = Object.fromEntries(entities.map((e) => [e.entity_id, e.platform]))
    const deviceName = Object.fromEntries(devices.map((d) => [d.id, d.name_by_user || d.name || '']))
    const ma = entities.filter((e) => e.platform === 'music_assistant' && !e.disabled_by)
    maEntry = (ma.find((e) => e.config_entry_id) || {}).config_entry_id || ''
    maPlayers = ma
      .filter((e) => e.entity_id.startsWith('media_player.'))
      .map((e) => ({
        id: e.entity_id,
        device: deviceName[e.device_id] || '',
        inRoom: !!settings.area && (e.area_id || deviceArea[e.device_id]) === settings.area,
      }))
    areaEntities = entities
      .filter((e) => !e.hidden_by && !e.disabled_by && !e.entity_category && TILE_DOMAINS.includes(e.entity_id.split('.')[0]))
      .filter((e) => settings.area && (e.area_id || deviceArea[e.device_id]) === settings.area)
      .map((e) => e.entity_id)
      .slice(0, 8)
  }

  function voiceOptions() {
    return {
      personality: p,
      muted: settings.micMuted,
      getContext: () => ({
        adminToken,
        device: settings.deviceId,
        personalityId: settings.personality,
        speaker: settings.name,
        devices: areaEntities
          .filter((id) => states[id])
          .map((id) => ({
            id, name: states[id].attributes.friendly_name || id, state: states[id].state,
            ...(MUSIC_PLATFORMS.includes(entityPlatform[id]) ? { music: true } : {}),
          })),
      }),
      onActions: runActions,
      onDisplay: showCard,
      quickCommand,
    }
  }

  async function beginVoice() {
    try {
      await startVoice(ha, voiceOptions())
      needsTap = voice.status === 'off'
    } catch (err) {
      // Usually autoplay/mic rules wanting a tap first, or the mic permission being refused.
      needsTap = true
      voice.error = err.message
    }
  }

  // Room actions from the assistant: only ever for the devices in the chosen room.
  function runActions(actions) {
    for (const a of actions) {
      if (!areaEntities.includes(a.entity_id)) continue
      const domain = a.entity_id.split('.')[0]
      const value = Math.max(0, Math.min(100, Number(a.value) || 0))
      if (['turn_on', 'turn_off', 'toggle'].includes(a.service)) {
        ha.callService('homeassistant', a.service, { entity_id: a.entity_id })
      } else if (a.service === 'brightness' && domain === 'light') {
        ha.callService('light', 'turn_on', { entity_id: a.entity_id, brightness_pct: value })
      } else if (domain === 'media_player' && ['media_play_pause', 'media_next_track'].includes(a.service)) {
        ha.callService('media_player', a.service, { entity_id: a.entity_id })
      } else if (a.service === 'play_music' && domain === 'media_player' && a.query) {
        playMusic(a.entity_id, a.query, a.media_type)
      } else if (a.service === 'volume' && domain === 'media_player') {
        ha.callService('media_player', 'volume_set', { entity_id: a.entity_id, volume_level: value / 100 })
      }
    }
  }

  // Common room commands, handled here in a few milliseconds instead of asking the assistant. Only ever touches
  // this room's devices; returns the spoken reply, or null to let the assistant deal with it.
  function quickCommand(heard) {
    const t = heard.toLowerCase().replace(/[.,!?]/g, '').replace(/\bplease\b/g, '')
      .replace(/^\s*(hey |ok |okay )?(verity|falsity|lovity|frog)\s+/, '').replace(/\s+/g, ' ').trim()
    const room = areaEntities.filter((id) => states[id])
    const name = (id) => states[id].attributes.friendly_name || id
    const echo = room.find((id) => id.startsWith('media_player.'))
    const playing = echo && states[echo].state === 'playing'

    let m
    // "play <song>" goes to the assistant on purpose: it fixes Whisper's misheard names first.
    if (echo && /^(play|resume|unpause|carry on)( the)?( music| song)?$/.test(t)) {
      if (playing) return null
      ha.callService('media_player', 'media_play_pause', { entity_id: echo })
      return 'Playing!'
    }
    if (echo && /^(pause|stop)( the)?( music| song)?$/.test(t)) {
      if (!playing) return null
      ha.callService('media_player', 'media_play_pause', { entity_id: echo })
      return 'Paused!'
    }
    if (echo && /^(next|skip)( the)?( song| track| one)?$/.test(t)) {
      ha.callService('media_player', 'media_next_track', { entity_id: echo })
      return 'Skipping!'
    }
    if (echo && (m = t.match(/^(?:set )?(?:the )?volume (?:to )?(\d{1,3})(?: percent)?$/))) {
      ha.callService('media_player', 'volume_set', { entity_id: echo, volume_level: Math.min(100, Number(m[1])) / 100 })
      return `Volume ${Math.min(100, Number(m[1]))}!`
    }

    // "turn on the lamp", "switch the light off", "lamp off"
    const on =t.match(/^(?:turn|switch) (on|off) (?:the |my )?(.+)$/)
    const after = t.match(/^(?:turn |switch )?(?:the |my )?(.+) (on|off)$/)
    const [state, target] = on ? [on[1], on[2]] : after ? [after[2], after[1]] : []
    if (!state) return null
    const switchable = room.filter((id) => /^(light|switch|fan)\./.test(id))
    // "the lights" means every light in the room: only quick with one of them (else "Fairy lights" would match alone)
    const lights = switchable.filter((id) => id.startsWith('light.'))
    const only = lights.length === 1 ? lights[0] : null
    const match = /^(lights|lamps)$/.test(target) ? only
      : switchable.find((id) => name(id).toLowerCase().includes(target)) || (/^(light|lamp)$/.test(target) ? only : null)
    if (!match) return null
    ha.callService('homeassistant', state === 'on' ? 'turn_on' : 'turn_off', { entity_id: match })
    return `${name(match)} ${state}!`
  }

  // Music by name. A Music Assistant player searches its providers (SoundCloud, Spotify, local files...) for the best
  // match. Echos play by voice command, so that works without Spotify Premium; the Echo is addressed by its device.
  // mediaType (optional, from the assistant): playlist, album, artist, radio or track, so "my Chill playlist" finds the
  // playlist called Chill rather than a song with that name
  async function playMusic(entityId, query, mediaType) {
    try {
      const platform = entityPlatform[entityId]
      if (platform === 'music_assistant') {
        await ha.callService('music_assistant', 'play_media', {
          entity_id: entityId,
          media_id: query,
          ...(mediaType ? { media_type: mediaType } : {}),
          enqueue: 'replace',
        })
        return
      }
      if (platform && platform !== 'alexa_devices') throw new Error(`${entityId} can't play music by name`)
      const deviceId = entityDevice[entityId] || (await ha.call({ type: 'config/entity_registry/get', entity_id: entityId })).device_id
      if (!deviceId) throw new Error(`${entityId} has no device`)
      await ha.callService('alexa_devices', 'send_text_command', { device_id: deviceId, text_command: `play ${query}${mediaType === 'playlist' ? ' playlist' : ''} on Spotify` })
    } catch (err) {
      voice.reply += ` (Couldn't start the music: ${err.message})`
    }
  }

  async function tapToStart() {
    needsTap = false
    unlockMusic()
    await beginVoice()
  }

  function openSettings() {
    if (adminToken) showSettings = true
    else showPin = true
  }

  // A card the assistant put on screen (show_on_screen), in place of the clock until it times out or is closed.
  let card = $state(null)
  let cardTimer = null
  function showCard(display) {
    stillHere() // something new to look at: no screensaver over it
    cardFull = false
    card = display
    keepCard()
  }

  // The card goes after its time, counted again from each scroll; full screen, it stays until closed.
  let cardFull = $state(false)
  function keepCard() {
    clearTimeout(cardTimer)
    if (card && !cardFull) cardTimer = setTimeout(() => (card = null), card.seconds * 1000)
  }

  // The goodnight routine (channel/goodnight.ts), once whatever is being said has been said: the room's lights off or
  // down, night mode until the morning, and a sleep sound that fades out. The display's own settings say how, unless
  // the assistant picked a sound or a time; the server leaves out the lights if a grown-up turned devices off.
  let goodnight = $state(null)
  $effect(() => {
    if (!goodnight || busy) return
    const g = goodnight
    goodnight = null
    if (g.lights && ha && settings.goodnightLights !== 'leave') {
      for (const id of areaEntities.filter((e) => e.startsWith('light.') && states[e] && states[e].state === 'on')) {
        if (settings.goodnightLights === 'dim') ha.callService('light', 'turn_on', { entity_id: id, brightness_pct: Math.max(1, Math.min(100, Number(settings.goodnightDim) || 10)) })
        else ha.callService('light', 'turn_off', { entity_id: id })
      }
    }
    setSleep(nextMorning())
    const sound = g.sound || settings.goodnightSound
    if (sound !== 'none') playAudio({ noise: sound, minutes: g.minutes || Number(settings.goodnightMinutes) || 45 })
  })
  $effect(() => {
    if (busy && sleepUntil) setSleep(0) // someone's awake and talking to it
  })

  // The good morning routine (Settings → Good morning), per display: the room's lights fade up over the minutes before
  // the time, then it ends night mode and says good morning with the time, the weather and the day's events. Each part
  // happens once a day, and still happens up to half an hour late (say the tablet was asleep or restarting).
  const MORNING_WINDOW = 30 // minutes
  $effect(() => {
    if (!settings.morningOn || !me.ready || connection !== 'ok') return
    const t = houseClock(now)
    const days = { weekdays: t.day >= 1 && t.day <= 5, weekends: t.day === 0 || t.day === 6, every: true }
    if (!days[settings.morningDays]) return
    const [h, m] = String(settings.morningTime).split(':').map(Number)
    const at = h * 60 + m
    if (!Number.isFinite(at)) return
    const done = loadMorning()
    const fade = Math.max(1, Math.min(60, Number(settings.morningFade) || 15))
    if (settings.morningLights === 'fade' && done.lights !== t.date && t.minutes >= at - fade && t.minutes < at + MORNING_WINDOW) {
      saveMorning({ ...done, lights: t.date })
      untrack(() => morningLights(Math.max(1, at - t.minutes) * 60))
    }
    if (done.greet !== t.date && t.minutes >= at && t.minutes < at + MORNING_WINDOW) {
      saveMorning({ ...done, lights: done.lights === t.date || settings.morningLights !== 'fade' ? done.lights : t.date, greet: t.date })
      untrack(goodMorning)
    }
  })

  // The date, weekday (0 = Sunday) and minutes since midnight in the house's time zone
  function houseClock(when) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(when).map((x) => [x.type, x.value]))
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)
    return { date: `${p.year}-${p.month}-${p.day}`, day, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) }
  }
  function loadMorning() {
    try {
      return JSON.parse(localStorage.getItem('froghub-morning') || '{}')
    } catch {
      return {}
    }
  }
  function saveMorning(done) {
    try {
      localStorage.setItem('froghub-morning', JSON.stringify(done))
    } catch {
      // storage blocked: it could happen twice after a reload, that's all
    }
  }

  async function morningLights(seconds) {
    const allowed = await fetch('/api/policy').then((r) => r.json()).catch(() => ({}))
    if (allowed.devices === false || !ha) return
    const brightness = Math.max(5, Math.min(100, Number(settings.morningBright) || 80))
    for (const id of areaEntities.filter((e) => e.startsWith('light.'))) {
      ha.callService('light', 'turn_on', { entity_id: id, brightness_pct: brightness, transition: seconds }).catch(() => {})
    }
  }

  const WEATHER_WORDS = {
    'clear-night': 'clear', cloudy: 'cloudy', fog: 'foggy', hail: 'hailing', lightning: 'stormy', 'lightning-rainy': 'stormy',
    partlycloudy: 'partly cloudy', pouring: 'pouring with rain', rainy: 'rainy', snowy: 'snowy', 'snowy-rainy': 'sleety',
    sunny: 'sunny', windy: 'windy', 'windy-variant': 'windy', exceptional: 'wild',
  }

  async function goodMorning() {
    setSleep(0)
    wokeAt = Date.now()
    if (window.FrogHubApp) window.FrogHubApp.wake()
    if (!settings.morningSpeak) return
    const who = settings.name ? ` ${settings.name}` : ''
    const time = new Date().toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).replace(':00', '').replace(' ', '')
    const said = [`Good morning${who}! It's ${time}.`]
    const items = []
    if (weather) {
      const temp = Math.round(Number(weather.attributes.temperature))
      let line = `It's ${temp} degrees and ${WEATHER_WORDS[weather.state] || weather.state}`
      try {
        const r = await ha.call({ type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { entity_id: weather.entity_id, type: 'daily' }, return_response: true })
        const today = r.response[weather.entity_id].forecast[0]
        line += `, with a high of ${Math.round(today.temperature)}`
        if (/rain|pouring|lightning|snow/.test(today.condition) && !/rain|pouring|lightning|snow/.test(weather.state)) line += ` and ${WEATHER_WORDS[today.condition]} later`
      } catch {
        // no forecast: just how it is now
      }
      said.push(`${line}.`)
      items.push(`${WEATHER[weather.state] || ''} ${temp}°`.trim())
    }
    const events = await todaysEvents()
    if (events.length) {
      said.push(`Today: ${events.map((e) => e.spoken).join(', ')}.`)
      items.push(...events.map((e) => e.shown))
    }
    sayUnasked(said.join(' '), { show: () => showCard({ emoji: '🌅', title: 'Good morning', text: '', items, seconds: 120 }) })
  }

  // Today's events from the calendars picked in Settings → Good morning (the rest of today, soonest first)
  async function todaysEvents() {
    const ids = (settings.morningCalendars || []).filter((id) => states[id])
    if (!ids.length) return []
    const end = new Date(Date.now() + (24 * 60 - houseClock(new Date()).minutes) * 60000)
    try {
      const r = await ha.call({
        type: 'call_service', domain: 'calendar', service: 'get_events', return_response: true,
        service_data: { entity_id: ids, start_date_time: new Date().toISOString(), end_date_time: end.toISOString() },
      })
      return Object.values(r.response || {})
        .flatMap((c) => c.events || [])
        .sort((a, b) => String(a.start).localeCompare(String(b.start)))
        .slice(0, 5)
        .map((e) => {
          const allDay = !String(e.start).includes('T')
          const at = allDay ? '' : new Date(e.start).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).replace(':00', '').replace(' ', '')
          return { spoken: at ? `${e.summary} at ${at}` : e.summary, shown: at ? `${at} ${e.summary}` : e.summary }
        })
    } catch {
      return []
    }
  }

  // The next time night mode ends (nightEnd o'clock, in the house's time zone).
  function nextMorning() {
    const [h, m] = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).split(':').map(Number)
    const hours = (settings.nightEnd - (h % 24) + 24) % 24 || 24
    return Date.now() + (hours * 60 - m) * 60000
  }
  function loadSleep() {
    try {
      return Number(localStorage.getItem('froghub-sleep')) || 0
    } catch {
      return 0
    }
  }
  function setSleep(until) {
    sleepUntil = until
    try {
      localStorage.setItem('froghub-sleep', String(until))
    } catch {
      // storage blocked: it lasts until the page reloads
    }
  }

  // Something the server wants said (announce.js). At night it's only shown, quietly, unless it says at_night.
  function announced(a) {
    if (a.goodnight) {
      goodnight = a.goodnight
      if (!a.text) return
    }
    const silent = night && !a.at_night
    if (a.audio) {
      if (a.audio.stop) return stopAudio()
      if (!silent) playAudio(a.audio)
      if (!a.text) return
    }
    sayUnasked(a.text, {
      silent,
      show: () => {
        if (!silent && window.FrogHubApp) window.FrogHubApp.wake()
        if (a.display) showCard(a.display)
        if (a.actions && a.actions.length) runActions(a.actions)
      },
    })
  }

  let settingsKey = $state(0) // bumped to reopen Settings with freshly pulled values

  async function unlocked(token) {
    adminToken = token
    showPin = false
    // Admin mode gets the shared HA token too, so a new tablet only needs the PIN.
    if (settings.sync || !settings.token) {
      const changed = await pullShared(token, !settings.token)
      if (changed.length) settingsKey++
    }
    showSettings = true
  }

  function lockAdmin() {
    if (adminToken) fetch('/api/admin/lock', { method: 'POST', headers: { 'X-Admin-Token': adminToken } }).catch(() => {})
    adminToken = null
    showSettings = false
  }

  // The server ends admin mode after 10 idle minutes; notice that here too.
  $effect(() => {
    if (!adminToken) return
    const token = adminToken
    const timer = setInterval(async () => {
      try {
        const r = await (await fetch('/api/admin/check', { method: 'POST', headers: { 'X-Admin-Token': token } })).json()
        if (!r.admin && adminToken === token) {
          adminToken = null
          showSettings = false
        }
      } catch {
        // server unreachable; try again next time
      }
    }, 30000)
    return () => clearInterval(timer)
  })

  function sendTyped(event) {
    event.preventDefault()
    if (askText(typed)) {
      typed = ''
      typing = false
    }
  }

  // The megaphone button: type a message for the other displays (all of them, or one).
  async function openMessaging() {
    messaging = !messaging
    typing = false
    messageNote = ''
    if (messaging) {
      messageTargets = await otherDisplays(me.id)
      if (!messageTargets.some((d) => d.id === messageTo)) messageTo = ''
    }
  }

  async function sendMessageNow(event) {
    event.preventDefault()
    if (!message.trim()) return
    messageNote = 'Sending…'
    const error = await sendMessage(me, message.trim(), messageTo, adminToken)
    if (error) {
      messageNote = error
      return
    }
    const where = messageTo ? (messageTargets.find((d) => d.id === messageTo) || {}).name : 'everyone'
    message = ''
    messaging = false
    voice.reply = `Sent to ${where}!`
  }

  // Something a grown-up queued for this display on the admin page (channel/registry.ts).
  function adminCommand(command) {
    if (command.wipe) {
      // Forget everything and start again as a brand-new display (a new id, then the welcome)
      try {
        localStorage.clear()
      } catch {
        // storage blocked: nothing to clear
      }
      location.replace(location.pathname)
      return
    }
    if (command.set) {
      const roomChanged = 'area' in command.set && command.set.area !== settings.area
      Object.assign(settings, command.set)
      saveSettings()
      if ('micMuted' in command.set) setMicMuted(settings.micMuted)
      if (roomChanged) {
        stopVoice()
        connect()
      }
    }
    if (command.welcome) {
      showSettings = false
      showOnboarding = true
    }
  }

  function finishOnboarding(token) {
    showOnboarding = false
    if (token) adminToken = token // copied from the other displays with the PIN: stay unlocked for a bit
    stopVoice()
    connect()
  }

  function closeSettings(saved) {
    showSettings = false
    fromTheApp = appSaver() // the screensaver's settings may have changed in the app
    if (saved) {
      stopVoice()
      connect()
    }
  }

  // In the Android app, light the screen back up when the wake word is heard (and keep it lit while talking).
  $effect(() => {
    if (['listening', 'thinking', 'speaking'].includes(voice.status) && window.FrogHubApp) window.FrogHubApp.wake()
  })

  onMount(() => {
    const timer = setInterval(() => (now = new Date()), 1000)
    // Any touch, click or key counts as someone being there (the capture phase sees them before anything else can stop them)
    const activity = ['touchstart', 'mousedown', 'keydown', 'wheel']
    for (const type of activity) window.addEventListener(type, stillHere, { capture: true, passive: true })
    // The Android app lit its screen back up (a tap on its black cover): the screensaver goes too, with the same tap
    window.frogHubWoke = stillHere
    // The app's screensaver settings: the full app's bridge only has them once the app has answered, and they can
    // change in the five-tap dialog
    const saverTimer = setInterval(() => {
      const next = appSaver()
      if (JSON.stringify(next) !== JSON.stringify(fromTheApp)) fromTheApp = next
    }, 5000)
    connect()
    startAlarms()
    const announceTimer = startAnnouncements(() => me, announced, adminCommand)
    // Settings another display published (admin mode). A new HA address needs a reconnect.
    const sync = async () => {
      if (showSettings || showOnboarding) return
      const changed = await pullShared()
      refreshCustoms() // personalities made on the admin page
      if (changed.includes('haUrl')) {
        stopVoice()
        connect()
      }
    }
    sync()
    const syncTimer = setInterval(sync, 60000)
    return () => {
      for (const type of activity) window.removeEventListener(type, stillHere, { capture: true })
      clearInterval(saverTimer)
      clearInterval(timer)
      clearInterval(syncTimer)
      clearInterval(announceTimer)
    }
  })
</script>

<main
  class:night
  style="--bg: {p.colours.bg}; --bg2: {p.colours.bg2}; --fg: {p.colours.fg}; --muted: {p.colours.muted}; --accent: {p.colours.accent}"
>
  <section class="buddy" class:busy>
    <!-- Without Home Assistant there's no voice: a tap opens the keyboard instead -->
    <button
      class="face-button"
      onclick={() => (connection === 'none' || voice.muted ? (typing = true) : tapToTalk())}
      aria-label={connection === 'none' || voice.muted ? `Type to ${p.name}` : voice.status === 'listening' ? 'Stop listening' : 'Talk'}
    >
      <Face kind={p.face} svg={p.svg} fill={p.colours.faceFill} ink={p.colours.faceInk} mood={voice.status} {feeling} size={busy ? 260 : 220} />
    </button>
    {#if busy || voice.reply}
      {#if voice.heard}<p class="heard">“{voice.heard}”</p>{/if}
      {#if caption}<p class="caption">{caption}</p>{/if}
      {#if voice.reply && voice.status !== 'listening'}<p class="reply">{voice.reply}</p>{/if}
    {:else}
      <p class="greeting">{p.greeting(settings.name)}</p>
      {#if DEMO}<p class="hint">Tap me to type, or pick something to try at the top.</p>
      {:else if voice.muted && connection !== 'none'}<p class="hint">The microphone is off. Tap the microphone button to turn it on, or tap me to type.</p>
      {:else if voice.wakeWord && voice.status === 'waiting'}<p class="hint">Say “{voice.wakeWord}” or tap me to talk</p>{/if}
      {#if voice.status === 'error'}<p class="hint">{voice.error}</p>{/if}
    {/if}
  </section>

  <section class="info">
    {#if card}
      <div class="card" class:full={cardFull} onscroll={keepCard}>
        <div class="card-buttons">
          <button onclick={() => ((cardFull = !cardFull), keepCard())} aria-label={cardFull ? 'Smaller' : 'Full screen'}>{#if cardFull}<Icon of={I.Minimize2} size={22} />{:else}<Icon of={I.Maximize2} size={22} />{/if}</button>
          <button onclick={() => (card = null)} aria-label="Close"><Icon of={I.X} size={24} /></button>
        </div>
        {#if card.emoji}<div class="card-emoji">{card.emoji}</div>{/if}
        {#if card.title}<h2>{card.title}</h2>{/if}
        {#if card.image}<img src={card.image} alt={card.title || ''} />{/if}
        {#if card.text}<p>{card.text}</p>{/if}
        {#if card.items && card.items.length}
          <ol>{#each card.items as item, i (i)}<li>{item}</li>{/each}</ol>
        {/if}
      </div>
    {:else}
      <div class="clock">{now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ })}</div>
      <div class="date">{partOfDay} · {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ })}</div>
      {#if weather}
        <div class="weather">
          <span class="wicon">{WEATHER[weather.state] || '🌡️'}</span>
          <span>{Math.round(weather.attributes.temperature)}{weather.attributes.temperature_unit || '°'}</span>
          <span class="wdesc">{weather.state.replace('partlycloudy', 'partly cloudy').replace(/-/g, ' ')}</span>
        </div>
      {/if}
      {#if areaEntities.length}
        <Tiles
          {states}
          entities={areaEntities}
          onToggle={(id) => ha.callService('homeassistant', 'toggle', { entity_id: id })}
          onMedia={(id) => ha.callService('media_player', 'media_play_pause', { entity_id: id })}
        />
      {/if}
      {#if connection === 'connecting' || connection === 'error'}
        <p class="status">{connection === 'connecting' ? 'Connecting to Home Assistant…' : connectionError}</p>
      {/if}
    {/if}
  </section>

  <button class="keyboard" onclick={() => ((typing = !typing), (messaging = false))} aria-label="Type to {p.name}"><Icon of={I.Keyboard} size={30} /></button>
  <button class="megaphone" onclick={openMessaging} aria-label="Send a message to the other Frog Hubs"><Icon of={I.Megaphone} size={30} /></button>
  <button class="broom" onclick={() => clearConversation() && ((typing = false), (messaging = false))} aria-label="Start a new conversation"><Icon of={I.Broom} size={30} /></button>
  {#if connection !== 'none' && !DEMO}
    <button class="mic" class:muted={voice.muted} onclick={toggleMic} aria-label={voice.muted ? 'Turn the microphone on' : 'Turn the microphone off'}>{#if voice.muted}<Icon of={I.MicOff} size={30} />{:else}<Icon of={I.Mic} size={30} />{/if}</button>
  {/if}
  <button class="speaker" class:low={connection === 'none' || DEMO} onclick={() => (showVolume = !showVolume)} aria-label="Volume">{#if settings.volume === 0}<Icon of={I.Volume} size={30} />{:else if settings.volume < 50}<Icon of={I.Volume1} size={30} />{:else}<Icon of={I.Volume2} size={30} />{/if}</button>
  {#if showVolume}
    <div class="volume" class:low={connection === 'none' || DEMO}>
      <input type="range" min="0" max="100" step="5" bind:value={settings.volume} onchange={saveSettings} aria-label="Volume" />
      <span>{settings.volume}%</span>
    </div>
  {/if}
  {#if connection === 'ok' && maEntry && musicPlayers.length && !DEMO}
    <button class="find-music" onclick={() => ((showMusic = true), (showVolume = false))} aria-label="Find music"><Icon of={I.ListMusic} size={30} /></button>
  {/if}
  <button class="gear" onclick={openSettings} aria-label="Settings"><Icon of={I.Gear} size={24} /></button>
  {#if showPlaying && herePlayer}
    <NowPlaying {ha} id={herePlayer.id} entity={states[herePlayer.id]} onClose={() => (showPlaying = false)} onFind={() => ((showPlaying = false), (showMusic = true))} />
  {/if}
  {#if showMusic}
    <MusicSearch {ha} players={musicPlayers} configEntry={maEntry} device={settings.deviceId} onClose={() => (showMusic = false)} />
  {/if}

  {#if typing}
    <form class="typebox" onsubmit={sendTyped}>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={typed} placeholder="Type to {p.name}…" autofocus enterkeyhint="send" maxlength="500" />
      <button type="submit" disabled={!typed.trim() || busy}>Send</button>
      <button type="button" class="close" onclick={() => (typing = false)} aria-label="Close"><Icon of={I.X} size={20} /></button>
    </form>
  {/if}

  {#if messaging}
    <form class="typebox" onsubmit={sendMessageNow}>
      <select bind:value={messageTo} aria-label="Send to">
        <option value="">Everyone</option>
        {#each messageTargets as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
      </select>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={message} placeholder={messageNote || 'Message for the other Frog Hubs…'} autofocus enterkeyhint="send" maxlength="300" />
      <button type="submit" disabled={!message.trim()}>Send</button>
      <button type="button" class="close" onclick={() => (messaging = false)} aria-label="Close"><Icon of={I.X} size={20} /></button>
    </form>
    {#if messageNote && messageNote !== 'Sending…'}<p class="message-note">{messageNote}</p>{/if}
  {/if}

  {#if adminToken}
    <div class="admin"><Icon of={I.LockOpen} size={16} /> Admin mode <button onclick={lockAdmin}>Lock</button></div>
  {/if}
  {#if player.playing || player.error}
    <div class="playing">
      {#if player.playing}<Icon of={I.Music} size={18} /><span>{player.title}</span>{:else}<Icon of={I.TriangleAlert} size={18} /><span>{player.error}</span>{/if}
      {#if player.playing}<button onclick={stopAudio} aria-label="Stop"><Icon of={I.Square} size={14} fill="currentColor" /></button>{:else}<button onclick={() => (player.error = '')} aria-label="Close"><Icon of={I.X} size={16} /></button>{/if}
    </div>
  {:else if music.playing}
    <div class="playing">
      {#if herePlayer}
        <button class="what" onclick={() => (showPlaying = true)}><Icon of={I.Music} size={18} /><span>{music.title || 'Music Assistant'}{music.artist ? ` · ${music.artist}` : ''}</span></button>
      {:else}
        <Icon of={I.Music} size={18} /><span>{music.title || 'Music Assistant'}{music.artist ? ` · ${music.artist}` : ''}</span>
      {/if}
      <button onclick={stopMusicPlaying} aria-label="Stop"><Icon of={I.Square} size={14} fill="currentColor" /></button>
    </div>
  {/if}

  {#if showPin}
    <PinPad onUnlock={unlocked} onCancel={() => (showPin = false)} />
  {/if}

  {#if needsTap && !showSettings && !showOnboarding}
    <button class="tap" onclick={tapToStart}>
      <Icon of={I.Tap} size={44} />
      <span>Tap once to wake {p.name} up</span>
      <small>(the browser needs one tap before it lets me use the microphone and speaker)</small>
    </button>
  {/if}

  {#if alarm.ringing}
    <div class="alarm">
      <div class="alarm-icon">{#if alarm.ringing.timer}<Icon of={I.Timer} size={90} />{:else}<Icon of={I.AlarmClock} size={90} />{/if}</div>
      <div class="alarm-label">{alarm.ringing.label}</div>
      <div class="alarm-time">{now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ })}</div>
      <div class="alarm-buttons">
        <button class="stop" onclick={() => finishAlarm('done')}>Stop</button>
        {#if !alarm.ringing.timer}<button class="snooze" onclick={() => finishAlarm('snooze')}>Snooze 9 min</button>{/if}
      </div>
    </div>
  {/if}

  {#if showSettings && !showPin}
    {#key settingsKey}
      <Settings
        {areas}
        {calendars}
        {adminToken}
        onClose={closeSettings}
        onUnlock={() => (showPin = true)}
        onWelcome={() => ((showSettings = false), (showOnboarding = true))}
      />
    {/key}
  {/if}

  {#if saverShown || saverLeaving}
    <Screensaver
      mode={saver.saverMode}
      {p}
      {feeling}
      {now}
      timeZone={TZ}
      dim={saver.saverDim && !appDims}
      leaving={!saverShown}
      onWake={stillHere}
    />
  {/if}

  {#if showOnboarding}
    <Onboarding onDone={finishOnboarding} start={new URLSearchParams(location.search).get('welcome') || 'hello'} />
  {/if}
</main>

<style>
  main {
    position: fixed;
    inset: 0;
    display: flex;
    gap: 24px;
    padding: 24px 32px;
    box-sizing: border-box;
    background: radial-gradient(circle at 25% 40%, var(--bg2), var(--bg) 70%);
    color: var(--fg);
    transition: background 0.6s, filter 1s;
    overflow: hidden;
  }
  main.night {
    filter: brightness(0.35);
  }
  .face-button {
    padding: 0;
    border: 0;
    background: none;
  }
  .buddy {
    flex: 0 0 42%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
  }
  .greeting {
    font-size: 28px;
    font-weight: 800;
    margin: 18px 0 6px;
  }
  .hint {
    color: var(--muted);
    margin: 0;
  }
  .heard {
    color: var(--muted);
    font-style: italic;
    margin: 14px 0 4px;
  }
  .caption {
    color: var(--accent);
    font-weight: 700;
    margin: 6px 0;
  }
  .reply {
    font-size: 22px;
    font-weight: 600;
    line-height: 1.35;
    margin: 8px 0 0;
    max-height: 220px;
    overflow-y: auto;
  }
  .info {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
    min-width: 0;
    min-height: 0; /* so a long card scrolls rather than growing past the screen */
  }
  .clock {
    font-size: 108px;
    font-weight: 800;
    line-height: 1;
    letter-spacing: -2px;
  }
  .date {
    font-size: 22px;
    color: var(--muted);
  }
  .weather {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 30px;
    font-weight: 700;
  }
  .wicon {
    font-size: 40px;
  }
  .wdesc {
    font-size: 20px;
    font-weight: 400;
    color: var(--muted);
    text-transform: capitalize;
  }
  .status {
    color: var(--muted);
  }
  .playing {
    position: absolute;
    top: 10px;
    left: 50%;
    z-index: 14;
    display: flex;
    align-items: center;
    max-width: 60%;
    padding: 6px 8px 6px 16px;
    border-radius: 999px;
    background: var(--bg2);
    color: var(--fg);
    font-size: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transform: translateX(-50%);
  }
  .playing span {
    margin-left: 8px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .playing .what {
    display: flex;
    align-items: center;
    min-width: 0;
    margin: 0;
    padding: 0;
    background: none;
    color: inherit;
    font: inherit;
  }
  .playing button {
    display: flex;
    margin-left: 10px;
    border: 0;
    border-radius: 999px;
    padding: 4px 12px;
    background: var(--accent);
    color: var(--bg);
    font-size: 18px;
  }
  .admin {
    position: absolute;
    top: 10px;
    left: 14px;
    z-index: 15;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px 6px 14px;
    border-radius: 999px;
    background: #c62828;
    color: #fff;
    font-weight: 700;
    font-size: 14px;
  }
  .admin button {
    border: 0;
    border-radius: 999px;
    padding: 4px 12px;
    background: #fff;
    color: #c62828;
    font: inherit;
  }
  /* The round-the-edge buttons hold Lucide icons, drawn in the text colour */
  .keyboard,
  .megaphone,
  .broom,
  .mic,
  .speaker,
  .gear {
    display: flex;
    padding: 4px;
    color: var(--fg);
  }
  .keyboard {
    position: absolute;
    left: 14px;
    bottom: 10px;
    border: 0;
    background: none;
    font-size: 30px;
    opacity: 0.7;
  }
  .megaphone,
  .broom {
    position: absolute;
    left: 64px;
    bottom: 10px;
    border: 0;
    background: none;
    font-size: 30px;
    opacity: 0.7;
  }
  .broom {
    left: 114px;
  }
  .mic,
  .speaker {
    position: absolute;
    left: 164px;
    bottom: 10px;
    border: 0;
    background: none;
    font-size: 30px;
    opacity: 0.7;
  }
  .speaker {
    left: 214px;
  }
  .find-music {
    position: absolute;
    left: 264px;
    bottom: 10px;
    display: flex;
    padding: 4px;
    border: 0;
    background: none;
    color: var(--fg);
    opacity: 0.7;
  }
  .speaker.low {
    left: 164px;
  }
  .mic.muted {
    opacity: 1;
  }
  .volume {
    position: absolute;
    left: 160px;
    bottom: 64px;
    z-index: 10;
    display: flex;
    align-items: center;
    padding: 10px 16px;
    border-radius: 16px;
    background: var(--bg2);
    color: var(--fg);
  }
  .volume.low {
    left: 110px;
  }
  .volume input {
    width: 220px;
    margin-right: 12px;
    accent-color: var(--accent);
  }
  .typebox select {
    max-width: 30%;
    margin-right: 10px;
    padding: 10px 8px;
    border: 2px solid var(--accent);
    border-radius: 12px;
    background: var(--bg2);
    color: var(--fg);
    font: inherit;
    font-size: 20px;
  }
  .message-note {
    position: absolute;
    top: 70px;
    left: 16px;
    z-index: 10;
    margin: 0;
    padding: 6px 12px;
    border-radius: 10px;
    background: rgba(0, 0, 0, 0.8);
    color: var(--fg);
  }
  /* Along the top, so the on-screen keyboard doesn't cover it. Margins, not gap: Fire OS 5's WebView is Chrome 59. */
  .typebox {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    padding: 12px 16px;
    background: rgba(0, 0, 0, 0.8);
  }
  .typebox input {
    flex: 1;
    min-width: 0;
    padding: 10px 14px;
    border: 2px solid var(--accent);
    border-radius: 12px;
    background: var(--bg2);
    color: var(--fg);
    font: inherit;
    font-size: 22px;
  }
  .typebox button {
    margin-left: 10px;
    padding: 10px 18px;
    border: 0;
    border-radius: 12px;
    background: var(--accent);
    color: var(--bg);
    font: inherit;
    font-size: 20px;
    font-weight: 800;
  }
  .typebox button:disabled {
    opacity: 0.4;
  }
  .typebox .close {
    display: flex;
    align-items: center;
    background: none;
    color: var(--fg);
  }
  .card {
    position: relative;
    flex: 0 1 auto;
    min-height: 0;
    max-height: 100%;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 20px 24px;
    border-radius: 24px;
    background: rgba(255, 255, 255, 0.08);
  }
  .card.full {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 15;
    max-height: none;
    padding: 28px 40px;
    border-radius: 0;
    background: var(--bg);
  }
  .card.full img {
    max-height: 50vh;
  }

  /* Stay at the top while a long card scrolls */
  .card-buttons {
    position: -webkit-sticky;
    position: sticky;
    top: 0;
    z-index: 1;
    float: right;
    margin: -8px -12px 0 8px;
    border-radius: 999px;
    background: var(--bg2);
  }
  .card-buttons button {
    padding: 6px 8px;
    border: 0;
    background: none;
    color: var(--muted);
    line-height: 0;
  }
  .card-emoji {
    font-size: 64px;
    line-height: 1;
  }
  .card h2 {
    font-size: 34px;
    margin: 8px 0;
  }
  .card img {
    display: block;
    max-width: 100%;
    max-height: 280px;
    border-radius: 16px;
    margin: 8px 0;
  }
  .card p {
    font-size: 22px;
    line-height: 1.35;
    margin: 8px 0;
    white-space: pre-line; /* a long reply's paragraphs */
  }
  .card ol {
    font-size: 22px;
    line-height: 1.5;
    margin: 8px 0;
    padding-left: 30px;
  }
  .alarm {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    color: var(--fg);
    text-align: center;
  }
  .alarm-icon {
    font-size: 90px;
    animation: wobble 0.5s ease-in-out infinite alternate;
  }
  @keyframes wobble {
    from { transform: rotate(-12deg); }
    to { transform: rotate(12deg); }
  }
  .alarm-label {
    font-size: 44px;
    font-weight: 800;
    margin-top: 8px;
  }
  .alarm-time {
    font-size: 26px;
    color: var(--muted);
    margin: 4px 0 28px;
  }
  .alarm-buttons button {
    margin: 0 10px;
    padding: 18px 44px;
    border: 0;
    border-radius: 20px;
    font: inherit;
    font-size: 30px;
    font-weight: 800;
  }
  .alarm-buttons .stop {
    background: var(--accent);
    color: var(--bg);
  }
  .alarm-buttons .snooze {
    background: rgba(255, 255, 255, 0.12);
    color: var(--fg);
  }
  .gear {
    position: absolute;
    right: 14px;
    bottom: 10px;
    border: 0;
    background: none;
    font-size: 22px;
    opacity: 0.35;
  }
  .tap {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    border: 0;
    background: rgba(0, 0, 0, 0.75);
    color: var(--fg);
    font: inherit;
    font-size: 30px;
    font-weight: 800;
    z-index: 5;
  }
  .tap small {
    font-size: 15px;
    font-weight: 400;
    color: var(--muted);
  }
</style>
