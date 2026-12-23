"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useEffect } from "react";

type StayLine = {
  label: string;
  value: string;
};

type Props = {
  title: string;
  lines: StayLine[];
  emptyStay: string;
  startingLabel: string | null;
  startingValue: string | null;
  startingCaption: string | null;
  noPriceLabel: string;
  ctaLabel: string;
  ctaHref: string;
};

const SITES_SCROLL_OFFSET = 16;

/**
 * The guest shell scrolls `main#app-main`, but a hash jump also scrolls the
 * window and tucks the Sites heading under the sticky header. Scroll only main.
 */
function scrollMainToSites() {
  const target = document.getElementById("sites");
  const main = document.getElementById("app-main");
  if (!target || !main) return false;

  const top =
    main.scrollTop +
    (target.getBoundingClientRect().top - main.getBoundingClientRect().top) -
    SITES_SCROLL_OFFSET;
  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  main.scrollTo({
    top: Math.max(0, top),
    behavior: reduceMotion ? "auto" : "smooth",
  });
  if (window.scrollY !== 0) window.scrollTo(0, 0);
  target.focus({ preventScroll: true });
  return true;
}

/**
 * Sticky desktop stay summary. Party / pet values are read-only URL context;
 * child-age (#162) and pet-fee (#165) inputs stay on search and checkout.
 */
export default function CampgroundStayPanel({
  title,
  lines,
  emptyStay,
  startingLabel,
  startingValue,
  startingCaption,
  noPriceLabel,
  ctaLabel,
  ctaHref,
}: Props) {
  useEffect(() => {
    if (window.location.hash !== "#sites") return;
    scrollMainToSites();
  }, []);

  return (
    <Card className="border-border shadow-sm" data-slot="stay-book-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {lines.length > 0 ? (
          <dl className="space-y-2">
            {lines.map((line) => (
              <div key={line.label} className="flex items-start justify-between gap-3">
                <dt className="text-sm text-muted-foreground">{line.label}</dt>
                <dd className="text-right text-sm font-medium">{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">{emptyStay}</p>
        )}

        {/* Insertion points for #162 child ages and #165 pet fees — display only. */}
        <div data-slot="child-ages" className="hidden" />
        <div data-slot="pet-fees" className="hidden" />

        <div className="border-t border-border pt-4">
          {startingValue && startingLabel ? (
            <p className="text-sm text-muted-foreground">{startingLabel}</p>
          ) : null}
          <p className="text-xl font-semibold tracking-tight">
            {startingValue ?? noPriceLabel}
          </p>
          {startingValue && startingCaption ? (
            <p className="text-xs text-muted-foreground">{startingCaption}</p>
          ) : null}
        </div>

        <Button asChild className="w-full">
          <a
            href={ctaHref}
            onClick={(event) => {
              if (ctaHref !== "#sites") return;
              if (!scrollMainToSites()) return;
              event.preventDefault();
              history.replaceState(null, "", ctaHref);
            }}
          >
            {ctaLabel}
          </a>
        </Button>
      </CardContent>
    </Card>
  );
}
