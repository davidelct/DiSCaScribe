"use client"

/**
 * The calendar tab: the practice's appointment book as a week grid. Days run
 * across, the working day runs down, and each appointment sits where and as
 * tall as its time. Clicking an empty slot books into it; clicking an
 * appointment opens it, from where it can be cancelled or turned into a
 * consultation.
 *
 * The book itself is one shared document (see @storage/appointments): Box
 * when the server has it, this browser otherwise, and the page says which.
 */

import { useEffect, useMemo, useState, type FormEvent, type MouseEvent } from "react"
import Link from "next/link"
import useSWR from "swr"
import { format } from "date-fns"
import { CalendarDays, ChevronLeft, ChevronRight, Clock, MessageSquareText, Mic, Pencil, Plus, Repeat, Trash2, X } from "lucide-react"
import { Button } from "@ui/lib/ui/button"
import { Input } from "@ui/lib/ui/input"
import { Label } from "@ui/lib/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui/lib/ui/select"
import { ErrorBoundary, useHttpsWarning } from "@ui"
import { cn } from "@ui/lib/utils"
import { PATIENTS, formatNhsNumber, getPatient, patientAge, patientFullName } from "@storage"
import {
  APPOINTMENT_DURATIONS,
  APPOINTMENT_TYPES,
  DEFAULT_APPOINTMENT_REASON,
  MAX_DETAIL_LENGTH,
  addDays,
  appointmentDay,
  appointmentStartMinutes,
  bookAppointment,
  cancelAppointment,
  dayKey,
  loadSchedule,
  occurrencesInWeek,
  startOfWeek,
  updateAppointment,
  type Appointment,
  type AppointmentInput,
  type LoadedSchedule,
} from "@storage/appointments"
import { StartConsultationDialog, useLaunchConsultation } from "../start-consultation-dialog"
import { TopBar } from "../top-bar"

const HOUR_PX = 72
const DEFAULT_DAY_START = 8 * 60
const DEFAULT_DAY_END = 18 * 60
const SLOT_MINUTES = 15
const FIELD_LABEL = "text-xs font-medium uppercase tracking-wide text-muted-foreground"

/** One hue per patient, so a patient's appointments read as theirs across the week. */
const PATIENT_HUES = [255, 160, 55, 320, 20, 205]

function patientHue(patientId: string): number {
  const index = PATIENTS.findIndex((patient) => patient.id === patientId)
  return PATIENT_HUES[(index < 0 ? 0 : index) % PATIENT_HUES.length]
}

function timeLabel(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
}

function timeRange(appointment: Appointment): string {
  const from = appointmentStartMinutes(appointment)
  return `${timeLabel(from)}–${timeLabel(from + appointment.duration_minutes)}`
}

function weekLabel(days: Date[]): string {
  const first = days[0]
  const last = days[days.length - 1]
  if (first.getMonth() === last.getMonth()) return `${format(first, "d")} – ${format(last, "d MMMM yyyy")}`
  if (first.getFullYear() === last.getFullYear()) return `${format(first, "d MMM")} – ${format(last, "d MMM yyyy")}`
  return `${format(first, "d MMM yyyy")} – ${format(last, "d MMM yyyy")}`
}

/**
 * Side-by-side lanes for appointments that overlap: each takes the first
 * lane free at its start, and every appointment in a run of overlaps is as
 * wide as that run needs.
 */
function layoutDay(appointments: Appointment[]): Array<{ appointment: Appointment; lane: number; lanes: number }> {
  const placed: Array<{ appointment: Appointment; lane: number; lanes: number; group: number }> = []
  const laneEnds: number[] = []
  let group = 0
  let groupEnd = -1
  for (const appointment of appointments) {
    const from = appointmentStartMinutes(appointment)
    const to = from + appointment.duration_minutes
    if (from >= groupEnd) {
      group += 1
      laneEnds.length = 0
    }
    groupEnd = Math.max(groupEnd, to)
    let lane = laneEnds.findIndex((end) => end <= from)
    if (lane < 0) lane = laneEnds.length
    laneEnds[lane] = to
    placed.push({ appointment, lane, lanes: 1, group })
  }
  for (const entry of placed) {
    entry.lanes = Math.max(...placed.filter((other) => other.group === entry.group).map((other) => other.lane + 1))
  }
  return placed
}

