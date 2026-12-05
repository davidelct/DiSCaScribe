import assert from "node:assert/strict"
import test from "node:test"
import {
  overlappingAppointments,
  parseAppointmentInput,
  parseSchedule,
  seedSchedule,
  startOfWeek,
  withAppointment,
  withoutAppointment,
  type Appointment,
} from "../appointments.js"
import { PATIENTS, getPatient } from "../patients.js"

const PATIENT = PATIENTS[0].id

test("the seeded book covers this week and next, on weekdays, for registered patients", () => {
  const wednesday = new Date(2026, 11, 9, 15, 0)
  const { appointments } = seedSchedule(wednesday)
  assert.ok(appointments.length > 10)
  assert.equal(appointments[0].start, "2026-12-07T09:00")
  for (const appointment of appointments) {
    assert.ok(getPatient(appointment.patient_id))
    const [year, month, day] = appointment.start.slice(0, 10).split("-").map(Number)
    const date = new Date(year, month - 1, day)
    assert.ok(date.getDay() >= 1 && date.getDay() <= 5, `${appointment.start} is a weekday`)
    assert.ok(date >= new Date(2026, 11, 7) && date < new Date(2026, 11, 21))
  }
  assert.equal(new Set(appointments.map((a) => a.id)).size, appointments.length)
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
  const empty = { version: 1 as const, appointments: [], updated_at: "" }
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

test("overlap is same-day and exclusive at the edges", () => {
  const booked: Appointment[] = [
    { id: "a-1", patient_id: PATIENT, start: "2026-12-07T09:00", duration_minutes: 30, reason: "" },
  ]
  const at = (start: string, duration_minutes = 15) => overlappingAppointments(booked, { start, duration_minutes }).length
  assert.equal(at("2026-12-07T09:15"), 1)
  assert.equal(at("2026-12-07T08:50"), 1)
  assert.equal(at("2026-12-07T09:30"), 0)
  assert.equal(at("2026-12-07T08:45"), 0)
  assert.equal(at("2026-12-08T09:15"), 0)
})
