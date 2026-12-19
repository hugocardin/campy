"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

type Props = {
  label: string;
  value: string;
  disabled?: boolean;
  children: ReactNode;
  panelClassName?: string;
  align?: "left" | "right";
};

/** Lightweight anchored panel for the base search bar (no extra Radix package). */
export default function SearchPopover({
  label,
  value,
  disabled,
  children,
  panelClassName,
  align = "left",
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
        className="flex h-full w-full min-w-0 flex-col items-start justify-center px-3 py-1.5 text-left disabled:opacity-60"
      >
        <span className="text-[11px] font-medium text-muted-foreground">
          {label}
        </span>
        <span className="w-full truncate text-sm text-foreground">{value}</span>
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className={`absolute z-50 mt-2 rounded-xl border border-border bg-background p-3 shadow-lg ${
            align === "right" ? "right-0" : "left-0"
          } ${panelClassName ?? "w-64"}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
