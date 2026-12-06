import type { NextRequest } from "next/server"
import { parseAppointmentInput, withAppointment, withUpdatedAppointment, withoutAppointment } from "@storage/appointments"
import { getArchivalConfig, type StorageClient } from "@/lib/archival"
import { requestSessionRole } from "@/lib/request-keys"
import { readSchedule, updateSchedule } from "@/lib/schedule/store"
import { jsonError, jsonResponse } from "@/lib/shared-store/route-helpers"

export const runtime = "nodejs"

/**
 * The appointment book, kept as schedule.json in the Box archive.
 * - GET            the book (seeded with mock appointments the first time)
 * - POST           book one appointment; body is the appointment without an id
 * - PUT ?id=…      change one; body as for POST
 * - DELETE ?id=…   cancel one
 * Each answers with the whole book as it now stands. Without Box the answer
 * is 503 `store_unconfigured`, which tells the browser to keep its own copy.
 */

async function resolveClient(req: NextRequest): Promise<{ client: StorageClient } | { response: Response }> {
  const role = await requestSessionRole(req)
  if (!role) return { response: jsonError(401, "invalid_session", "Session expired. Log in again.") }
  const archival = getArchivalConfig(role)
  if (!archival.enabled) {
    return { response: jsonError(503, "store_unconfigured", `The schedule has no Box folder to live in: ${archival.reason}`) }
  }
  return { client: archival.client }
}

function failure(error: unknown): Response {
  console.error("Schedule request failed", error)
  return jsonError(502, "schedule_error", error instanceof Error ? error.message : "Schedule request failed")
}

export async function GET(req: NextRequest) {
  const resolved = await resolveClient(req)
  if ("response" in resolved) return resolved.response
  try {
    return jsonResponse({ schedule: await readSchedule(resolved.client) })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(req: NextRequest) {
  const parsed = parseAppointmentInput(await req.json().catch(() => null))
  if (!parsed.ok) return jsonError(400, "validation_error", parsed.error)
  const resolved = await resolveClient(req)
  if ("response" in resolved) return resolved.response
  try {
    const schedule = await updateSchedule(resolved.client, (current) => withAppointment(current, parsed.input).schedule)
    return jsonResponse({ schedule })
  } catch (error) {
    return failure(error)
  }
}

class MissingAppointment extends Error {}

export async function PUT(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")
  if (!id) return jsonError(400, "validation_error", "Missing appointment id")
  const parsed = parseAppointmentInput(await req.json().catch(() => null))
  if (!parsed.ok) return jsonError(400, "validation_error", parsed.error)
  const resolved = await resolveClient(req)
  if ("response" in resolved) return resolved.response
  try {
    const schedule = await updateSchedule(resolved.client, (current) => {
      const updated = withUpdatedAppointment(current, id, parsed.input)
      if (!updated) throw new MissingAppointment()
      return updated
    })
    return jsonResponse({ schedule })
  } catch (error) {
    if (error instanceof MissingAppointment) return jsonError(404, "not_found", "That appointment is no longer in the calendar")
    return failure(error)
  }
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")
  if (!id) return jsonError(400, "validation_error", "Missing appointment id")
  const resolved = await resolveClient(req)
  if ("response" in resolved) return resolved.response
  try {
    const schedule = await updateSchedule(resolved.client, (current) => withoutAppointment(current, id))
    return jsonResponse({ schedule })
  } catch (error) {
    return failure(error)
  }
}
