"use client";

import {
  formatHoldRemaining,
  HOLD_COUNTDOWN_WARNING_MS,
} from "@/lib/bookings/hold-countdown";
import { cn } from "@/lib/utils";

type Props = {
  remainingMs: number | null;
  label: string;
  remainingLabel: string;
  expiredLabel: string;
};

export default function BookingHoldCountdown({
  remainingMs,
  label,
  remainingLabel,
  expiredLabel,
}: Props) {
  if (remainingMs == null) return null;

  const expired = remainingMs <= 0;
  const warning = !expired && remainingMs <= HOLD_COUNTDOWN_WARNING_MS;
  const display = expired ? expiredLabel : remainingLabel;

  return (
    <div
      role="timer"
      aria-label={label}
      className={cn(
        "rounded-md border px-3 py-2",
        expired && "border-destructive/40 bg-destructive/10 text-destructive",
        warning && "border-warning/40 bg-warning/10 text-warning",
        !expired && !warning && "border-border bg-muted/40 text-foreground",
      )}
    >
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-mono text-lg font-semibold tabular-nums tracking-tight">
        {expired ? display : formatHoldRemaining(remainingMs)}
      </p>
      {!expired ? (
        <p className="text-xs text-muted-foreground">{remainingLabel}</p>
      ) : null}
    </div>
  );
}
