import { describe, it, expect, vi } from 'vitest'
import { isUnitySpeed, stretchChannels, stretchSpeech } from './tts-time-stretch'

const SAMPLE_RATE = 48000

function sine(frequency: number, seconds: number, amplitude = 0.5): Float32Array {
  const data = new Float32Array(Math.round(SAMPLE_RATE * seconds))
  for (let i = 0; i < data.length; i++) data[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE)
  return data
}

/** A voice-like tone: pitch gliding between 80 and 200 Hz, three harmonics, a syllable-rate swell and a little noise. */
function speechLike(seconds: number): Float32Array {
  const data = new Float32Array(Math.round(SAMPLE_RATE * seconds))
  let phase = 0
  let seed = 1
  for (let i = 0; i < data.length; i++) {
    const t = i / SAMPLE_RATE
    phase += (2 * Math.PI * (140 + 60 * Math.sin(2 * Math.PI * 0.7 * t))) / SAMPLE_RATE
    seed = (seed * 16807) % 2147483647
    const swell = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t) ** 2
    const voice = 0.4 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase)
    data[i] = swell * voice + 0.02 * (seed / 2147483647 - 0.5)
  }
  return data
}

/** Frequency from rising zero crossings over the middle of the signal, away from the faded edges. */
function dominantFrequency(data: Float32Array): number {
  const from = Math.floor(data.length * 0.2)
  const to = Math.floor(data.length * 0.8)
  let crossings = 0
  for (let i = from + 1; i < to; i++) if (data[i - 1]! < 0 && data[i]! >= 0) crossings++
  return crossings / ((to - from) / SAMPLE_RATE)
}

function rms(data: Float32Array): number {
  const from = Math.floor(data.length * 0.2)
  const to = Math.floor(data.length * 0.8)
  let sum = 0
  for (let i = from; i < to; i++) sum += data[i]! * data[i]!
  return Math.sqrt(sum / (to - from))
}

describe('tts time stretch', () => {
  it('treats speeds within rounding of 1 as unity', () => {
    expect(isUnitySpeed(1)).toBe(true)
    expect(isUnitySpeed(1.001)).toBe(true)
    expect(isUnitySpeed(1.25)).toBe(false)
  })

  it('returns the channels untouched at normal speed', () => {
    const channels = [sine(220, 1)]
    expect(stretchChannels(channels, SAMPLE_RATE, 1)).toBe(channels)
  })

  it.each([0.5, 0.75, 1.5, 2, 4])('changes the length by 1/%s and keeps the pitch and loudness', (speed) => {
    const input = sine(220, 2)
    const [output] = stretchChannels([input], SAMPLE_RATE, speed)

    expect(output!.length / input.length).toBeCloseTo(1 / speed, 1)
    expect(dominantFrequency(output!)).toBeGreaterThan(215)
    expect(dominantFrequency(output!)).toBeLessThan(225)
    expect(rms(output!) / rms(input)).toBeGreaterThan(0.97)
    expect(rms(output!) / rms(input)).toBeLessThan(1.03)
  })

  it.each([0.5, 1.5, 3])('keeps a voice-like signal at the same loudness at %s', (speed) => {
    const input = speechLike(4)
    const [output] = stretchChannels([input], SAMPLE_RATE, speed)
    expect(rms(output!) / rms(input)).toBeGreaterThan(0.97)
    expect(rms(output!) / rms(input)).toBeLessThan(1.03)
  })

  it.each([0.5, 1.5, 4])('starts and ends on the input samples with no step at %s', (speed) => {
    const input = sine(220, 1)
    const [output] = stretchChannels([input], SAMPLE_RATE, speed)
    const natural = (2 * Math.PI * 220 * 0.5) / SAMPLE_RATE

    expect(output!.subarray(0, 100)).toEqual(input.subarray(0, 100))
    expect(output!.subarray(-100)).toEqual(input.subarray(-100))
    let largest = 0
    for (let i = 1; i < output!.length; i++) largest = Math.max(largest, Math.abs(output![i]! - output![i - 1]!))
    expect(largest).toBeLessThan(natural * 3)
  })

  it('stretches every channel by the same amount', () => {
    const [left, right] = stretchChannels([sine(220, 1), sine(330, 1)], SAMPLE_RATE, 1.5)
    expect(left!.length).toBe(right!.length)
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('leaves audio as it is at a speed of %s', (speed) => {
    const channels = [sine(220, 0.5)]
    expect(stretchChannels(channels, SAMPLE_RATE, speed)).toBe(channels)
  })

  it('leaves audio shorter than two frames as it is', () => {
    const channels = [sine(220, 0.02)]
    expect(stretchChannels(channels, SAMPLE_RATE, 1.5)).toBe(channels)
  })

  it('builds a new buffer from the stretched channels', () => {
    const input = sine(220, 1)
    const buffer = { numberOfChannels: 1, sampleRate: SAMPLE_RATE, getChannelData: () => input } as unknown as AudioBuffer
    const copyToChannel = vi.fn<(data: Float32Array, channel: number) => void>()
    const created = { copyToChannel } as unknown as AudioBuffer
    const createBuffer = vi.fn<(channels: number, length: number, rate: number) => AudioBuffer>(() => created)
    const ctx = { createBuffer } as unknown as BaseAudioContext

    expect(stretchSpeech(ctx, buffer, 1)).toBe(buffer)
    expect(stretchSpeech(ctx, buffer, 1.5)).toBe(created)
    const [channels, length, rate] = createBuffer.mock.calls[0]!
    expect(channels).toBe(1)
    expect(length / input.length).toBeCloseTo(1 / 1.5, 1)
    expect(rate).toBe(SAMPLE_RATE)
    expect(copyToChannel).toHaveBeenCalledWith(expect.any(Float32Array), 0)
  })
})
