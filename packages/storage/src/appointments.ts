/**
 * The practice's appointment book: who is booked in, when and for how long.
 *
 * The schedule is one small JSON document. The server keeps it in the Box
 * archive (schedule.json, see apps/web/src/lib/schedule) so every browser
 * sees the same book and edits persist; when Box is not configured (local
 * development) the browser keeps its own copy instead. This module is the
 * shape of that document and the rules both sides apply to it.
 *
 * Times are surgery wall-clock times with no zone ("2026-12-07T09:30"): an
 * appointment at half past nine is at half past nine whichever laptop shows
 * it.
 *
 * Reasons stay administrative ("Review appointment"), never a presenting
 * complaint: what the patient has come about is what the clinician uncovers
 * in the consultation, and the study measures that reasoning (see patients.ts).
 */

import { PATIENTS, getPatient } from "./patients"

export interface Appointment {
  id: string
  /** A patient on the register (patients.ts). */
  patient_id: string
  /** Local start, "YYYY-MM-DDTHH:mm". */
  start: string
  duration_minutes: number
  reason: string
}

export interface Schedule {
  version: 1
  appointments: Appointment[]
  updated_at: string
}

export type AppointmentInput = Omit<Appointment, "id">

export const APPOINTMENT_DURATIONS = [10, 15, 20, 30, 45, 60] as const
export const DEFAULT_APPOINTMENT_REASON = "GP appointment"
const MAX_REASON_LENGTH = 120
const START_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** "YYYY-MM-DD" for a Date, in its local time. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A local start string from a day and minutes past midnight. */
export function startAt(day: Date, minutes: number): string {
  return `${dayKey(day)}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

export function appointmentDay(appointment: Pick<Appointment, "start">): string {
  return appointment.start.slice(0, 10)
}

/** Minutes past midnight at which the appointment starts. */
export function appointmentStartMinutes(appointment: Pick<Appointment, "start">): number {
  return Number(appointment.start.slice(11, 13)) * 60 + Number(appointment.start.slice(14, 16))
}

function isRealStart(value: string): boolean {
  const match = START_PATTERN.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute] = match.slice(1).map(Number)
  if (hour > 23 || minute > 59) return false
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

/**
 * Check a new appointment as it arrives from a form or a request body.
 * Returns the cleaned input, or the reason it cannot be booked.
 */
export function parseAppointmentInput(value: unknown): { ok: true; input: AppointmentInput } | { ok: false; error: string } {
  if (!value || typeof value !== "object") return { ok: false, error: "An appointment is required" }
  const raw = value as Record<string, unknown>
  if (typeof raw.patient_id !== "string" || !getPatient(raw.patient_id)) {
    return { ok: false, error: "Choose a patient from the register" }
  }
  if (typeof raw.start !== "string" || !isRealStart(raw.start)) {
    return { ok: false, error: "Choose a date and time" }
  }
  const duration = Number(raw.duration_minutes)
  if (!Number.isInteger(duration) || duration < 5 || duration > 240) {
    return { ok: false, error: "Duration must be between 5 minutes and 4 hours" }
  }
  const reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, MAX_REASON_LENGTH) : ""
  return {
    ok: true,
    input: { patient_id: raw.patient_id, start: raw.start, duration_minutes: duration, reason: reason || DEFAULT_APPOINTMENT_REASON },
  }
}

function isAppointment(value: unknown): value is Appointment {
  if (!value || typeof value !== "object") return false
  const raw = value as Record<string, unknown>
  return typeof raw.id === "string" && raw.id.length > 0 && parseAppointmentInput(raw).ok
}

export function sortAppointments(appointments: Appointment[]): Appointment[] {
  return [...appointments].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
}

/**
 * Read a stored schedule document. Entries that no longer make sense (a
 * patient since removed from the register, a hand-edited bad time) are
 * dropped rather than failing the whole book. Null when it is not a schedule.
 */
export function parseSchedule(value: unknown): Schedule | null {
  if (!value || typeof value !== "object") return null
  const raw = value as { appointments?: unknown; updated_at?: unknown }
  if (!Array.isArray(raw.appointments)) return null
  return {
    version: 1,
    appointments: sortAppointments(raw.appointments.filter(isAppointment)),
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "",
  }
}

export function newAppointmentId(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 10)
      : Math.random().toString(36).slice(2, 12)
  return `a-${random}`
}

export function withAppointment(schedule: Schedule, input: AppointmentInput, now: Date = new Date()): { schedule: Schedule; appointment: Appointment } {
  const appointment: Appointment = { id: newAppointmentId(), ...input }
  return {
    appointment,
    schedule: { version: 1, appointments: sortAppointments([...schedule.appointments, appointment]), updated_at: now.toISOString() },
  }
}

export function withoutAppointment(schedule: Schedule, id: string, now: Date = new Date()): Schedule {
  return { version: 1, appointments: schedule.appointments.filter((a) => a.id !== id), updated_at: now.toISOString() }
}

/** Other appointments whose time overlaps the given slot on the same day. */
export function overlappingAppointments(
  appointments: Appointment[],
  slot: Pick<Appointment, "start" | "duration_minutes">,
): Appointment[] {
  if (!isRealStart(slot.start)) return []
  const day = appointmentDay(slot)
  const from = appointmentStartMinutes(slot)
  const to = from + slot.duration_minutes
  return appointments.filter((other) => {
    if (appointmentDay(other) !== day) return false
    const otherFrom = appointmentStartMinutes(other)
    return otherFrom < to && from < otherFrom + other.duration_minutes
  })
}

/** Monday of the week `date` falls in, at midnight. */
export function startOfWeek(date: Date): Date {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  return monday
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  next.setDate(next.getDate() + days)
  return next
}

/**
 * The mock book a new schedule starts with: this week and next, Monday to
 * Friday, a few appointments a day spread across the register. Built from
 * the day the schedule is first opened so the calendar never opens empty.
 * [weekday offset from this Monday, start (minutes past midnight), minutes, patient index, reason]
 */
const SEED: Array<[number, number, number, number, string]> = [
  [0, 9 * 60, 15, 0, "GP appointment"],
  [0, 10 * 60 + 30, 15, 2, "New patient check"],
  [0, 14 * 60, 20, 1, "Review appointment"],
  [1, 9 * 60 + 30, 15, 1, "GP appointment"],
  [1, 11 * 60, 30, 0, "Annual review"],
  [2, 8 * 60 + 45, 15, 2, "GP appointment"],
  [2, 15 * 60 + 30, 10, 0, "Telephone follow-up"],
  [3, 10 * 60, 20, 1, "Medication review"],
  [3, 13 * 60 + 30, 15, 2, "Review appointment"],
  [4, 9 * 60 + 15, 15, 0, "GP appointment"],
  [4, 11 * 60 + 30, 15, 1, "Telephone follow-up"],
  [7, 9 * 60, 15, 2, "GP appointment"],
  [8, 10 * 60 + 15, 20, 0, "Review appointment"],
  [9, 14 * 60 + 30, 15, 1, "GP appointment"],
  [10, 9 * 60 + 45, 30, 2, "Annual review"],
  [11, 16 * 60, 10, 0, "Telephone follow-up"],
]

export function seedSchedule(today: Date = new Date()): Schedule {
  const monday = startOfWeek(today)
  const appointments = SEED.map(([offset, minutes, duration, patientIndex, reason], index): Appointment => ({
    id: `a-seed-${String(index + 1).padStart(2, "0")}`,
    patient_id: PATIENTS[patientIndex % PATIENTS.length].id,
    start: startAt(addDays(monday, offset), minutes),
    duration_minutes: duration,
    reason,
  }))
  return { version: 1, appointments: sortAppointments(appointments), updated_at: today.toISOString() }
}

// ── Browser side ──────────────────────────────────────────────────────────────

const API = "/api/schedule"
const LOCAL_KEY = "openscribe_schedule"

/** Where the book being shown lives: the shared Box copy, or this browser only. */
export type ScheduleSource = "box" | "local"

export interface LoadedSchedule {
  schedule: Schedule
  source: ScheduleSource
}

function readLocal(): Schedule {
  try {
    const stored = parseSchedule(JSON.parse(window.localStorage.getItem(LOCAL_KEY) ?? "null"))
    if (stored) return stored
  } catch {
    // Unreadable copy: start the book again below.
  }
  const seeded = seedSchedule()
  writeLocal(seeded)
  return seeded
}

function writeLocal(schedule: Schedule): void {
  window.localStorage.setItem(LOCAL_KEY, JSON.stringify(schedule))
}

/**
 * One request to the schedule API. Resolves to the schedule the server now
 * holds, or null when the server has nowhere to keep one (503
 * store_unconfigured), which sends the caller to the local copy. Any other
 * failure throws: a Box outage must not silently fork the book into a
 * browser-only one.
 */
async function request(path: string, init?: RequestInit): Promise<Schedule | null> {
  const res = await fetch(`${API}${path}`, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  })
  const body = (await res.json().catch(() => null)) as { schedule?: unknown; error?: { code?: string; message?: string } } | null
  if (res.status === 503 && body?.error?.code === "store_unconfigured") return null
  if (!res.ok) throw new Error(body?.error?.message || `Schedule request failed (${res.status})`)
  const schedule = parseSchedule(body?.schedule)
  if (!schedule) throw new Error("The server returned an unreadable schedule")
  return schedule
}

export async function loadSchedule(): Promise<LoadedSchedule> {
  const shared = await request("")
  return shared ? { schedule: shared, source: "box" } : { schedule: readLocal(), source: "local" }
}

export async function bookAppointment(input: AppointmentInput): Promise<LoadedSchedule> {
  // The same check the server makes, so the local book holds what Box would.
  const parsed = parseAppointmentInput(input)
  if (!parsed.ok) throw new Error(parsed.error)
  const shared = await request("", { method: "POST", body: JSON.stringify(parsed.input) })
  if (shared) return { schedule: shared, source: "box" }
  const { schedule } = withAppointment(readLocal(), parsed.input)
  writeLocal(schedule)
  return { schedule, source: "local" }
}

export async function cancelAppointment(id: string): Promise<LoadedSchedule> {
  const shared = await request(`?id=${encodeURIComponent(id)}`, { method: "DELETE" })
  if (shared) return { schedule: shared, source: "box" }
  const schedule = withoutAppointment(readLocal(), id)
  writeLocal(schedule)
  return { schedule, source: "local" }
}
