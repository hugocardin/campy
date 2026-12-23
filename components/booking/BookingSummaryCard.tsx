"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import Image from "next/image";
import type { ReactNode } from "react";

type SummaryLine = {
  label: string;
  value: string;
};

type Props = {
  title: string;
  photoUrl: string | null;
  photoAlt: string;
  noPhotoLabel: string;
  campgroundName: string;
  siteName: string;
  capacityLabel: string;
  lines: SummaryLine[];
  childAgesSlot: ReactNode;
  petFeesSlot: ReactNode;
  estimate: string | null;
  holdTotal: string | null;
};

export default function BookingSummaryCard({
  title,
  photoUrl,
  photoAlt,
  noPhotoLabel,
  campgroundName,
  siteName,
  capacityLabel,
  lines,
  childAgesSlot,
  petFeesSlot,
  estimate,
  holdTotal,
}: Props) {
  return (
    <Card className="overflow-hidden border-border shadow-sm" data-slot="booking-summary">
      {photoUrl ? (
        <div className="relative aspect-[16/10] bg-muted">
          <Image
            src={photoUrl}
            alt={photoAlt}
            fill
            className="object-cover"
            sizes="(max-width: 1024px) 100vw, 22rem"
          />
        </div>
      ) : (
        <div className="flex h-24 items-center justify-center bg-muted px-4 text-center text-sm text-muted-foreground">
          {noPhotoLabel}
        </div>
      )}
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">{title}</CardTitle>
        <p className="text-sm font-medium">{siteName}</p>
        <p className="text-sm text-muted-foreground">{campgroundName}</p>
        <p className="text-xs text-muted-foreground">{capacityLabel}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {lines.length > 0 ? (
          <dl className="space-y-2">
            {lines.map((line) => (
              <div
                key={line.label}
                className="flex items-start justify-between gap-3"
              >
                <dt className="text-sm text-muted-foreground">{line.label}</dt>
                <dd className="text-right text-sm font-medium">{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {/* Insertion points for #162 child-age bands and #165 pet fees. */}
        <div data-slot="child-ages" className={childAgesSlot ? undefined : "hidden"}>
          {childAgesSlot}
        </div>
        <div data-slot="pet-fees" className={petFeesSlot ? undefined : "hidden"}>
          {petFeesSlot}
        </div>

        {holdTotal || estimate ? (
          <div className="border-t border-border pt-4">
            <p className="text-xl font-semibold tracking-tight">
              {holdTotal ?? estimate}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