// ── Booking dialog ────────────────────────────────────────────────────────────

function Overlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-foreground/20 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div role="dialog" aria-modal="true" className="animate-scale-in w-full max-w-md rounded-md border border-border bg-card p-6 shadow-lifted surface">
        {children}
      </div>
    </div>
  )
}

function DialogHeading({ title, subtitle, onClose }: { title: string; subtitle?: string; onClose: () => void }) {
  return (
    <div className="mb-5 flex items-start justify-between gap-4">
      <div>
        <h2 className="font-display text-xl font-medium tracking-tight text-foreground">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      <Button variant="ghost" size="sm" onClick={onClose} className="h-8 w-8 rounded-md p-0 text-muted-foreground hover:text-foreground" aria-label="Close">
        <X className="h-4 w-4" />
      </Button>
    </div>
  )
}

function BookingDialog({
  initial,
  editing,
  saving,
  error,
  onCancel,
  onBook,
}: {
  initial: { date: string; time: string }
  /** The appointment being changed; absent when booking a new one. */
  editing?: Appointment
  saving: boolean
  error: string
  onCancel: () => void
  onBook: (input: AppointmentInput) => void
}) {
  const [patientId, setPatientId] = useState(editing?.patient_id ?? "")
  const [date, setDate] = useState(initial.date)
  const [time, setTime] = useState(initial.time)
  const [duration, setDuration] = useState(editing?.duration_minutes ?? 15)
  const [reason, setReason] = useState(editing?.reason ?? DEFAULT_APPOINTMENT_REASON)
  const [detail, setDetail] = useState(editing?.detail ?? "")
  const [weekly, setWeekly] = useState(editing?.repeat === "weekly")
  // A type saved before the list was fixed stays selectable.
  const types = APPOINTMENT_TYPES.includes(reason as (typeof APPOINTMENT_TYPES)[number]) ? APPOINTMENT_TYPES : [reason, ...APPOINTMENT_TYPES]

  const start = `${date}T${time}`
  const repeat = weekly ? ("weekly" as const) : undefined
  const ready = Boolean(patientId && date && time)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || saving) return
    onBook({ patient_id: patientId, start, duration_minutes: duration, reason, detail, repeat })
  }

  return (
    <Overlay onClose={onCancel}>
      <DialogHeading title={editing ? "Edit appointment" : "New appointment"} onClose={onCancel} />
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="appointment-patient" className={FIELD_LABEL}>
            Patient
          </Label>
          <Select value={patientId} onValueChange={setPatientId}>
            <SelectTrigger id="appointment-patient" aria-label="Patient" className="h-9 w-full rounded-md">
              <SelectValue placeholder="Choose a patient" />
            </SelectTrigger>
            <SelectContent>
              {PATIENTS.map((patient) => (
                <SelectItem key={patient.id} value={patient.id}>
                  {patientFullName(patient)} · NHS {formatNhsNumber(patient.nhs_number)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="appointment-date" className={FIELD_LABEL}>
              Date
            </Label>
            <Input id="appointment-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="h-9 w-full min-w-0 rounded-md bg-background" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="appointment-time" className={FIELD_LABEL}>
              Time
            </Label>
            <Input id="appointment-time" type="time" required step={300} value={time} onChange={(e) => setTime(e.target.value)} className="h-9 rounded-md bg-background" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="appointment-duration" className={FIELD_LABEL}>
              Length
            </Label>
            <Select value={String(duration)} onValueChange={(value) => setDuration(Number(value))}>
              <SelectTrigger id="appointment-duration" aria-label="Length" className="h-9 rounded-md">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {APPOINTMENT_DURATIONS.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>
                    {minutes} min
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="appointment-type" className={FIELD_LABEL}>
            Appointment type
          </Label>
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger id="appointment-type" aria-label="Appointment type" className="h-9 w-full rounded-md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {types.map((type) => (
                <SelectItem key={type} value={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="appointment-detail" className={FIELD_LABEL}>
            Reason for appointment (optional)
          </Label>
          <Input
            id="appointment-detail"
            value={detail}
            maxLength={MAX_DETAIL_LENGTH}
            onChange={(e) => setDetail(e.target.value)}
            className="h-9 rounded-md bg-background"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="appointment-repeat" className={FIELD_LABEL}>
            Repeat
          </Label>
          <Select value={weekly ? "weekly" : "none"} onValueChange={(value) => setWeekly(value === "weekly")}>
            <SelectTrigger id="appointment-repeat" aria-label="Repeat" className="h-9 w-full rounded-md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Does not repeat</SelectItem>
              <SelectItem value="weekly">Every week</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex gap-3 pt-1">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving} className="flex-1 rounded-md text-muted-foreground hover:text-foreground">
            Cancel
          </Button>
          <Button type="submit" disabled={!ready || saving} className="flex-[2] rounded-md bg-primary text-primary-foreground shadow-soft hover:bg-brand-strong">
            {editing ? (saving ? "Saving…" : "Save changes") : saving ? "Booking…" : "Book appointment"}
          </Button>
        </div>
      </form>
    </Overlay>
  )
}

// ── Appointment details ───────────────────────────────────────────────────────

function AppointmentDialog({
  appointment,
  saving,
  error,
  onClose,
  onEdit,
  onRemove,
  onStartConsultation,
}: {
  appointment: Appointment
  saving: boolean
  error: string
  onClose: () => void
  onEdit: () => void
  onRemove: () => void
  onStartConsultation: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const patient = getPatient(appointment.patient_id)
  if (!patient) return null
  const [year, month, day] = appointmentDay(appointment).split("-").map(Number)

  return (
    <Overlay onClose={onClose}>
      <DialogHeading title={patientFullName(patient)} subtitle={appointment.reason} onClose={onClose} />
      <dl className="space-y-2.5 text-sm">
        <div className="flex items-center gap-2.5 text-foreground">
          <CalendarDays className="h-4 w-4 text-muted-foreground" />
          {format(new Date(year, month - 1, day), "EEEE d MMMM yyyy")}
        </div>
        <div className="flex items-center gap-2.5 text-foreground">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <span className="tabular-nums">{timeRange(appointment)}</span>
          <span className="text-muted-foreground">· {appointment.duration_minutes} min</span>
        </div>
        {appointment.detail && (
          <div className="flex items-start gap-2.5 text-foreground">
            <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <span>
              <span className="text-muted-foreground">Reason: </span>
              {appointment.detail}
            </span>
          </div>
        )}
        {appointment.repeat === "weekly" && (
          <div className="flex items-center gap-2.5 text-foreground">
            <Repeat className="h-4 w-4 text-muted-foreground" />
            Repeats every week
          </div>
        )}
        <div className="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
          Age {patientAge(patient)} · {patient.sex === "male" ? "Male" : "Female"} · NHS{" "}
          <span className="font-mono text-foreground">{formatNhsNumber(patient.nhs_number)}</span>
          <Link href={`/patients/${patient.id}`} className="ml-2 font-medium text-primary hover:underline">
            Open chart
          </Link>
        </div>
      </dl>

      {error && <p className="mt-4 text-sm text-destructive">{error}</p>}

      <div className="mt-5 flex items-center gap-3">
        {confirming ? (
          <>
            <span className="flex-1 text-sm text-muted-foreground">
              {appointment.repeat === "weekly" ? "Remove this appointment from every week?" : "Remove this appointment?"}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={saving} className="h-9 rounded-md px-3">
              Keep
            </Button>
            <Button size="sm" onClick={onRemove} disabled={saving} className="h-9 rounded-md bg-destructive px-3 text-destructive-foreground hover:bg-destructive/90">
              {saving ? "Removing…" : "Remove"}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => setConfirming(true)} className="h-9 rounded-md text-destructive hover:bg-destructive/10 hover:text-destructive">
              <Trash2 className="mr-2 h-4 w-4" />
              Remove
            </Button>
            <Button variant="outline" onClick={onEdit} className="h-9 rounded-md">
              <Pencil className="mr-2 h-4 w-4" />
              Edit
            </Button>
            <Button onClick={onStartConsultation} className="h-9 flex-1 rounded-md bg-primary text-primary-foreground shadow-soft hover:bg-brand-strong">
              <Mic className="mr-2 h-4 w-4" />
              Start consultation
            </Button>
          </>
        )}
      </div>
    </Overlay>
  )
}

// ── Week grid ─────────────────────────────────────────────────────────────────

function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function CalendarContent() {
  const httpsWarning = useHttpsWarning()
  const now = useNow()
  const { launch, starting } = useLaunchConsultation()
  const { data, error: loadError, isLoading, mutate } = useSWR<LoadedSchedule>("schedule", loadSchedule, {
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  })
  // The day the calendar is on; the week shown is the one that holds it.
  const [cursor, setCursor] = useState(() => addDays(new Date(), 0))
  const [view, setView] = useState<"week" | "day">("week")
  const weekStart = useMemo(() => startOfWeek(cursor), [cursor])
  const [booking, setBooking] = useState<{ date: string; time: string } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [consulting, setConsulting] = useState<Appointment | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState("")

  const appointments = useMemo(() => data?.schedule.appointments ?? [], [data])
  const weekEnd = dayKey(addDays(weekStart, 7))
  const inWeek = useMemo(() => occurrencesInWeek(appointments, weekStart), [appointments, weekStart])
  const todayKey = dayKey(now)
  // The surgery week is Monday to Friday; the weekend only appears when
  // something is booked on it, or when it is the weekend now.
  const saturday = dayKey(addDays(weekStart, 5))
  const hasWeekend = inWeek.some((a) => appointmentDay(a) >= saturday) || (todayKey >= saturday && todayKey < weekEnd)
  const days = view === "day" ? [cursor] : Array.from({ length: hasWeekend ? 7 : 5 }, (_, index) => addDays(weekStart, index))
  const step = view === "day" ? 1 : 7

  // The grid covers the working day, stretched to whole hours around anything booked outside it.
  const dayStart = Math.min(DEFAULT_DAY_START, ...inWeek.map((a) => Math.floor(appointmentStartMinutes(a) / 60) * 60))
  const dayEnd = Math.max(
    DEFAULT_DAY_END,
    ...inWeek.map((a) => Math.min(24 * 60, Math.ceil((appointmentStartMinutes(a) + a.duration_minutes) / 60) * 60)),
  )
  const hours = Array.from({ length: (dayEnd - dayStart) / 60 }, (_, index) => dayStart + index * 60)
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  const opened = openId ? inWeek.find((a) => a.id === openId) : undefined
  // Edit the stored appointment, not this week's occurrence of it: a repeating one keeps its own start date.
  const editing = editingId ? appointments.find((a) => a.id === editingId) : undefined

  const run = async (action: () => Promise<LoadedSchedule>, done: () => void) => {
    setSaving(true)
    setSaveError("")
    try {
      await mutate(await action(), { revalidate: false })
      done()
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The calendar could not be saved")
    } finally {
      setSaving(false)
    }
  }

  const openBooking = (slot: { date: string; time: string }) => {
    setSaveError("")
    setBooking(slot)
  }

  const handleSlotClick = (day: Date, event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top
    const minutes = dayStart + Math.floor((offset / HOUR_PX) * 60 / SLOT_MINUTES) * SLOT_MINUTES
    openBooking({ date: dayKey(day), time: timeLabel(Math.max(dayStart, Math.min(minutes, dayEnd - SLOT_MINUTES))) })
  }

  const defaultSlot = () => {
    if (view === "day" && dayKey(cursor) !== todayKey) return { date: dayKey(cursor), time: timeLabel(9 * 60) }
    const inThisWeek = todayKey >= dayKey(weekStart) && todayKey < weekEnd
    const nextSlot = Math.ceil((nowMinutes + 1) / SLOT_MINUTES) * SLOT_MINUTES
    return inThisWeek && nextSlot < dayEnd
      ? { date: todayKey, time: timeLabel(Math.max(nextSlot, dayStart)) }
      : { date: dayKey(inThisWeek ? addDays(now, 1) : weekStart), time: timeLabel(9 * 60) }
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {httpsWarning && (
        <div className="fixed top-0 left-0 right-0 z-50 bg-destructive px-4 py-2 text-center text-sm font-semibold text-destructive-foreground">
          {httpsWarning}
        </div>
      )}
      <TopBar />
      {booking && (
        <BookingDialog
          initial={booking}
          saving={saving}
          error={saveError}
          onCancel={() => setBooking(null)}
          onBook={(input) => void run(() => bookAppointment(input), () => setBooking(null))}
        />
      )}
      {editing && (
        <BookingDialog
          key={editing.id}
          initial={{ date: appointmentDay(editing), time: editing.start.slice(11) }}
          editing={editing}
          saving={saving}
          error={saveError}
          onCancel={() => setEditingId(null)}
          onBook={(input) => void run(() => updateAppointment(editing.id, input), () => setEditingId(null))}
        />
      )}
      {opened && !consulting && !editing && (
        <AppointmentDialog
          appointment={opened}
          saving={saving}
          error={saveError}
          onClose={() => setOpenId(null)}
          onEdit={() => {
            setSaveError("")
            setEditingId(opened.id)
          }}
          onRemove={() => void run(() => cancelAppointment(opened.id), () => setOpenId(null))}
          onStartConsultation={() => setConsulting(opened)}
        />
      )}
      {consulting && (
        <StartConsultationDialog
          patient={getPatient(consulting.patient_id)}
          initialVisitReason={consulting.detail || consulting.reason}
          starting={starting}
          onCancel={() => setConsulting(null)}
          onRecord={(patient, reason, callAudio) => void launch(patient, reason, { action: "record", callAudio })}
          onUpload={(patient, reason, file) => void launch(patient, reason, { action: "upload", file })}
        />
      )}

      <main className="mx-auto w-full flex-1 px-6 py-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-medium tracking-tight text-foreground">Calendar</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {data?.source === "local"
                ? "Appointments for registered patients. Kept in this browser only: Box is not configured on this server."
                : "Appointments for registered patients, shared by every device."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div role="radiogroup" aria-label="Calendar view" className="flex h-9 items-center rounded-md border border-border bg-muted p-0.5">
              {(["day", "week"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={view === option}
                  onClick={() => setView(option)}
                  className={cn(
                    "h-full rounded-[5px] px-3 text-sm font-medium transition-colors",
                    view === option ? "bg-card text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option === "day" ? "Day" : "Week"}
                </button>
              ))}
            </div>
            <div className="flex h-9 items-center rounded-md border border-border bg-card shadow-soft">
              <button
                type="button"
                onClick={() => setCursor(addDays(cursor, -step))}
                aria-label={view === "day" ? "Previous day" : "Previous week"}
                className="flex h-full w-9 items-center justify-center rounded-l-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-52 border-x border-border px-3 text-center text-sm font-medium tabular-nums text-foreground">
                {view === "day" ? format(cursor, "EEEE d MMMM yyyy") : weekLabel(days)}
              </span>
              <button
                type="button"
                onClick={() => setCursor(addDays(cursor, step))}
                aria-label={view === "day" ? "Next day" : "Next week"}
                className="flex h-full w-9 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <Button variant="outline" onClick={() => setCursor(addDays(new Date(), 0))} className="h-9 rounded-md">
              Today
            </Button>
            <Button
              onClick={() => openBooking(defaultSlot())}
              disabled={!data}
              className="h-9 rounded-md bg-primary text-primary-foreground shadow-soft hover:bg-brand-strong"
            >
              <Plus className="mr-2 h-4 w-4" />
              New appointment
            </Button>
          </div>
        </div>

        {loadError ? (
          <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-border bg-card/50 px-8 py-12 text-center">
            <p className="text-sm text-destructive">
              The calendar could not be loaded ({loadError instanceof Error ? loadError.message : "unknown error"}).
            </p>
            <Button variant="outline" onClick={() => void mutate()} className="h-9 rounded-md">
              Try again
            </Button>
          </div>
        ) : (
          <div className={cn("animate-fade-up overflow-x-auto rounded-md border border-border bg-card shadow-soft surface", isLoading && "opacity-60")}>
            <div className={view === "day" ? undefined : "min-w-[720px]"}>
              {/* Day headings */}
              <div className="flex border-b border-border">
                <div className="w-14 shrink-0" />
                {days.map((day) => {
                  const key = dayKey(day)
                  const count = inWeek.filter((a) => appointmentDay(a) === key).length
                  return (
                    <div key={key} className="flex flex-1 items-baseline justify-between gap-2 border-l border-border/60 px-3 py-2.5">
                      <span className="flex items-baseline gap-2">
                        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{format(day, "EEE")}</span>
                        <span
                          className={cn(
                            "text-sm font-medium tabular-nums",
                            key === todayKey ? "rounded-md bg-primary px-1.5 py-0.5 text-primary-foreground" : "text-foreground",
                          )}
                        >
                          {format(day, "d")}
                        </span>
                      </span>
                      {count > 0 && <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
                    </div>
                  )
                })}
              </div>

              {/* Time grid */}
              <div className="flex">
                <div className="w-14 shrink-0">
                  {hours.map((minutes) => (
                    <div key={minutes} style={{ height: HOUR_PX }} className="pr-2 text-right">
                      <span className={cn("relative text-[11px] tabular-nums text-muted-foreground", minutes === dayStart ? "top-0.5" : "-top-2")}>
                        {timeLabel(minutes)}
                      </span>
                    </div>
                  ))}
                </div>
                {days.map((day) => {
                  const key = dayKey(day)
                  const isToday = key === todayKey
                  return (
                    <div
                      key={key}
                      onClick={(event) => handleSlotClick(day, event)}
                      title="Click to book an appointment"
                      style={{
                        height: hours.length * HOUR_PX,
                        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX / 2 - 1}px, color-mix(in oklch, var(--border) 45%, transparent) ${HOUR_PX / 2 - 1}px, color-mix(in oklch, var(--border) 45%, transparent) ${HOUR_PX / 2}px, transparent ${HOUR_PX / 2}px, transparent ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px, var(--border) ${HOUR_PX}px)`,
                      }}
                      className={cn(
                        "relative flex-1 cursor-copy border-l border-border/60 transition-colors hover:bg-accent/30",
                        isToday && "bg-brand-soft/30",
                      )}
                    >
                      {isToday && nowMinutes >= dayStart && nowMinutes <= dayEnd && (
                        <div
                          aria-hidden
                          style={{ top: ((nowMinutes - dayStart) / 60) * HOUR_PX }}
                          className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                        >
                          <span className="-ml-1 h-2 w-2 rounded-full bg-destructive" />
                          <span className="h-px flex-1 bg-destructive" />
                        </div>
                      )}
                      {layoutDay(inWeek.filter((a) => appointmentDay(a) === key)).map(({ appointment, lane, lanes }) => {
                        const patient = getPatient(appointment.patient_id)
                        if (!patient) return null
                        const hue = patientHue(appointment.patient_id)
                        const height = Math.max((appointment.duration_minutes / 60) * HOUR_PX - 2, 18)
                        const compact = height < 34
                        return (
                          <button
                            key={appointment.id}
                            type="button"
                            onClick={() => {
                              setSaveError("")
                              setOpenId(appointment.id)
                            }}
                            aria-label={`${patientFullName(patient)}, ${timeRange(appointment)}, ${appointment.reason}`}
                            style={{
                              top: ((appointmentStartMinutes(appointment) - dayStart) / 60) * HOUR_PX + 1,
                              height,
                              left: `calc(${(lane / lanes) * 100}% + 3px)`,
                              width: `calc(${100 / lanes}% - 6px)`,
                              background: `oklch(0.95 0.035 ${hue})`,
                              borderLeftColor: `oklch(0.55 0.11 ${hue})`,
                              color: `oklch(0.32 0.07 ${hue})`,
                            }}
                            className={cn(
                              "absolute z-[5] cursor-pointer overflow-hidden rounded-sm border-l-[3px] px-2 text-left shadow-soft transition-[filter,box-shadow] hover:brightness-[0.97] hover:shadow-lifted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              compact ? "flex items-center gap-1.5 py-0 text-[11px] leading-none" : "py-1 text-xs leading-tight",
                            )}
                          >
                            {compact ? (
                              <>
                                <span className="shrink-0 tabular-nums opacity-80">{timeLabel(appointmentStartMinutes(appointment))}</span>
                                <span className="shrink-0 font-medium">{patientFullName(patient)}</span>
                                <span className="truncate opacity-70">{appointment.reason}</span>
                              </>
                            ) : (
                              <>
                                <span className="block truncate font-medium">{patientFullName(patient)}</span>
                                <span className="block truncate tabular-nums opacity-80">
                                  {timeRange(appointment)} · {appointment.reason}
                                </span>
                              </>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}

        {data && inWeek.length === 0 && !loadError && (
          <p className="mt-3 text-center text-sm text-muted-foreground">Nothing booked this week. Click a slot to add an appointment.</p>
        )}
      </main>
    </div>
  )
}

export function CalendarView() {
  return (
    <ErrorBoundary>
      <CalendarContent />
    </ErrorBoundary>
  )
}
