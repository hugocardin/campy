"use client";

import {
  createSiteAvailabilityBlockAction,
  deleteSiteAvailabilityBlockAction,
} from "@/app/actions/site-availability";
import { DeleteButtonWithConfirmation } from "@/components/dialogs/DeleteButtonWithConfirmation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SiteAvailabilityBlock } from "@/entities/site-availability-block";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import {
  addUtcDays,
  AVAILABILITY_PARSE_REASON_MESSAGE_KEY,
  inclusiveLastNight,
  parseSiteAvailabilityBlockInput,
  SITE_AVAILABILITY_NOTE_MAX,
  type ParseSiteAvailabilityBlockReason,
} from "@/lib/site-availability-blocks";
import { Loader2 } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  siteId: string;
  blocks: SiteAvailabilityBlock[];
};

function parseIsoToUtcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

function isParseReason(value: unknown): value is ParseSiteAvailabilityBlockReason {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(
      AVAILABILITY_PARSE_REASON_MESSAGE_KEY,
      value,
    )
  );
}

export default function SiteAvailabilityClient({
  campgroundId,
  siteId,
  blocks,
}: Props) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("sites.availability");
  const format = useFormatter();
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [firstNight, setFirstNight] = useState("");
  const [lastNight, setLastNight] = useState("");
  const [note, setNote] = useState("");

  const formatUtcDay = (iso: string) =>
    format.dateTime(parseIsoToUtcDate(iso), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  const preview = useMemo(
    () =>
      parseSiteAvailabilityBlockInput({
        firstNight,
        lastNight,
        note,
      }),
    [firstNight, lastNight, note],
  );

  const endMin = firstNight ? addUtcDays(firstNight, 0) : undefined;

  const messageForReason = (reason: ParseSiteAvailabilityBlockReason) => {
    const key = AVAILABILITY_PARSE_REASON_MESSAGE_KEY[reason];
    if (reason === "note_too_long") {
      return t(key, { max: SITE_AVAILABILITY_NOTE_MAX });
    }
    return t(key);
  };

  const showActionError = (
    errorCode: Parameters<typeof translateErrorCode>[0],
    details?: Record<string, unknown>,
  ) => {
    if (details && isParseReason(details.reason)) {
      setError(messageForReason(details.reason));
      return;
    }
    setError(
      withErrorReference(
        translateErrorCode(errorCode, t_errors, tc("error"), details),
        details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  const handleCreate = () => {
    setError(null);
    if (!preview.ok) {
      setError(messageForReason(preview.reason));
      return;
    }

    startTransition(async () => {
      const result = await createSiteAvailabilityBlockAction(
        campgroundId,
        siteId,
        {
          firstNight: preview.firstNight,
          lastNight: preview.lastNight,
          note: preview.note,
        },
      );
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      setFirstNight("");
      setLastNight("");
      setNote("");
      router.refresh();
    });
  };

  const handleDelete = (block: SiteAvailabilityBlock) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteSiteAvailabilityBlockAction(
        campgroundId,
        siteId,
        block.id,
      );
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="space-y-10">
      <Card>
        <CardHeader>
          <CardTitle>{t("addTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("rangeHint")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
            <div className="space-y-2">
              <Label htmlFor="availability-first-night">
                {t("firstNightLabel")}
              </Label>
              <Input
                id="availability-first-night"
                type="date"
                value={firstNight}
                onChange={(e) => setFirstNight(e.target.value)}
                disabled={isPending}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="availability-last-night">
                {t("lastNightLabel")}
              </Label>
              <Input
                id="availability-last-night"
                type="date"
                value={lastNight}
                min={endMin}
                onChange={(e) => setLastNight(e.target.value)}
                disabled={isPending}
                required
              />
            </div>
          </div>
          {preview.ok ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {t("preview", {
                nights: preview.nights,
                first: formatUtcDay(preview.firstNight),
                last: formatUtcDay(preview.lastNight),
              })}
            </p>
          ) : null}
          <div className="space-y-2 max-w-xl">
            <Label htmlFor="availability-note">{t("noteLabel")}</Label>
            <Input
              id="availability-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={isPending}
              maxLength={SITE_AVAILABILITY_NOTE_MAX}
              placeholder={t("notePlaceholder")}
            />
          </div>
          <Button type="button" onClick={handleCreate} disabled={isPending}>
            {isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : null}
            {t("addBlock")}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("listTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-4">{t("listHint")}</p>
          {blocks.length === 0 ? (
            <p className="text-muted-foreground italic">{t("empty")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {blocks.map((block) => {
                const last = inclusiveLastNight(block.ends_on);
                const nights = Math.max(
                  1,
                  Math.round(
                    (parseIsoToUtcDate(block.ends_on).getTime() -
                      parseIsoToUtcDate(block.starts_on).getTime()) /
                      86_400_000,
                  ),
                );
                return (
                  <li
                    key={block.id}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 py-3"
                  >
                    <div className="space-y-1">
                      <p className="font-medium">
                        {t("rangeLabel", {
                          first: formatUtcDay(block.starts_on),
                          last: formatUtcDay(last),
                          nights,
                        })}
                      </p>
                      {block.note ? (
                        <p className="text-sm text-muted-foreground">
                          {block.note}
                        </p>
                      ) : null}
                    </div>
                    <DeleteButtonWithConfirmation
                      disabled={isPending}
                      title={t("deleteTitle")}
                      description={t("deleteDescription", {
                        first: formatUtcDay(block.starts_on),
                        last: formatUtcDay(last),
                      })}
                      onConfirm={() => handleDelete(block)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {error ? (
        <div className="text-sm text-destructive whitespace-pre-line">
          {error}
        </div>
      ) : null}
    </div>
  );
}
