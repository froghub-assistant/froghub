// A personality's voice settings, played with plain Web Audio (an AudioBufferSourceNode and a GainNode), which old
// tablets have too (Chrome 59: no AudioWorklet, and its playbackRate always changes the pitch along with the speed).
//
// Piper can't be asked for another speed per request (Home Assistant only passes it the voice and the speaker), so
// both are done here: the reply is time-stretched without changing its pitch (WSOLA, below), then played faster or
// slower, which moves the pitch and undoes the stretch's change of length. What's left is the pitch and the speed asked
// for, separately.

// The editor's and the server's limits (channel/personas.ts checks the same).
export const VOICE_LIMITS = {
  pitch: { min: 0.7, max: 1.3, standard: 1 },
  speed: { min: 0.6, max: 1.6, standard: 1 },
  volume: { min: 0.1, max: 1.5, standard: 1 },
}

const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n))
const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)

/** { pitch, speed, volume } for a personality. Without its own speed it goes as fast as its pitch, as it always did
 * (the built-in ones, and personalities saved before there was a speed). */
export function voiceSettings(p) {
  const pitch = Number.isFinite(num(p && p.pitch)) ? clamp(num(p.pitch), VOICE_LIMITS.pitch) : 1
  const speed = Number.isFinite(num(p && p.speed)) ? clamp(num(p.speed), VOICE_LIMITS.speed) : pitch
  const volume = Number.isFinite(num(p && p.volume)) ? clamp(num(p.volume), VOICE_LIMITS.volume) : 1
  return { pitch, speed, volume }
}

/** `input` made `factor` times as long (0.5 = twice as fast) at the same pitch: waveform-similarity overlap-add (WSOLA).
 * Frames of about 40 ms are laid down every 20 ms, each taken from near where it should come from, at the point that
 * best continues the frame before, so the voice's waves line up instead of smearing. */
export function stretch(input, factor, sampleRate) {
  if (!(factor > 0) || Math.abs(factor - 1) < 0.005 || input.length < 2) return input
  const frame = 2 * Math.max(16, Math.round(sampleRate * 0.02)) // even, so half of it is a whole number
  const hop = frame / 2 // output hop: Hann windows half overlapping add up to a constant
  const from = hop / factor // input hop
  const tolerance = Math.max(4, Math.round(sampleRate * 0.008)) // how far from its place a frame may be taken
  const outLength = Math.max(1, Math.round(input.length * factor))
  const out = new Float32Array(outLength + frame)
  const sum = new Float32Array(outLength + frame)
  const window = new Float32Array(frame)
  for (let i = 0; i < frame; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame)
  // The input with silence either side, so nothing below has to check where it is
  const pad = frame + tolerance
  const x = new Float32Array(input.length + 2 * pad + frame)
  x.set(input, pad)
  // Similarity of the input at a and at b over the overlap (every third sample: the search is the slow part)
  const similarity = (a, b) => {
    let s = 0
    for (let i = 0; i < hop; i += 3) s += x[pad + a + i] * x[pad + b + i]
    return s
  }
  let previous = 0 // where the last frame came from
  for (let k = 0; k * hop < outLength; k++) {
    let pos = 0
    if (k > 0) {
      const natural = previous + hop // what would follow the last frame seamlessly
      const nominal = Math.round(k * from)
      const lo = Math.max(0, nominal - tolerance)
      const hi = Math.min(input.length - 1, nominal + tolerance)
      let best = -Infinity
      pos = Math.min(Math.max(nominal, 0), input.length - 1)
      for (let p = lo; p <= hi; p += 2) {
        const s = similarity(natural, p)
        if (s > best) (best = s), (pos = p)
      }
      for (let p = Math.max(lo, pos - 1); p <= Math.min(hi, pos + 1); p++) {
        const s = similarity(natural, p)
        if (s > best) (best = s), (pos = p)
      }
    }
    const base = k * hop
    for (let i = 0; i < frame; i++) {
      out[base + i] += x[pad + pos + i] * window[i]
      sum[base + i] += window[i]
    }
    previous = pos
  }
  const result = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) result[i] = sum[i] > 1e-3 ? out[i] / sum[i] : out[i]
  return result
}

/** Louder than the voice already is, without harsh clipping: past 0.7 the peaks are rounded off (tanh). In place. */
export function boost(data, gain) {
  if (!(gain > 1)) return data
  const knee = 0.7
  for (let i = 0; i < data.length; i++) {
    const y = data[i] * gain
    const a = Math.abs(y)
    if (a > knee) data[i] = (y < 0 ? -1 : 1) * (knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)))
    else data[i] = y
  }
  return data
}

/** The decoded reply ready to play with `settings` ({ pitch, speed, volume }): { buffer, rate, gain }. `rate` is the
 * source's playbackRate and `gain` what to multiply the display's own volume by. */
export function prepare(ctx, buffer, settings) {
  const { pitch, speed, volume } = settings
  const factor = pitch / speed // stretched by this, then played `pitch` times as fast: 1 / speed as long in all
  const reshape = Math.abs(factor - 1) >= 0.005 || volume > 1
  if (!reshape) return { buffer, rate: pitch, gain: volume }
  let out = null
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    let data = stretch(buffer.getChannelData(c), factor, buffer.sampleRate)
    if (volume > 1) data = boost(data === buffer.getChannelData(c) ? new Float32Array(data) : data, volume)
    if (!out) out = ctx.createBuffer(buffer.numberOfChannels, data.length, buffer.sampleRate)
    out.getChannelData(c).set(data.subarray(0, out.length))
  }
  return { buffer: out, rate: pitch, gain: Math.min(1, volume) }
}
