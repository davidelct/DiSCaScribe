/**
 * Capturing the far side of an online call.
 *
 * The microphone hears only the person at this computer, so for a
 * consultation held over Zoom, Teams or Meet the recorder also takes the
 * computer's own audio through the browser's screen-sharing prompt. The two
 * are kept on separate channels all the way to transcription: who spoke is
 * then known from the channel and nobody has to be told apart by voice.
 *
 * The prompt is the browser's and cannot be skipped or pre-filled: the user
 * picks the tab or screen the call is in and leaves its audio switched on.
 * Chrome and Edge are the only browsers that hand over audio.
 */

/** Position of each side in a two-channel call recording. */
export const MICROPHONE_CHANNEL = 0
export const CALL_CHANNEL = 1

/**
 * Where the call audio stands while recording: nothing heard from it yet,
 * heard, or cut off (the user pressed the browser's "Stop sharing", or the
 * shared tab was closed) with only the microphone still being recorded.
 */
export type CallAudioStatus = "waiting" | "heard" | "lost"

export type CallAudioErrorCode = "cancelled" | "blocked" | "no_audio" | "unsupported" | "failed"

const MESSAGES: Record<CallAudioErrorCode, string> = {
  cancelled: "Sharing was cancelled, so the recording did not start.",
  blocked:
    "The computer is not letting the browser record the screen. Allow it under Screen Recording in the system's privacy settings, then try again.",
  no_audio:
    "The meeting was shared without its sound. Try again, and keep the audio option on when you choose the tab. This needs Chrome or Edge.",
  unsupported: "This browser cannot record a call's audio. Use Chrome or Edge on a computer.",
  failed: "The call's audio could not be captured. Please try again.",
}

export class CallAudioError extends Error {
  constructor(public readonly code: CallAudioErrorCode) {
    super(MESSAGES[code])
    this.name = "CallAudioError"
  }
}

/** Sort a getDisplayMedia rejection into something the user can act on. */
export function toCallAudioError(error: unknown): CallAudioError {
  if (error instanceof CallAudioError) return error
  const { name = "", message = "" } = (error ?? {}) as { name?: string; message?: string }
  if (name === "NotAllowedError") {
    // Chrome uses one name for both and only the message tells them apart.
    return new CallAudioError(/system/i.test(message) ? "blocked" : "cancelled")
  }
  return new CallAudioError(name === "NotSupportedError" ? "unsupported" : "failed")
}

/** Options Chrome understands and TypeScript's DOM types do not list yet. */
interface CallCaptureOptions extends DisplayMediaStreamOptions {
  systemAudio?: "include" | "exclude"
  windowAudio?: "system" | "window" | "exclude"
  selfBrowserSurface?: "include" | "exclude"
}

/**
 * Show the sharing prompt and return the chosen stream, audio guaranteed.
 * Must be called straight from a click: browsers refuse it otherwise.
 *
 * The API will not share audio without a picture, so the stream has a video
 * track. Nothing reads it; it stays alive only because ending it can end the
 * share. Do not ask for a low frame rate to save work: at 1 fps Chrome waits
 * for a first frame that a still window (a call with cameras off) never
 * draws, and the share fails with "Timeout starting video source".
 */
export async function requestCallAudio(): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    throw new CallAudioError("unsupported")
  }
  const options: CallCaptureOptions = {
    // Opens the prompt on the list of tabs; windows and screens stay a click away.
    video: { displaySurface: "browser" },
    // The call is already clean, processed audio; a second pass only hurts it.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: "include",
    windowAudio: "system",
    selfBrowserSurface: "exclude",
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(options)
  } catch (error) {
    throw toCallAudioError(error)
  }
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((track) => track.stop())
    throw new CallAudioError("no_audio")
  }
  return stream
}
