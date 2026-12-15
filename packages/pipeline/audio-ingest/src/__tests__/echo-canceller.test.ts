import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { TARGET_SAMPLE_RATE } from "../capture/audio-processing.js"
import { CallEchoCanceller, ECHO_CANCELLER_WASM_PATH, type Canceller } from "../capture/echo-canceller.js"

const PACKAGE = "@ai-ecoverse/wasm-webrtc-audio-processing"
const packagedWasm = () => new Uint8Array(readFileSync(require.resolve(`${PACKAGE}/webrtc-audio-processing.wasm`)))

const side = (interleaved: Float32Array, channel: 0 | 1) => interleaved.filter((_, index) => index % 2 === channel)
const level = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)

/** Noise in bursts, as speech comes: on for `on` seconds out of every `every`, from `offset`. */
function bursts(seconds: number, offset: number, on: number, every: number, seed: number): Float32Array {
  let state = seed
  let smooth = 0
  return Float32Array.from({ length: seconds * TARGET_SAMPLE_RATE }, (_, index) => {
    state = (state * 1103515245 + 12345) % 2147483648
    smooth += 0.3 * (state / 1073741824 - 1 - smooth)
    const at = (index / TARGET_SAMPLE_RATE - offset + every) % every
    return at < on ? smooth * 0.4 : 0
  })
}

async function realCanceller(): Promise<CallEchoCanceller> {
  const { create } = await import("@ai-ecoverse/wasm-webrtc-audio-processing")
  return new CallEchoCanceller(create({ wasm: packagedWasm(), sampleRate: TARGET_SAMPLE_RATE }))
}

test("the app serves the same wasm the package ships", () => {
  assert.ok(readFileSync(`apps/web/public${ECHO_CANCELLER_WASM_PATH}`).equals(packagedWasm()))
})

test("the call's echo is removed and the person's own voice is kept", async () => {
  const seconds = 24
  const call = bursts(seconds, 0, 1.5, 4, 1)
  const own = bursts(seconds, 2, 1.5, 4, 2)
  const delay = Math.round(0.03 * TARGET_SAMPLE_RATE)
  const mic = own.map((sample, index) => sample + 0.7 * (call[index - delay] ?? 0) + 0.2 * (call[index - delay * 2] ?? 0))

  const canceller = await realCanceller()
  const out = new Float32Array(mic.length * 2)
  // The worklet's blocks, as they come out of the resampler.
  for (let at = 0; at < mic.length; at += 43) {
    out.set(canceller.process(mic.slice(at, at + 43), call.slice(at, at + 43)), at * 2)
  }
  canceller.destroy()

  // The last round of each, with the filter settled: the call at 20 s, the person at 22 s.
  const during = (samples: Float32Array, from: number) =>
    level(samples.slice((from + 0.2) * TARGET_SAMPLE_RATE, (from + 1.3) * TARGET_SAMPLE_RATE))
  assert.ok(during(side(out, 0), 20) < during(mic, 20) / 30, "echo at least 30 dB down")
  const kept = during(side(out, 0), 22) / during(mic, 22)
  assert.ok(kept > 0.7 && kept < 1.4, `own voice within 3 dB, was ${kept}`)
})

test("the call stays aligned with the delayed microphone, whatever the block sizes", () => {
  const latencySamples = 5
  let held = new Float32Array(latencySamples)
  const delayOnly: Canceller = {
    latencySamples,
    cancel(mic) {
      const all = Float32Array.from([...held, ...mic])
      held = all.slice(mic.length)
      return all.slice(0, mic.length)
    },
    destroy() {},
  }
  const canceller = new CallEchoCanceller(delayOnly)
  const signal = Float32Array.from({ length: 20 }, (_, index) => index + 1)
  const out = [[0, 2], [2, 3], [3, 14], [14, 20]].flatMap(([from, to]) => [
    ...canceller.process(signal.slice(from, to), signal.slice(from, to)),
  ])
  const expected = [0, 0, 0, 0, 0, ...signal.slice(0, 15)]
  assert.deepEqual([...side(Float32Array.from(out), 0)], expected)
  assert.deepEqual([...side(Float32Array.from(out), 1)], expected)
})

test("a canceller that fails leaves the microphone as it is", () => {
  const canceller = new CallEchoCanceller({
    latencySamples: 0,
    cancel() {
      throw new Error("trap")
    },
    destroy() {},
  })
  const mic = Float32Array.from([0.1, 0.2])
  assert.deepEqual(side(canceller.process(mic, new Float32Array(2)), 0), mic)
  assert.deepEqual(side(canceller.process(mic, new Float32Array(2)), 0), mic)
})
