/**
 * Archive one consultation to the configured storage backend, in two phases.
 *
 * Lays out a self-contained, analyzable container per consultation (a Box
 * folder):
 *
 *   <container>/
 *     audio.wav            the consult recording (omitted if unavailable)
 *     transcript.txt       Deepgram transcript, diarized (Speaker N: …)
 *     raw_transcript.json  Deepgram's full response (word timings, confidence)
 *     note_v0.md           Claude-generated SOAP note (v0 = as generated)
 *     note_v<N>.md         each saved user edit lands as the next version
 *     metadata.json        structured sidecar tying it all together
 *     test_requests.json   tests the clinician requested (written on its own,
 *                          whenever the requests change; see archiveTestRequests)
 *
 * The two phases exist because the artifacts become available in different
 * requests, and on serverless the safe rule is "upload from the request that
 * holds the bytes" (in-memory state is not shared across function instances):
 *
 *   - Phase 1 (archiveTranscriptionArtifacts) runs inside the transcription
 *     request, which physically holds the audio and the raw Deepgram JSON.
 *   - Phase 2 (archiveNoteAndMetadata) runs once the clinical note exists, and
 *     writes note.md plus the metadata.json manifest.
 *
 * Both phases derive the same container name from (createdAt, encounterId) and
 * uploads are idempotent (Box writes a new version on re-upload), so
 * they compose regardless of order or which instance each runs on.
 *
 * The container name deliberately avoids PHI (uses the encounter id, not the
 * patient name); identifying detail lives inside metadata.json within the
 * access-controlled container.
 */

import type { StorageClient, StorageFileRef } from "./types"

const METADATA_SCHEMA_VERSION = 1

function datePrefix(iso: string): string {
  // YYYY-MM-DD from an ISO timestamp. Both phases must agree on this, so an
  // empty/invalid value resolves to a fixed sentinel rather than anything
  // request-specific (e.g. the archival time), which would diverge per phase.
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  if (match) return match[1]
  const trimmed = iso.trim()
  return trimmed ? trimmed.slice(0, 10) : "undated"
}

function containerNameFor(createdAt: string, encounterId: string): string {
  return `${datePrefix(createdAt)}_${encounterId}`
}

function audioExtension(filename: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(filename)
  return match ? `.${match[1].toLowerCase()}` : ".wav"
}

export interface ArchiveAudioInput {
  buffer: Buffer
  contentType: string
  filename: string
}

// ---------------------------------------------------------------------------
// Phase 1 — heavy artifacts, uploaded from the transcription request.
// ---------------------------------------------------------------------------

export interface ArchiveTranscriptionInput {
  client: StorageClient
  encounterId: string
  /** Encounter creation timestamp; only the date is used (for the container name). */
  createdAt: string
  transcriptText: string
  rawTranscript?: unknown
  audio?: ArchiveAudioInput
}

export interface TranscriptionArchiveResult {
  folderId: string
  folderUrl: string
  /** Names of the files written in this phase. */
  uploaded: string[]
}

/**
 * Upload the audio, raw Deepgram JSON, and diarized transcript to the consult's
 * container. Creates (or reuses) the container and writes each artifact,
 * overwriting any prior copy.
 */
export async function archiveTranscriptionArtifacts(
  input: ArchiveTranscriptionInput,
): Promise<TranscriptionArchiveResult> {
  const { client } = input
  const containerId = await client.ensureContainer(
    containerNameFor(input.createdAt, input.encounterId),
  )
  const existing = await client.listFiles(containerId)

  const jobs: Array<{ name: string; data: Buffer; contentType: string }> = []
  if (input.audio) {
    jobs.push({
      name: `audio${audioExtension(input.audio.filename)}`,
      data: input.audio.buffer,
      contentType: input.audio.contentType,
    })
  }
  if (input.transcriptText) {
    jobs.push({
      name: "transcript.txt",
      data: Buffer.from(input.transcriptText, "utf8"),
      contentType: "text/plain; charset=utf-8",
    })
  }
  if (input.rawTranscript !== undefined && input.rawTranscript !== null) {
    jobs.push({
      name: "raw_transcript.json",
      data: Buffer.from(JSON.stringify(input.rawTranscript, null, 2), "utf8"),
      contentType: "application/json",
    })
  }

  const uploaded = await Promise.all(
    jobs.map(async (job) => {
      await client.uploadFile(containerId, job.name, job.data, job.contentType, existing.get(job.name)?.id)
      return job.name
    }),
  )

  return { folderId: containerId, folderUrl: client.containerUrl(containerId), uploaded }
}

// ---------------------------------------------------------------------------
// Stimulated recall — recall-interview audio + session data, uploaded when the
// clinician finishes a recall session (any time after the consultation).
// ---------------------------------------------------------------------------

