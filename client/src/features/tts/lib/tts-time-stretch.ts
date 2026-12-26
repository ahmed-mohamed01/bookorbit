/**
 * Speeds speech up or slows it down without changing its pitch (WSOLA).
 *
 * The player asks the TTS provider for normal-speed audio and applies the listener's speed here.
 * Models told to talk faster shorten their own phoneme durations and drop syllables, and Web Audio's
 * playbackRate would raise the pitch instead.
 */

const FRAME_SECONDS = 0.03
const SEARCH_SECONDS = 0.01
// Frames are matched on a coarse grid (about 6 kHz for correlation, 12 kHz for offsets): well
// within speech's pitch range, and cheap enough to stretch a long paragraph on the main thread at
// the browser's 48 kHz.
const CORRELATION_RATE = 6000
const SEARCH_RATE = 12000
const UNITY_TOLERANCE = 0.005

export function isUnitySpeed(speed: number): boolean {
  return Math.abs(speed - 1) < UNITY_TOLERANCE
}

function hannWindow(length: number): Float32Array {
  const window = new Float32Array(length)
  for (let i = 0; i < length; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1))
  return window
}

/** Normalized by the candidate's energy, so a louder stretch of audio does not win just for being loud. */
function correlation(signal: Float32Array, a: number, b: number, length: number, stride: number): number {
  let sum = 0
  let energy = 0
  for (let i = 0; i < length; i += stride) {
    const candidate = signal[a + i]!
    sum += candidate * signal[b + i]!
    energy += candidate * candidate
  }
  return energy > 0 ? sum / Math.sqrt(energy) : 0
}

/** Picks, for each output frame, where in the input to read so frames join without phase clicks. */
function frameOffsets(guide: Float32Array, sampleRate: number, speed: number, frameLength: number): number[] {
  const synthesisHop = frameLength >> 1
  const analysisHop = synthesisHop * speed
  const lastStart = guide.length - frameLength
  const searchRadius = Math.round(sampleRate * SEARCH_SECONDS)
  const correlationStride = Math.max(1, Math.round(sampleRate / CORRELATION_RATE))
  const searchStride = Math.max(1, Math.round(sampleRate / SEARCH_RATE))
  const offsets = [0]
  let previous = 0
  for (let k = 1; ; k++) {
    const nominal = Math.round(k * analysisHop)
    if (nominal > lastStart) break
    const continuation = previous + synthesisHop
    let best = nominal
    if (continuation <= lastStart) {
      let bestScore = -Infinity
      const from = Math.max(0, nominal - searchRadius)
      const to = Math.min(lastStart, nominal + searchRadius)
      for (let candidate = from; candidate <= to; candidate += searchStride) {
        // Only the half that overlaps the previous frame decides how well they join.
        const score = correlation(guide, candidate, continuation, synthesisHop, correlationStride)
        if (score > bestScore) {
          bestScore = score
          best = candidate
        }
      }
    }
    offsets.push(best)
    previous = best
  }
  return offsets
}

/**
 * Stretches every channel by the same frame offsets so stereo stays in phase. The first half frame
 * and everything after the last frame's middle are copied straight from the input, so a block starts
 * and ends exactly as the provider's audio does, with nothing faded or cut.
 */
export function stretchChannels(channels: Float32Array[], sampleRate: number, speed: number): Float32Array[] {
  const first = channels[0]
  // A speed that is not a positive number would never advance through the input.
  if (!first || !(speed > 0) || !Number.isFinite(speed) || isUnitySpeed(speed)) return channels

  const frameLength = Math.max(4, Math.round(sampleRate * FRAME_SECONDS) & ~1)
  if (first.length < frameLength * 2) return channels

  const synthesisHop = frameLength >> 1
  const offsets = frameOffsets(first, sampleRate, speed, frameLength)
  const lastOffset = offsets[offsets.length - 1]!
  const lastAt = (offsets.length - 1) * synthesisHop
  const tailFrom = lastOffset + synthesisHop
  const outputLength = lastAt + synthesisHop + (first.length - tailFrom)
  const window = hannWindow(frameLength)

  return channels.map((input) => {
    const output = new Float32Array(outputLength)
    offsets.forEach((offset, k) => {
      const at = k * synthesisHop
      for (let i = 0; i < frameLength; i++) output[at + i]! += input[offset + i]! * window[i]!
    })
    output.set(input.subarray(0, synthesisHop), 0)
    output.set(input.subarray(tailFrom), lastAt + synthesisHop)
    return output
  })
}

export function stretchSpeech(ctx: BaseAudioContext, buffer: AudioBuffer, speed: number): AudioBuffer {
  if (isUnitySpeed(speed)) return buffer
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
  const stretched = stretchChannels(channels, buffer.sampleRate, speed)
  if (stretched === channels) return buffer
  const result = ctx.createBuffer(stretched.length, stretched[0]!.length, buffer.sampleRate)
  stretched.forEach((data, c) => result.copyToChannel(data as Float32Array<ArrayBuffer>, c))
  return result
}
