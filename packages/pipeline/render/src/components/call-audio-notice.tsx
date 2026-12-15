"use client"

import { Button } from "@ui/lib/ui/button"
import { PhoneOff, Volume2 } from "lucide-react"

/** The far side of an online call while it is being recorded. */
export interface CallAudioState {
  /** Mirrors CallAudioStatus in @audio. */
  status: "waiting" | "heard" | "lost"
  onShareAgain: () => void
}

/**
 * Shown while an online call's far side is not reaching the recording, which
 * nothing else on the page would reveal until the transcript came back with
 * one speaker. Renders nothing once the call has been heard.
 */
export function CallAudioNotice({ status, onShareAgain }: CallAudioState) {
  if (status === "heard") return null
  const lost = status === "lost"
  return (
    <div
      role={lost ? "alert" : "status"}
      className={
        lost
          ? "flex items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-5 py-3 text-destructive"
          : "flex items-center gap-3 rounded-2xl border border-border bg-card px-5 py-3 text-muted-foreground"
      }
    >
      {lost ? <PhoneOff className="h-4 w-4 shrink-0" /> : <Volume2 className="h-4 w-4 shrink-0" />}
      <p className="min-w-0 flex-1 text-sm">
        {lost
          ? "The call is no longer being shared. Only your microphone is being recorded."
          : "Nothing heard from the call yet. If someone is already speaking, share it again: choose the meeting's tab and keep its audio on."}
      </p>
      <Button variant="outline" size="sm" onClick={onShareAgain} className="h-8 shrink-0 rounded-md px-3 text-xs">
        Share again
      </Button>
    </div>
  )
}