export interface ArchiveRecallInput {
  client: StorageClient
  encounterId: string
  /** Encounter creation timestamp; only the date is used (for the container name). */
  createdAt: string
  /** The recall-interview recording. */
  audio?: ArchiveAudioInput
  /** Recall session data (hypotheses + cue ratings), stored as JSON. */
  session?: unknown
}

/**
 * Upload the stimulated-recall artifacts to the consultation's container:
 * recall_audio.<ext> (the recorded recall interview) and recall_session.json
 * (hypotheses + cue ratings). Overwrites prior copies, so a re-run recall
 * session replaces the previous one.
 */
export async function archiveRecallArtifacts(input: ArchiveRecallInput): Promise<TranscriptionArchiveResult> {
  const { client } = input
  const containerId = await client.ensureContainer(
    containerNameFor(input.createdAt, input.encounterId),
  )
  const existing = await client.listFiles(containerId)

  const jobs: Array<{ name: string; data: Buffer; contentType: string }> = []
  if (input.audio) {
    jobs.push({
      name: `recall_audio${audioExtension(input.audio.filename)}`,
      data: input.audio.buffer,
      contentType: input.audio.contentType,
    })
  }
  if (input.session !== undefined && input.session !== null) {
    jobs.push({
      name: "recall_session.json",
      data: Buffer.from(JSON.stringify(input.session, null, 2), "utf8"),
      contentType: "application/json",
    })
  }

  const uploaded = await Promise.all(
    jobs.map(async (job) => {
      await client.uploadFile(containerId, job.name, job.data, job.contentType, existing.get(job.name)?.id)
      return job.name
    }),
  )

  return { folderId: containerId, folderUrl: client.containerUrl(containerId), uploaded }
}

// ---------------------------------------------------------------------------
// Phase 2 — note + metadata manifest, uploaded once the note exists.
// ---------------------------------------------------------------------------

export interface ArchiveNoteInput {
  client: StorageClient
  encounterId: string
  sessionId: string
  createdAt: string
  archivedAt: string
  patient: { name: string; id: string; nhsNumber?: string }
  visitReason: string
  language: string
  /** Capture mode (scribed | recording_only); absent from consultations archived before it was recorded. */
  mode?: string
  recordingDurationSeconds?: number
  /**
   * How the recording was captured. Recorded so recordings made with and
   * without the browser's microphone processing can be told apart afterwards;
   * absent for uploaded files and for recordings from before the setting.
   * An "online_call" has one side per channel, and its `Speaker N` is the
   * channel rather than the diarizer's reading of the voices.
   */
  capture?: { microphoneProcessing?: "browser" | "raw"; source?: "room" | "online_call" }
  transcription: {
    provider: string
    model: string
    diarized: boolean
    /**
     * Keyterm vocabulary actually applied to this recording. Recorded per
     * consultation because it is a client-side setting: without this there is
     * no way, afterwards, to tell which vocabulary shaped which transcript.
     */
    keyterms?: string[]
  }
  /**
   * Absent for consultations that have no note yet.
   * `version` 0 is the first note (generated, or written by the clinician in
   * recording-only mode); each saved edit increments it. `approved` marks the
   * version filed to the patient record — it is additionally written as
   * note_approved.md so the filed note is unambiguous in the container.
   */
  note?: {
    text: string
    model: string
    format: string
    version: number
    approved?: boolean
    /** Provenance of this version: generated | manual | edited | approved. */
    source?: string
    /**
     * Layout and length the generated note was asked for (a Settings choice
     * at the time). Absent for hand-written notes and for notes generated
     * before the setting existed, which were paragraphs and concise.
     */
    preferences?: { style: string; length: string }
  }
  /** Used only to backfill transcript.txt if phase 1 did not write it. */
  transcriptText: string
  /** The consultation this one is a copy of, for a duplicate made to run another recall. */
  duplicatedFrom?: string
}

export interface ArchiveResult {
  folderId: string
  folderUrl: string
  files: Record<string, StorageFileRef>
  /** Every artifact present in the container after this phase. */
  artifacts: string[]
}

/** note_v<N>.md — every note version archived for this consultation. */
const NOTE_VERSION_PATTERN = /^note_v(\d+)\.md$/

/** Note artifacts present in the container, newest version last. */
function noteVersionFiles(present: Iterable<string>): string[] {
  return [...present]
    .filter((name) => NOTE_VERSION_PATTERN.test(name))
    .sort((a, b) => Number(NOTE_VERSION_PATTERN.exec(a)![1]) - Number(NOTE_VERSION_PATTERN.exec(b)![1]))
}

/**
 * Write the note (when one exists — recording-only consultations have none)
 * and the metadata.json manifest to the consult's container. Each note version
 * lands as its own immutable note_v<N>.md (v0 = generated, v1+ = user edits);
 * the manifest points `files.note` at the newest version. The manifest
 * reflects which artifacts actually landed (phase 1 may have partially failed
 * or not run), and transcript.txt is backfilled here if it is missing.
 */
