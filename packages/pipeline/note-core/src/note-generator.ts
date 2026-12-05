import { runLLMRequest, prompts } from "../../../llm/src/index"
import { toPipelineStageError } from "../../shared/src/error"
import {
  extractMarkdownFromResponse,
  normalizeMarkdownSections,
  stripDocumentTitle,
  createEmptyMarkdownNote
} from "./clinical-models/markdown-note"
import { DEFAULT_NOTE_FORMAT, type NoteFormat } from "../../shared/src/note-format"
import { debugLog, debugLogPHI, debugError, debugWarn } from "../../../storage/src/index"

export interface ClinicalNoteRequest {
  transcript: string
  patient_name: string
  visit_reason: string
  /** Layout and length preference; absent means the default format. */
  format?: NoteFormat
  apiKey?: string
}

export async function createClinicalNoteText(params: ClinicalNoteRequest): Promise<string> {
  const { transcript, patient_name, visit_reason, apiKey } = params
  const format = params.format ?? DEFAULT_NOTE_FORMAT

  debugLog("=".repeat(80))
  debugLog("GENERATING CLINICAL NOTE (MARKDOWN)")
  debugLog("=".repeat(80))
  debugLogPHI(`Patient Name: ${patient_name || "Not provided"}`)
  debugLogPHI(`Visit Reason: ${visit_reason || "Not provided"}`)
  debugLog(`Transcript length: ${transcript.length} characters`)

  if (!transcript || transcript.trim().length === 0) {
    debugLog("⚠️  Transcript is empty - returning empty note structure")
    const emptyNote = createEmptyMarkdownNote()
    debugLog("=".repeat(80))
    debugLog("FINAL CLINICAL NOTE (EMPTY):")
    debugLog("-".repeat(80))
    debugLogPHI(emptyNote)
    debugLog("-".repeat(80))
    debugLog("=".repeat(80))
    return emptyNote
  }

  debugLog("📝 Transcript being used for note generation:")
  debugLog("-".repeat(80))
  debugLogPHI(transcript)
  debugLog("-".repeat(80))

  // Use versioned SOAP prompt
  const systemPrompt = prompts.clinicalNote.currentVersion.getSystemPrompt(format)
  const userPrompt = prompts.clinicalNote.currentVersion.getUserPrompt({
    transcript,
    patient_name,
    visit_reason,
  })

  try {
    debugLog("🤖 Calling LLM to generate markdown clinical note...")
    debugLog(`📌 Using prompt version: ${prompts.clinicalNote.currentVersion.PROMPT_VERSION}`)
    debugLog(`🧾 Note format: ${format.style}, ${format.length}`)
    debugLog(`🤖 Model: ${prompts.clinicalNote.currentVersion.MODEL_OPTIMIZED_FOR}`)
    
    const text = await runLLMRequest({
      system: systemPrompt,
      prompt: userPrompt,
      model: prompts.clinicalNote.currentVersion.MODEL_OPTIMIZED_FOR,
      apiKey,
    })

    // The model writes the note itself, so bring the response back to the
    // canonical shape: unwrap any code fence, drop a stray document title, and
    // normalize heading variants (e.g. "## S") to the four SOAP headings the
    // section renderer expects.
    const normalizedMarkdown = normalizeMarkdownSections(
      stripDocumentTitle(extractMarkdownFromResponse(text)),
    )

    debugLog("=".repeat(80))
    debugLog("FINAL CLINICAL NOTE:")
    debugLog("=".repeat(80))
    debugLogPHI(normalizedMarkdown)
    debugLog("=".repeat(80))

    return normalizedMarkdown
  } catch (error) {
    debugError("❌ Failed to generate clinical note:", error)
    debugWarn("⚠️  Propagating note generation error")
    throw toPipelineStageError(error, {
      code: "note_generation_error",
      message: "Failed to generate clinical note",
      recoverable: true,
    })
  }
}
