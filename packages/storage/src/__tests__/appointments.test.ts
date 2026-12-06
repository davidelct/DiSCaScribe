import assert from "node:assert/strict"
import test from "node:test"
import {
  parseAppointmentInput,
  parseSchedule,
  occurrencesInWeek,
  readStoredSchedule,
  seedSchedule,
  startOfWeek,
  withAppointment,
  withUpdatedAppointment,
  withoutAppointment,
  type Appointment,
} from "../appointments.js"
import { PATIENTS, getPatient } from "../patients.js"

const PATIENT = PATIENTS[0].id

test("the seeded book is one working week of weekly appointments for registered patients", () => {
  const wednesday = new Date(2026, 11, 9, 15, 0)
  const { appointments } = seedSchedule(wednesday)
  assert.ok(appointments.length > 10)
  assert.equal(appointments[0].start, "2026-12-07T09:00")
  for (const appointment of appointments) {
    assert.ok(getPatient(appointment.patient_id))
    assert.equal(appointment.repeat, "weekly")
    assert.ok(appointment.start >= "2026-12-07" && appointment.start < "2026-12-12", `${appointment.start} is Monday to Friday`)
  }
  assert.equal(new Set(appointments.map((a) => a.id)).size, appointments.length)
})

test("a weekly appointment occurs in every week from its start on, a one-off only in its own", () => {
  const book: Appointment[] = [
    { id: "a-w", patient_id: PATIENT, start: "2026-12-09T10:00", duration_minutes: 15, reason: "", repeat: "weekly" },
    { id: "a-1", patient_id: PATIENT, start: "2026-12-10T11:00", duration_minutes: 15, reason: "" },
  ]
  const starts = (monday: Date) => occurrencesInWeek(book, monday).map((a) => `${a.id} ${a.start}`)
  assert.deepEqual(starts(new Date(2026, 11, 7)), ["a-w 2026-12-09T10:00", "a-1 2026-12-10T11:00"])
  assert.deepEqual(starts(new Date(2026, 11, 14)), ["a-w 2026-12-16T10:00"])
  assert.deepEqual(starts(new Date(2027, 0, 4)), ["a-w 2027-01-06T10:00"])
  assert.deepEqual(starts(new Date(2026, 10, 30)), [])
})

test("a book from before repeats swaps its dated mock entries for weekly ones and keeps the rest", () => {
  const old = {
    version: 1,
    updated_at: "",
    appointments: [
      { id: "a-seed-01", patient_id: PATIENT, start: "2026-12-07T09:00", duration_minutes: 15, reason: "GP appointment" },
      { id: "a-mine", patient_id: PATIENT, start: "2026-12-08T12:00", duration_minutes: 15, reason: "Booked by hand" },
    ],
  }
  const upgraded = readStoredSchedule(old, new Date(2026, 11, 9))
  assert.equal(upgraded?.changed, true)
  const kept = upgraded!.schedule.appointments
  assert.ok(kept.some((a) => a.id === "a-mine" && !a.repeat))
  assert.ok(kept.filter((a) => a.id.startsWith("a-seed-")).every((a) => a.repeat === "weekly"))
  assert.equal(readStoredSchedule(upgraded!.schedule)?.changed, false)
})

test("the week starts on Monday, including for a Sunday", () => {
  assert.equal(startOfWeek(new Date(2026, 11, 13, 23, 0)).getDate(), 7)
  assert.equal(startOfWeek(new Date(2026, 11, 7, 0, 0)).getDate(), 7)
})

