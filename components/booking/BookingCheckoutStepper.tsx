"use client";

import { cn } from "@/lib/utils";
import { Check } from "lucide-react";

export type CheckoutStep = "dates" | "pay" | "confirmed";

const STEPS: CheckoutStep[] = ["dates", "pay", "confirmed"];

type Props = {
  current: CheckoutStep;
  label: string;
  labels: Record<CheckoutStep, string>;
  currentLabel: string;
};

export default function BookingCheckoutStepper({
  current,
  label,
  labels,
  currentLabel,
}: Props) {
  const currentIndex = STEPS.indexOf(current);

  return (
    <nav aria-label={label}>
      <ol className="grid grid-cols-3 gap-2">
        {STEPS.map((step, index) => {
          const complete = index < currentIndex;
          const active = index === currentIndex;
          return (
            <li key={step} className="min-w-0">
              <div
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-2 py-2 sm:px-3",
                  complete &&
                    "border-primary-border bg-primary-soft text-foreground",
                  active &&
                    "border-primary bg-primary text-primary-foreground",
                  !complete &&
                    !active &&
                    "border-border bg-muted text-muted-foreground",
                )}
                aria-current={active ? "step" : undefined}
              >
                <span
                  className={cn(
                    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    complete && "bg-primary text-primary-foreground",
                    active && "bg-primary-foreground text-primary",
                    !complete && !active && "bg-background text-muted-foreground",
                  )}
                  aria-hidden
                >
                  {complete ? <Check className="h-3.5 w-3.5" /> : index + 1}
                </span>
                <span className="min-w-0 text-[11px] font-medium leading-tight sm:text-sm">
                  {labels[step]}
                  {active ? (
                    <span className="sr-only"> ({currentLabel})</span>
                  ) : null}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
