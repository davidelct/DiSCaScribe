/**
 * How the clinician wants the generated note laid out and how much it keeps.
 *
 * Two choices, the pair most scribes offer (DAX Copilot, Heidi, Freed, Nabla
 * and Abridge all have some form of both):
 * - style: narrative paragraphs, or bullet points throughout
 * - length: concise, or comprehensive
 *
 * Each of the four options has its own directive in the clinical-note
 * prompt, and every note is generated with one of each. Set in Settings, applied to every new note, and
 * recorded on the consultation so it is known afterwards which format a note
 * was written in.
 */

export type NoteStyle = "paragraphs" | "bullets"
export type NoteLength = "concise" | "comprehensive"

export interface NoteFormat {
  style: NoteStyle
  length: NoteLength
}

export const DEFAULT_NOTE_FORMAT: NoteFormat = { style: "paragraphs", length: "concise" }

/** Read a format from stored preferences or a request; anything unrecognised falls back to the default. */
export function parseNoteFormat(value: unknown): NoteFormat {
  const raw = (value && typeof value === "object" ? value : {}) as { style?: unknown; length?: unknown }
  return {
    style: raw.style === "bullets" ? "bullets" : DEFAULT_NOTE_FORMAT.style,
    length: raw.length === "comprehensive" ? "comprehensive" : DEFAULT_NOTE_FORMAT.length,
  }
}
