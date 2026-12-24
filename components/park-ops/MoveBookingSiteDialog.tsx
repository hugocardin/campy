"use client";

import {
  listBookingSiteMoveCandidatesAction,
  moveBookingSiteAction,
} from "@/app/actions/booking-site-move";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  formatCampgroundPricePerNight,
  parseGuestPriceCurrency,
} from "@/lib/campground-price";
import {
  canadianIntlLocale,
  formatCanadianDateTime,
} from "@/lib/format-locale";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import {
  BOOKING_SITE_MOVE_REASON_MAX,
  type BookingSiteMoveCandidate,
  type BookingSiteMoveHistoryItem,
  type BookingSiteMoveWarning,
} from "@/lib/park-ops-booking-move";
import { cn } from "@/lib/utils";
import { useRouter } from "@/i18n/navigation";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  bookingId: string;
  currentSiteName: string | null;
  originalTotal: number;
  currency: string | null;
  locale: string;
  timeZone: string;
  history: BookingSiteMoveHistoryItem[];
  canMove: boolean;
};

function formatAmount(
  amount: number,
  locale: string,
  currency: string | null,
): string {
  const known = parseGuestPriceCurrency(currency);
  if (!known) {
    return new Intl.NumberFormat(canadianIntlLocale(locale), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }
  return (
    formatCampgroundPricePerNight(amount, locale, known, {
      fractionDigits: 2,
    }) ?? amount.toFixed(2)
  );
}

function formatMoveTime(locale: string, iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatCanadianDateTime(locale, date, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
}

export default function MoveBookingSiteDialog({
  campgroundId,
  bookingId,
  currentSiteName,
  originalTotal,
  currency,
  locale,
  timeZone,
  history,
  canMove,
}: Props) {
  const t = useTranslations("campgrounds.AdminCampgroundBookingsPage");
  const tSites = useTranslations("sites");
  const tErrors = useTranslations("errors");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const titleId = useId();
  const priceName = useId();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<BookingSiteMoveCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keepPrice, setKeepPrice] = useState(true);
  const [overrideWarnings, setOverrideWarnings] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const selected = candidates.find((row) => row.siteId === selectedId) ?? null;
  const quoted = selected?.quotedPrice ?? null;
  const delta = quoted == null ? null : quoted - originalTotal;

  function closeDialog() {
    if (pending) return;
    setOpen(false);
  }

  function openDialog() {
    setLoading(true);
    setError(null);
    setSelectedId(null);
    setKeepPrice(true);
    setOverrideWarnings(false);
    setReason("");
    setCandidates([]);
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void listBookingSiteMoveCandidatesAction({ campgroundId, bookingId })
      .then((result) => {
        if (cancelled) return;
        setLoading(false);
        if (!result.success) {
          setCandidates([]);
          setError(
            withErrorReference(
              translateErrorCode(
                result.errorCode,
                tErrors,
                t("move.loadError"),
              ),
              result.details,
              (errorId) => tCommon("errorReference", { errorId }),
            ),
          );
          return;
        }
        setCandidates(result.data);
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setCandidates([]);
        setError(t("move.loadError"));
      });
    return () => {
      cancelled = true;
    };
  }, [open, campgroundId, bookingId, t, tErrors, tCommon]);

  useEffect(() => {
    if (!open || pending) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pending]);

  function siteTypeLabel(code: string | null): string {
    if (code === "TENT" || code === "RV" || code === "RV_AND_TENT" || code === "LODGING") {
      return tSites(`types.${code}`);
    }
    return code ?? t("move.unknownType");
  }

  function warningText(warning: BookingSiteMoveWarning): string {
    if (warning.code === "rig_length") {
      return t("move.warningRig", {
        current: warning.currentMax,
        target: warning.targetMax,
      });
    }
    if (warning.code === "amps") {
      const labels = warning.missing.map((amp) => {
        if (amp === 15) return tSites("electricityAmps.amp15");
        if (amp === 30) return tSites("electricityAmps.amp30");
        if (amp === 50) return tSites("electricityAmps.amp50");
        return String(amp);
      });
      return t("move.warningAmps", { amps: labels.join(", ") });
    }
    if (warning.code === "site_type") {
      const fromLabel = siteTypeLabel(warning.fromCode);
      const toLabel = siteTypeLabel(warning.toCode);
      return t("move.warningSiteType", { from: fromLabel, to: toLabel });
    }
    if (warning.code === "party_size") {
      return t("move.warningParty", {
        party: warning.party,
        max: warning.maxGuests,
      });
    }
    return t("move.warningUnknown");
  }

  function historyPrice(item: BookingSiteMoveHistoryItem): string {
    if (item.priceKept) return t("move.historyKept");
    return t("move.historyRequoted", {
      amount: formatAmount(item.newTotal, locale, currency),
      previous: formatAmount(item.oldTotal, locale, currency),
    });
  }

  function submit() {
    if (!selected) return;
    if (selected.warnings.length > 0 && !overrideWarnings) {
      setError(t("move.overrideRequired"));
      return;
    }
    startTransition(async () => {
      setError(null);
      try {
        const result = await moveBookingSiteAction({
          campgroundId,
          bookingId,
          targetSiteId: selected.siteId,
          keepPrice,
          reason,
        });
        if (!result.success) {
          setError(
            withErrorReference(
              translateErrorCode(
                result.errorCode,
                tErrors,
                t("move.submitError"),
              ),
              result.details,
              (errorId) => tCommon("errorReference", { errorId }),
            ),
          );
          return;
        }
        setOpen(false);
        router.refresh();
      } catch {
        setError(t("move.submitError"));
      }
    });
  }

  return (
    <div className="mt-3 space-y-2">
      {canMove ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={openDialog}
        >
          {t("move.action")}
        </Button>
      ) : null}
      {history.length > 0 ? (
        <div className="text-xs text-muted-foreground">
          <p className="font-medium text-foreground">{t("move.historyTitle")}</p>
          <ul className="mt-1 space-y-1">
            {history.map((item) => (
              <li key={item.id}>
                {t("move.historyItem", {
                  when: formatMoveTime(locale, item.createdAt, timeZone),
                  from: item.fromSiteName ?? t("siteUnavailable"),
                  to: item.toSiteName ?? t("siteUnavailable"),
                  price: historyPrice(item),
                })}
                {item.reason ? ` — ${item.reason}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
          role="presentation"
          onClick={closeDialog}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-border bg-background p-4 shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id={titleId} className="text-lg font-semibold">
              {t("move.title")}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("move.description", {
                site: currentSiteName ?? t("siteUnavailable"),
              })}
            </p>

            {loading ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("move.loading")}
              </p>
            ) : error && candidates.length === 0 ? null : candidates.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">
                {t("move.empty")}
              </p>
            ) : (
              <ul className="mt-4 space-y-2">
                {candidates.map((candidate) => {
                  const active = candidate.siteId === selectedId;
                  return (
                    <li key={candidate.siteId}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(candidate.siteId);
                          setOverrideWarnings(false);
                          setError(null);
                        }}
                        className={cn(
                          "w-full rounded-md border px-3 py-2 text-left text-sm",
                          active
                            ? "border-primary bg-primary-soft"
                            : "border-border bg-card",
                        )}
                      >
                        <span className="font-medium">{candidate.siteName}</span>
                        <span className="mt-1 block text-muted-foreground">
                          {t("move.quotedPrice", {
                            amount: formatAmount(
                              candidate.quotedPrice,
                              locale,
                              currency,
                            ),
                          })}
                        </span>
                        {candidate.warnings.map((warning, index) => (
                          <span
                            key={`${warning.code}-${index}`}
                            className="mt-2 block text-warning"
                          >
                            {warningText(warning)}
                          </span>
                        ))}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {selected ? (
              <div className="mt-4 space-y-3">
                <div className="grid grid-cols-1 gap-1 text-sm">
                  <p>
                    {t("move.originalTotal", {
                      amount: formatAmount(originalTotal, locale, currency),
                    })}
                  </p>
                  <p>
                    {t("move.newTotal", {
                      amount: formatAmount(selected.quotedPrice, locale, currency),
                    })}
                  </p>
                  <p>
                    {t("move.delta", {
                      amount: formatAmount(delta ?? 0, locale, currency),
                    })}
                  </p>
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">
                    {t("move.priceChoice")}
                  </legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={priceName}
                      checked={keepPrice}
                      onChange={() => setKeepPrice(true)}
                    />
                    {t("move.keepPrice")}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={priceName}
                      checked={!keepPrice}
                      onChange={() => setKeepPrice(false)}
                    />
                    {t("move.updatePrice")}
                  </label>
                </fieldset>
                {selected.warnings.length > 0 ? (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={overrideWarnings}
                      onChange={(event) =>
                        setOverrideWarnings(event.target.checked)
                      }
                    />
                    {t("move.override")}
                  </label>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor={reasonId}>{t("move.reasonLabel")}</Label>
                  <Textarea
                    id={reasonId}
                    value={reason}
                    maxLength={BOOKING_SITE_MOVE_REASON_MAX}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder={t("move.reasonPlaceholder")}
                  />
                </div>
              </div>
            ) : null}

            {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}

            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={closeDialog}
              >
                {t("move.cancel")}
              </Button>
              <Button
                type="button"
                disabled={!selected || pending || loading}
                onClick={submit}
              >
                {pending ? t("move.saving") : t("move.confirm")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
