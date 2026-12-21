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
    function nestedOverlayOpen() {
      return Boolean(
        document.querySelector(
          "[data-radix-popper-content-wrapper] [data-state='open']",
        ),
      );
    }
    function eventInsideNestedOverlay(event: Event) {
      const target = event.target;
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          "[data-radix-popper-content-wrapper], [data-radix-select-content]",
        ),
      );
    }
    function onPointerDown(event: PointerEvent) {
      // Radix Select portals render outside this root. A click on a child-age
      // option must not dismiss Guests before the value commits.
      if (eventInsideNestedOverlay(event)) return;
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Nested Select handles Escape first; leave Guests open until it closes.
      if (event.defaultPrevented || nestedOverlayOpen()) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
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
          className={`absolute z-50 mt-2 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg ${
            align === "right" ? "right-0" : "left-0"
          } ${panelClassName ?? "w-64"}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
