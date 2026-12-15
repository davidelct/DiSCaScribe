"use client"

import { useId } from "react"
import { CircleHelp } from "lucide-react"
import { Label } from "../lib/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "../lib/ui/popover"
import { Switch } from "../lib/ui/switch"
import { cn } from "../lib/utils"

/**
 * The start button's label. With an online call the browser's sharing window
 * comes first, so the button says so rather than promising a recording.
 */
export function startRecordingLabel(onlineCall: boolean): string {
  return onlineCall ? "Choose call & record" : "Start recording"
}

export interface OnlineCallSwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}

/**
 * Whether the recording about to start is of an online call or of the room.
 * One row; what to do in the browser's sharing window is behind the question
 * mark.
 */
export function OnlineCallSwitch({ checked, onChange, disabled, className }: OnlineCallSwitchProps) {
  const id = useId()
  return (
    <div className={cn("flex items-center justify-between gap-3", className)}>
      <div className="flex items-center gap-1.5">
        <Label htmlFor={id} className="text-sm text-foreground">
          Online call
        </Label>
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="How to record an online call"
              className="rounded-full text-muted-foreground transition-colors hover:text-foreground"
            >
              <CircleHelp className="h-4 w-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-4 text-left text-xs leading-relaxed">
            <p>Records the other person as well as you. Your browser will ask what to share:</p>
            <ol className="mt-1.5 list-decimal space-y-1 pl-4">
              <li>Choose the tab your meeting is in, or your entire screen for the Zoom or Teams app.</li>
              <li>Keep its audio on and press Share.</li>
            </ol>
            <p className="mt-1.5 text-muted-foreground">
              Only sound is recorded. Wear headphones, and use Chrome or Edge.
            </p>
          </PopoverContent>
        </Popover>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}
