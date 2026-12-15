import assert from "node:assert/strict"
import test from "node:test"
import { CallAudioError, requestCallAudio, toCallAudioError } from "../capture/call-audio.js"

function withDisplayMedia(getDisplayMedia: unknown, run: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getDisplayMedia } } })
  return run().finally(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original)
    else delete (globalThis as { navigator?: unknown }).navigator
  })
}

test("a share without audio is refused and released", async () => {
  let stopped = 0
  const stream = { getAudioTracks: () => [], getTracks: () => [{ stop: () => (stopped += 1) }] }
  await withDisplayMedia(async () => stream, async () => {
    await assert.rejects(requestCallAudio(), (error: CallAudioError) => error.code === "no_audio")
  })
  assert.equal(stopped, 1)
})

test("a share with audio is returned as it came", async () => {
  const stream = { getAudioTracks: () => [{}], getTracks: () => [] }
  await withDisplayMedia(async () => stream, async () => {
    assert.equal(await requestCallAudio(), stream as unknown as MediaStream)
  })
})

test("a browser without screen sharing is unsupported", async () => {
  await withDisplayMedia(undefined, async () => {
    await assert.rejects(requestCallAudio(), (error: CallAudioError) => error.code === "unsupported")
  })
})

test("declining the prompt and a system block are told apart", () => {
  const rejection = (name: string, message: string) => Object.assign(new Error(message), { name })
  assert.equal(toCallAudioError(rejection("NotAllowedError", "Permission denied")).code, "cancelled")
  assert.equal(toCallAudioError(rejection("NotAllowedError", "Permission denied by system")).code, "blocked")
  assert.equal(toCallAudioError(rejection("AbortError", "x")).code, "failed")
})
