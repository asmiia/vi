/**
 * Music videos often start with an intro, so "video time = song time" is wrong by a few seconds. This measures the real shift by
 * comparing the beats (loudness onsets) of the song's audio with the video's own audio: the shift where they line up best wins.
 */

const HZ = 100 // onset envelope resolution: 10 ms

/** Loudness-onset curve: how much louder each 10 ms is than the one before it (beats and attacks show up, steady tone doesn't). */
export function onsets(samples: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.floor(sampleRate / HZ)
  const n = Math.floor(samples.length / hop)
  const env = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let j = i * hop; j < (i + 1) * hop; j++) sum += samples[j] * samples[j]
    env[i] = Math.sqrt(sum / hop)
  }
  const flux = new Float32Array(n)
  let mean = 0
  for (let i = 1; i < n; i++) {
    flux[i] = Math.max(0, Math.sqrt(env[i]) - Math.sqrt(env[i - 1])) // square roots: quiet and loud parts count alike
    mean += flux[i]
  }
  mean /= Math.max(1, n)
  for (let i = 0; i < n; i++) flux[i] = Math.max(0, flux[i] - mean) // keep only the clear attacks
  return flux
}

/**
 * Shift (seconds) such that  video time = song time + shift.  Compares the first `seconds` of the song against the video around it.
 * Returns null when no shift stands out clearly (different recordings, no beat).
 */
export function bestShift(song: Float32Array, video: Float32Array, maxShiftSec = 60, seconds = 90): { shift: number; strength: number } | null {
  const len = Math.min(song.length, seconds * HZ)
  const maxLag = maxShiftSec * HZ
  if (len < 10 * HZ || video.length < 10 * HZ) return null
  const scores: number[] = []
  let best = -Infinity
  let bestLag = 0
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0
    const from = Math.max(0, -lag)
    const to = Math.min(len, video.length - lag)
    for (let i = from; i < to; i++) sum += song[i] * video[i + lag]
    scores.push(sum)
    if (sum > best) { best = sum; bestLag = lag }
  }
  // how much does the winner stand out from the rest?
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length) || 1
  const strength = (best - mean) / sd
  return strength >= 7 ? { shift: bestLag / HZ, strength } : null
}

async function mono(url: string, rate = 22050): Promise<Float32Array> {
  const bytes = await (await fetch(url)).arrayBuffer()
  const buf = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes)
  const a = buf.getChannelData(0)
  if (buf.numberOfChannels < 2) return a
  const b = buf.getChannelData(1)
  const m = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) m[i] = (a[i] + b[i]) / 2
  return m
}

/** Shift of the video (its own soundtrack) against the song, or null if it can't be told. */
export async function measureShift(songUrl: string, videoUrl: string): Promise<{ shift: number; strength: number } | null> {
  const rate = 22050
  const [s, v] = await Promise.all([mono(songUrl, rate), mono(videoUrl, rate)])
  const r = bestShift(onsets(s, rate), onsets(v, rate))
  return r && Math.abs(r.shift) < 0.15 ? { shift: 0, strength: r.strength } : r // within 150 ms is "in step"
}