export async function archiveNoteAndMetadata(input: ArchiveNoteInput): Promise<ArchiveResult> {
  const { client } = input
  const containerId = await client.ensureContainer(
    containerNameFor(input.createdAt, input.encounterId),
  )
  const existing = await client.listFiles(containerId)

  const files: Record<string, StorageFileRef> = {}

  if (input.note) {
    const noteName = `note_v${input.note.version}.md`
    files[noteName] = await client.uploadFile(
      containerId,
      noteName,
      Buffer.from(input.note.text, "utf8"),
      "text/markdown; charset=utf-8",
      existing.get(noteName)?.id,
    )
    if (input.note.approved) {
      files["note_approved.md"] = await client.uploadFile(
        containerId,
        "note_approved.md",
        Buffer.from(input.note.text, "utf8"),
        "text/markdown; charset=utf-8",
        existing.get("note_approved.md")?.id,
      )
    }
  }

  // Backfill the transcript if phase 1 never wrote it (it failed, or this
  // consult came through a path that skipped phase 1).
  if (!existing.has("transcript.txt") && input.transcriptText) {
    files["transcript.txt"] = await client.uploadFile(
      containerId,
      "transcript.txt",
      Buffer.from(input.transcriptText, "utf8"),
      "text/plain; charset=utf-8",
    )
  }

  // Truth comes from the container, not from what we expected to upload.
  const present = new Set<string>([...existing.keys(), ...Object.keys(files)])
  const audioName = [...present].find((name) => /^audio\./.test(name)) ?? null
  const noteVersions = noteVersionFiles(present)
  const latestNote = noteVersions.at(-1) ?? null

  const metadata = {
    schemaVersion: METADATA_SCHEMA_VERSION,
    encounterId: input.encounterId,
    sessionId: input.sessionId,
    createdAt: input.createdAt,
    archivedAt: input.archivedAt,
    patient: { name: input.patient.name, id: input.patient.id, nhsNumber: input.patient.nhsNumber ?? null },
    visitReason: input.visitReason,
    language: input.language,
    mode: input.mode ?? null,
    recordingDurationSeconds: input.recordingDurationSeconds ?? null,
    capture: {
      microphoneProcessing: input.capture?.microphoneProcessing ?? null,
      source: input.capture?.source ?? null,
    },
    duplicatedFrom: input.duplicatedFrom ?? null,
    transcription: input.transcription,
    note: input.note
      ? {
          model: input.note.model,
          format: input.note.format,
          version: input.note.version,
          approved: Boolean(input.note.approved),
          source: input.note.source ?? null,
          preferences: input.note.preferences ?? null,
        }
      : null,
    files: {
      audio: audioName,
      transcript: present.has("transcript.txt") ? "transcript.txt" : null,
      rawTranscript: present.has("raw_transcript.json") ? "raw_transcript.json" : null,
      note: latestNote,
      noteVersions,
      noteApproved: present.has("note_approved.md") ? "note_approved.md" : null,
      metadata: "metadata.json",
    },
  }

  files["metadata.json"] = await client.uploadFile(
    containerId,
    "metadata.json",
    Buffer.from(JSON.stringify(metadata, null, 2), "utf8"),
    "application/json",
    existing.get("metadata.json")?.id,
  )

  present.add("metadata.json")
  return { folderId: containerId, folderUrl: client.containerUrl(containerId), files, artifacts: [...present] }
}

// ---------------------------------------------------------------------------
// Test requests — the tests the clinician picked, uploaded whenever the
// selection is saved (at any point in the consultation, recorded or not).
// ---------------------------------------------------------------------------

export interface ArchiveTestRequestsInput {
  client: StorageClient
  encounterId: string
  /** Encounter creation timestamp; only the date is used (for the container name). */
  createdAt: string
  /** test_requests.json as built by buildTestRequestsArchive. */
  document: unknown
}

/**
 * Upload test_requests.json to the consultation's container, overwriting the
 * prior copy: the file always holds the current selection, each request
 * stamped with when it was made.
 */
export async function archiveTestRequests(input: ArchiveTestRequestsInput): Promise<TranscriptionArchiveResult> {
  const { client } = input
  const containerId = await client.ensureContainer(containerNameFor(input.createdAt, input.encounterId))
  const existing = await client.listFiles(containerId)
  await client.uploadFile(
    containerId,
    "test_requests.json",
    Buffer.from(JSON.stringify(input.document, null, 2), "utf8"),
    "application/json",
    existing.get("test_requests.json")?.id,
  )
  return { folderId: containerId, folderUrl: client.containerUrl(containerId), uploaded: ["test_requests.json"] }
}
