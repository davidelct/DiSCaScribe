import assert from "node:assert/strict"
import test from "node:test"
import { transcribeWavBufferDetailed, transcriptFromDeepgramResponse } from "../providers/deepgram-transcriber.js"

/** One channel of a Deepgram response; each entry is [word, start, end]. */
function channel(...words: Array<[string, number, number]>) {
  return {
    alternatives: [
      {
        transcript: words.map(([word]) => word).join(" "),
        words: words.map(([word, start, end]) => ({ word, punctuated_word: word, start, end, confidence: 0.9 })),
      },
    ],
  }
}

const render = (...channels: unknown[]) => transcriptFromDeepgramResponse({ results: { channels } })

test("an online call asks for channels instead of a diarizer", async () => {
  let requested = new URL("https://example.com")
  const raw = { results: { channels: [channel(["Hello.", 0, 0.4]), channel(["Hi.", 0.6, 0.9])] } }
  const result = await transcribeWavBufferDetailed(Buffer.from("x"), "call.mp3", {
    apiKey: "test-key",
    diarize: true,
    multichannel: true,
    fetchFn: (async (url: string) => {
      requested = new URL(url)
      return new Response(JSON.stringify(raw), { status: 200 })
    }) as typeof fetch,
  })

  assert.equal(requested.searchParams.get("multichannel"), "true")
  assert.equal(requested.searchParams.get("diarize_model"), null)
  assert.equal(result.text, "Speaker 0: Hello.\nSpeaker 1: Hi.")
})

test("answers are slotted between questions asked in one breath", () => {
  const { text } = render(
    channel(["Any", 0, 0.2], ["pain?", 0.2, 0.5], ["Any", 1.0, 1.2], ["fever?", 1.2, 1.5]),
    channel(["No.", 0.6, 0.8], ["Yes.", 1.6, 1.8]),
  )
  assert.equal(text, "Speaker 0: Any pain?\nSpeaker 1: No.\nSpeaker 0: Any fever?\nSpeaker 1: Yes.")
})

test("an aside spoken over a sentence follows it and keeps its speaker", () => {
  const { text } = render(
    channel(["It", 0, 0.2], ["started", 0.2, 0.6], ["on", 0.6, 0.8], ["Monday.", 0.8, 1.2], ["Then", 1.3, 1.5], ["stopped.", 1.5, 1.9]),
    channel(["mhmm", 0.5, 0.7]),
  )
  assert.equal(text, "Speaker 0: It started on Monday.\nSpeaker 1: mhmm\nSpeaker 0: Then stopped.")
})

test("an unpunctuated pause leaves room for the other side", () => {
  const { text } = render(
    channel(["so", 0, 0.2], ["right", 3, 3.3]),
    channel(["Sorry?", 1, 1.4]),
  )
  assert.equal(text, "Speaker 0: so\nSpeaker 1: Sorry?\nSpeaker 0: right")
})

test("word spans index into the interleaved transcript", () => {
  const { text, words } = render(
    channel(["Any", 0, 0.2], ["pain?", 0.2, 0.5], ["Any", 1.0, 1.2], ["fever?", 1.2, 1.5]),
    channel(["No.", 0.6, 0.8]),
  )
  assert.deepEqual(
    words.map((span) => text.slice(span.start, span.end)),
    ["Any", "pain?", "No.", "Any", "fever?"],
  )
})

test("a side that never spoke leaves the other side's transcript whole", () => {
  assert.equal(render({ alternatives: [{ transcript: "", words: [] }] }, channel(["Hello?", 0, 0.4])).text, "Speaker 1: Hello?")
  assert.equal(render({ alternatives: [] }, { alternatives: [] }).text, "")
})
