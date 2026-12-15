/**
 * Taking the call's echo out of the microphone during an online call.
 *
 * Without headphones the microphone hears the call from the loudspeakers, and
 * the far side's words end up on both channels. The browser's own echo
 * cancellation cannot be relied on for this: in the pilot's calls the echo
 * was nearly as loud as the call itself. The recorder has what a canceller
 * needs, though: the call's clean audio, sample-aligned with the microphone.
 *
 * The canceller is AEC3 from WebRTC, the one browsers and meeting apps use,
 * compiled to WebAssembly. Given the call as its reference it removed every
 * repeated word from the pilot's recordings and kept the person's own speech.
 */

import { TARGET_SAMPLE_RATE, interleave } from "./audio-processing"

/** Served with the app; a copy of the file in the package, which a test compares. */
export const ECHO_CANCELLER_WASM_PATH = "/wasm/webrtc-audio-processing.wasm"
/** The recording must not wait on this for long: without it, it still records. */
const LOAD_TIMEOUT_MS = 5_000

/** The part of the WebRTC wrapper used here. */
export interface Canceller {
  /** How far the output runs behind the input, in samples. */
  readonly latencySamples: number
  cancel(mic: Float32Array, reference: Float32Array): Float32Array
  destroy(): void
}

/** Cleans a recording block by block, at the recording's sample rate. */
export class CallEchoCanceller {
  /** The end of the call's last block, held back so the two sides stay aligned. */
  private heldCall: Float32Array
  private canceller: Canceller | null

  constructor(canceller: Canceller) {
    this.canceller = canceller
    this.heldCall = new Float32Array(canceller.latencySamples)
  }

  /**
   * One block of both sides, as long as the input, interleaved microphone
   * then call. Both run `latencySamples` (18 ms) behind what went in.
   *
   * Should the canceller ever fail, the rest of the recording carries on
   * with the microphone as it is: an echo is better than a lost recording.
   */
  process(mic: Float32Array, call: Float32Array): Float32Array {
    const timeline = new Float32Array(this.heldCall.length + call.length)
    timeline.set(this.heldCall)
    timeline.set(call, this.heldCall.length)
    this.heldCall = timeline.slice(call.length)

    let cleaned = mic
    if (this.canceller) {
      try {
        cleaned = this.canceller.cancel(mic, call)
      } catch (error) {
        console.warn("[audio-recorder] echo cancellation stopped; recording the microphone as it is", error)
        this.canceller = null
      }
    }
    return interleave(cleaned, timeline.subarray(0, call.length))
  }

  destroy(): void {
    this.canceller?.destroy()
    this.canceller = null
  }
}

/** Ready a canceller for a new recording; null, with a warning, when it cannot be loaded. */
export async function loadCallEchoCanceller(): Promise<CallEchoCanceller | null> {
  try {
    const [{ create }, response] = await Promise.all([
      import("@ai-ecoverse/wasm-webrtc-audio-processing"),
      fetch(ECHO_CANCELLER_WASM_PATH, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) }),
    ])
    if (!response.ok) throw new Error(`${ECHO_CANCELLER_WASM_PATH} answered ${response.status}`)
    const wasm = await WebAssembly.compile(await response.arrayBuffer())
    return new CallEchoCanceller(create({ wasm, sampleRate: TARGET_SAMPLE_RATE }))
  } catch (error) {
    console.warn("[audio-recorder] echo cancellation unavailable; recording the microphone as it is", error)
    return null
  }
}
