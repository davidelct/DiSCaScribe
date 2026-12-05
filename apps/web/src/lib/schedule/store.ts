/**
 * The appointment book's home in the Box archive (server-side only).
 *
 * One file, schedule.json, in a `practice-schedule` folder beside the
 * per-consultation folders (whose `<date>_<id>` names archive recovery
 * matches, so it never mistakes this one for a consultation). Every edit
 * re-reads the file, applies the one change and writes it back as a new Box
 * version, so two browsers adding appointments do not overwrite each other's
 * and Box keeps the history of the book.
 *
 * The first read of an archive with no schedule writes the mock book
 * (seedSchedule), so the calendar opens populated and stays that way.
 */

import { readStoredSchedule, seedSchedule, type Schedule } from "@storage/appointments"
import type { StorageClient } from "@/lib/archival"

const CONTAINER = "practice-schedule"
const FILE = "schedule.json"

async function locate(client: StorageClient): Promise<{ containerId: string; fileId?: string }> {
  const containerId = await client.ensureContainer(CONTAINER)
  return { containerId, fileId: (await client.listFiles(containerId)).get(FILE)?.id }
}

async function write(client: StorageClient, containerId: string, schedule: Schedule, fileId?: string): Promise<void> {
  await client.uploadFile(containerId, FILE, Buffer.from(JSON.stringify(schedule, null, 2), "utf8"), "application/json", fileId)
}

async function read(client: StorageClient): Promise<{ schedule: Schedule; containerId: string; fileId?: string }> {
  const { containerId, fileId } = await locate(client)
  if (fileId) {
    const stored = readStoredSchedule(await (await client.downloadFile(fileId)).json().catch(() => null))
    if (stored) {
      // A book from before appointments could repeat: save it brought up to date.
      if (stored.changed) await write(client, containerId, stored.schedule, fileId)
      return { schedule: stored.schedule, containerId, fileId }
    }
  }
  // No book yet, or one that cannot be read: start from the mock entries.
  const schedule = seedSchedule()
  await write(client, containerId, schedule, fileId)
  return { schedule, containerId, fileId }
}

export async function readSchedule(client: StorageClient): Promise<Schedule> {
  return (await read(client)).schedule
}

/** Edits queue behind one another within this server instance. */
let queue: Promise<unknown> = Promise.resolve()

/** Apply one change to the book as stored now, and return the result. */
export function updateSchedule(client: StorageClient, change: (schedule: Schedule) => Schedule): Promise<Schedule> {
  const next = queue.then(async () => {
    const { schedule, containerId, fileId } = await read(client)
    const updated = change(schedule)
    // The seed write above may have just created the file; look it up again
    // rather than upload a second file under the same name.
    await write(client, containerId, updated, fileId ?? (await locate(client)).fileId)
    return updated
  })
  queue = next.catch(() => undefined)
  return next
}
