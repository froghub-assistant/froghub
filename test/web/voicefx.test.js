import { describe, expect, test } from 'bun:test'
import { boost, prepare, stretch, VOICE_LIMITS, voiceSettings } from '../../src/lib/voicefx.js'

const RATE = 22050
const tone = (hz, seconds) => {
  const x = new Float32Array(Math.round(RATE * seconds))
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE)
  return x
}
// Frequency from rising zero crossings in the middle third (away from the fades at the ends)
const pitchOf = (x) => {
  const a = Math.floor(x.length / 3)
  const b = Math.floor((2 * x.length) / 3)
  let n = 0
  for (let i = a + 1; i < b; i++) if (x[i - 1] <= 0 && x[i] > 0) n++
  return n / ((b - a) / RATE)
}

describe('voiceSettings', () => {
  test("without its own speed, a personality goes as fast as its pitch (as it always did)", () => {
    expect(voiceSettings({ pitch: 1.1 })).toEqual({ pitch: 1.1, speed: 1.1, volume: 1 })
    expect(voiceSettings({ pitch: 0.9, speed: 1.2, volume: 0.5 })).toEqual({ pitch: 0.9, speed: 1.2, volume: 0.5 })
    expect(voiceSettings(undefined)).toEqual({ pitch: 1, speed: 1, volume: 1 })
  })

  test('keeps everything within the limits, and ignores nonsense', () => {
    expect(voiceSettings({ pitch: 9, speed: 0.01, volume: 50 })).toEqual({
      pitch: VOICE_LIMITS.pitch.max, speed: VOICE_LIMITS.speed.min, volume: VOICE_LIMITS.volume.max,
    })
    expect(voiceSettings({ pitch: 'loud', speed: null, volume: '' })).toEqual({ pitch: 1, speed: 1, volume: 1 })
    expect(voiceSettings({ pitch: '1.2' }).pitch).toBe(1.2)
  })
})

describe('stretch (pitch kept, length changed)', () => {
  test.each([0.6, 0.8, 1.25, 1.7])('%p times as long, at the same pitch', (factor) => {
    const x = tone(150, 1)
    const y = stretch(x, factor, RATE)
    expect(y.length).toBe(Math.round(x.length * factor))
    expect(pitchOf(y)).toBeWithin(145, 155)
    expect(Math.max(...y.map(Math.abs))).toBeLessThan(0.6)
  })

  test('no change is no work', () => {
    const x = tone(150, 0.1)
    expect(stretch(x, 1, RATE)).toBe(x)
    expect(stretch(x, 0, RATE)).toBe(x)
  })
})

test('boost: louder, but never past full scale', () => {
  const x = Float32Array.from([0.1, -0.5, 0.9, -1])
  boost(x, 1.5)
  expect(x[0]).toBeCloseTo(0.15)
  for (const v of x) expect(Math.abs(v)).toBeLessThanOrEqual(1)
  expect(x[2]).toBeGreaterThan(0.9)
  const same = Float32Array.from([0.5])
  expect(boost(same, 0.8)[0]).toBe(0.5)
})

describe('prepare', () => {
  // Just enough of an AudioContext and AudioBuffer
  const buffer = (data) => ({ numberOfChannels: 1, sampleRate: RATE, length: data.length, getChannelData: () => data })
  const ctx = { createBuffer: (_c, length) => buffer(new Float32Array(length)) }

  test('pitch with its own speed: stretched by pitch / speed, then played at the pitch', () => {
    const input = buffer(tone(150, 1))
    const { buffer: out, rate, gain } = prepare(ctx, input, { pitch: 1.2, speed: 1, volume: 0.6 })
    expect(rate).toBe(1.2)
    expect(gain).toBe(0.6)
    expect(out.length).toBe(Math.round(RATE * 1.2)) // played 1.2 times as fast: as long as it was
  })

  test('the old coupled way (speed = pitch) leaves the audio alone', () => {
    const input = buffer(tone(150, 0.2))
    expect(prepare(ctx, input, { pitch: 1.1, speed: 1.1, volume: 1 })).toEqual({ buffer: input, rate: 1.1, gain: 1 })
  })

  test('louder than 100% is done to the audio, so the display volume still tops out at 1', () => {
    const data = tone(150, 0.2)
    const input = buffer(data)
    const { buffer: out, gain } = prepare(ctx, input, { pitch: 1, speed: 1, volume: 1.4 })
    expect(gain).toBe(1)
    expect(out).not.toBe(input)
    expect(data[100]).toBe(tone(150, 0.2)[100]) // the original isn't changed
  })
})