test("a new appointment needs a registered patient, a real time and a sane duration", () => {
  const good = { patient_id: PATIENT, start: "2026-12-07T09:30", duration_minutes: 15, reason: "  Review  " }
  const parsed = parseAppointmentInput(good)
  assert.ok(parsed.ok)
  assert.equal(parsed.input.reason, "Review")

  assert.equal(parseAppointmentInput({ ...good, patient_id: "p-nobody" }).ok, false)
  assert.equal(parseAppointmentInput({ ...good, start: "2026-02-30T09:30" }).ok, false)
  assert.equal(parseAppointmentInput({ ...good, start: "2026-12-07T24:00" }).ok, false)
  assert.equal(parseAppointmentInput({ ...good, start: "2026-12-07 09:30" }).ok, false)
  assert.equal(parseAppointmentInput({ ...good, duration_minutes: 0 }).ok, false)
  assert.equal(parseAppointmentInput(null).ok, false)

  const unnamed = parseAppointmentInput({ ...good, reason: "   " })
  assert.ok(unnamed.ok)
  assert.equal(unnamed.input.reason, "GP appointment")
})

test("booking and cancelling keep the book sorted and leave the original untouched", () => {
  const empty = { version: 2 as const, appointments: [], updated_at: "" }
  const later = withAppointment(empty, { patient_id: PATIENT, start: "2026-12-07T11:00", duration_minutes: 15, reason: "A" })
  const earlier = withAppointment(later.schedule, { patient_id: PATIENT, start: "2026-12-07T09:00", duration_minutes: 15, reason: "B" })
  assert.deepEqual(earlier.schedule.appointments.map((a) => a.reason), ["B", "A"])
  assert.equal(empty.appointments.length, 0)

  const cancelled = withoutAppointment(earlier.schedule, later.appointment.id)
  assert.deepEqual(cancelled.appointments.map((a) => a.reason), ["B"])
  assert.equal(withoutAppointment(cancelled, "a-missing").appointments.length, 1)
})

test("a stored schedule drops entries that no longer make sense", () => {
  const stored = {
    version: 1,
    updated_at: "2026-12-05T10:00:00.000Z",
    appointments: [
      { id: "a-2", patient_id: PATIENT, start: "2026-12-08T10:00", duration_minutes: 15, reason: "Later" },
      { id: "a-1", patient_id: PATIENT, start: "2026-12-07T10:00", duration_minutes: 15, reason: "Earlier" },
      { id: "a-3", patient_id: "p-removed", start: "2026-12-07T10:00", duration_minutes: 15, reason: "Gone" },
      { patient_id: PATIENT, start: "2026-12-07T10:00", duration_minutes: 15, reason: "No id" },
    ],
  }
  assert.deepEqual(parseSchedule(stored)?.appointments.map((a) => a.id), ["a-1", "a-2"])
  assert.equal(parseSchedule({ appointments: "none" }), null)
  assert.equal(parseSchedule("schedule"), null)
})

test("the reason for an appointment is kept as one trimmed sentence, and left off when blank", () => {
  const base = { patient_id: PATIENT, start: "2026-12-07T09:00", duration_minutes: 15, reason: "Review appointment" }
  const withReason = parseAppointmentInput({ ...base, detail: "  Cough for three weeks  " })
  assert.ok(withReason.ok)
  assert.equal(withReason.input.detail, "Cough for three weeks")
  const blank = parseAppointmentInput({ ...base, detail: "   " })
  assert.ok(blank.ok)
  assert.equal("detail" in blank.input, false)
})

test("editing replaces one appointment's details, keeps its id, and refuses one that is gone", () => {
  const empty = { version: 2 as const, appointments: [], updated_at: "" }
  const { schedule, appointment } = withAppointment(empty, { patient_id: PATIENT, start: "2026-12-07T11:00", duration_minutes: 15, reason: "GP appointment", repeat: "weekly" })
  const edited = withUpdatedAppointment(schedule, appointment.id, { patient_id: PATIENT, start: "2026-12-07T09:30", duration_minutes: 20, reason: "Review appointment", detail: "Cough for three weeks" })
  assert.deepEqual(edited?.appointments, [
    { id: appointment.id, patient_id: PATIENT, start: "2026-12-07T09:30", duration_minutes: 20, reason: "Review appointment", detail: "Cough for three weeks" },
  ])
  assert.equal(schedule.appointments[0].start, "2026-12-07T11:00")
  assert.equal(withUpdatedAppointment(schedule, "a-missing", appointment), null)
})
