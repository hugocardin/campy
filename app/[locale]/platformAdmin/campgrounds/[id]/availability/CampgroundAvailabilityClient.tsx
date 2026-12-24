"use client";

import {
  createBulkSiteAvailabilityBlocksAction,
  deleteBulkSiteAvailabilityBlocksAction,
} from "@/app/actions/site-availability";
import { DeleteButtonWithConfirmation } from "@/components/dialogs/DeleteButtonWithConfirmation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  parkOpsCardClass,
  parkOpsCardListClass,
} from "@/components/park-ops/park-ops-list";
import type { SiteAvailabilityBlock } from "@/entities/site-availability-block";
import { Link, useRouter } from "@/i18n/navigation";
import { formatCanadianDateTime } from "@/lib/format-locale";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";
import {
  inclusiveLastNight,
  nightIsBlocked,
  nightsBetween,
  parseSiteAvailabilityBlockInput,
  shiftUtcMonth,
  SITE_AVAILABILITY_BULK_CONFLICT_NAMES_MAX,
  SITE_AVAILABILITY_BULK_MAX_DELETE,
  SITE_AVAILABILITY_NOTE_MAX,
  utcDaysInMonth,
  utcMonthBeforeListFloor,
  utcYearMonth,
} from "@/lib/site-availability-blocks";
import {
  availabilityParseMessage,
  isAvailabilityParseReason,
  parseIsoToUtcDate,
} from "@/lib/site-availability-ui";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";

type SiteOption = { id: string; name: string };

/** Live stay used only to paint booked nights and turnover days. */
export type AvailabilityStay = {
  siteId: string;
  checkIn: string;
  checkOut: string;
};

type Props = {
  campgroundId: string;
  sites: SiteOption[];
  blocks: SiteAvailabilityBlock[];
  /** Same floor the server used when loading `blocks`. */
  listFloor: string;
  /** False when checkout and a new arrival cannot share a day. */
  sameDayTurnover: boolean;
  stays: AvailabilityStay[];
  /** True when live stays could not be loaded, so the calendar must not show them as open. */
  staysUnavailable?: boolean;
};

function conflictNamesFromDetails(
  details?: Record<string, unknown>,
): string[] {
  const names = details?.conflictSiteNames;
  if (!Array.isArray(names)) return [];
  return names.filter((n): n is string => typeof n === "string" && n.length > 0);
}

function formatConflictSitesList(
  names: string[],
  moreLabel: (n: number) => string,
): string {
  if (names.length <= SITE_AVAILABILITY_BULK_CONFLICT_NAMES_MAX) {
    return names.join(", ");
  }
  const shown = names.slice(0, SITE_AVAILABILITY_BULK_CONFLICT_NAMES_MAX);
  const rest = names.length - SITE_AVAILABILITY_BULK_CONFLICT_NAMES_MAX;
  return `${shown.join(", ")}, ${moreLabel(rest)}`;
}

export default function CampgroundAvailabilityClient({
  campgroundId,
  sites,
  blocks,
  listFloor,
  sameDayTurnover,
  stays,
  staysUnavailable = false,
}: Props) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("sites.availability");
  const tb = useTranslations("sites.availability.bulk");
  const locale = useLocale();
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [selectedSiteIds, setSelectedSiteIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [firstNight, setFirstNight] = useState("");
  const [lastNight, setLastNight] = useState("");
  const [note, setNote] = useState("");

  const [selectedBlockIds, setSelectedBlockIds] = useState<Set<string>>(
    () => new Set(),
  );

  const initialMonth = utcYearMonth();
  const [viewYear, setViewYear] = useState(initialMonth.year);
  const [viewMonth, setViewMonth] = useState(initialMonth.month);

  const siteNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const site of sites) {
      map.set(site.id, site.name);
    }
    return map;
  }, [sites]);

  const monthDays = useMemo(
    () => utcDaysInMonth(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  const monthDayLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const day of monthDays) {
      map.set(
        day,
        formatCanadianDateTime(locale, parseIsoToUtcDate(day), {
          dateStyle: "medium",
          timeZone: "UTC",
        }),
      );
    }
    return map;
  }, [locale, monthDays]);

  const blockedBySite = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const site of sites) {
      map.set(site.id, new Set());
    }
    for (const block of blocks) {
      const set = map.get(block.site_id);
      if (!set) continue;
      for (const day of monthDays) {
        if (nightIsBlocked(day, block.starts_on, block.ends_on)) {
          set.add(day);
        }
      }
    }
    return map;
  }, [blocks, monthDays, sites]);

  const bookedBySite = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const site of sites) {
      map.set(site.id, new Set());
    }
    for (const stay of stays) {
      const set = map.get(stay.siteId);
      if (!set) continue;
      for (const day of monthDays) {
        if (day >= stay.checkIn && day < stay.checkOut) {
          set.add(day);
        }
      }
    }
    return map;
  }, [monthDays, sites, stays]);

  const turnoverBySite = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const site of sites) {
      map.set(site.id, new Set());
    }
    if (sameDayTurnover) return map;
    for (const stay of stays) {
      const set = map.get(stay.siteId);
      if (!set) continue;
      if (monthDays.includes(stay.checkOut)) {
        set.add(stay.checkOut);
      }
    }
    return map;
  }, [monthDays, sameDayTurnover, sites, stays]);

  const monthLabel = formatCanadianDateTime(
    locale,
    new Date(Date.UTC(viewYear, viewMonth - 1, 1)),
    { month: "long", year: "numeric", timeZone: "UTC" },
  );

  const formatUtcDay = (iso: string) =>
    monthDayLabels.get(iso) ??
    formatCanadianDateTime(locale, parseIsoToUtcDate(iso), {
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

  const endMin = firstNight || undefined;
  const allSitesSelected =
    sites.length > 0 && selectedSiteIds.size === sites.length;
  const someSitesSelected =
    selectedSiteIds.size > 0 && selectedSiteIds.size < sites.length;

  // Ignore stale ids after refresh / concurrent deletes (no setState-in-effect).
  const liveSelectedBlockIds = useMemo(() => {
    const live = new Set(blocks.map((b) => b.id));
    const next = new Set<string>();
    for (const id of selectedBlockIds) {
      if (live.has(id)) next.add(id);
    }
    return next;
  }, [blocks, selectedBlockIds]);

  const selectableBlockCount = Math.min(
    blocks.length,
    SITE_AVAILABILITY_BULK_MAX_DELETE,
  );
  const blocksExceedCap = blocks.length > SITE_AVAILABILITY_BULK_MAX_DELETE;
  const previousMonth = shiftUtcMonth(viewYear, viewMonth, -1);
  const prevMonthDisabled = utcMonthBeforeListFloor(
    previousMonth.year,
    previousMonth.month,
    listFloor,
  );

  const showActionError = (
    errorCode: Parameters<typeof translateErrorCode>[0],
    details?: Record<string, unknown>,
  ) => {
    if (details && isAvailabilityParseReason(details.reason)) {
      setError(availabilityParseMessage(details.reason, t));
      return;
    }

    const field = details?.field;
    const reason = details?.reason;
    if (field === "site_ids" || field === "block_ids") {
      if (reason === "empty") {
        setError(field === "site_ids" ? tb("errors.noSites") : tb("errors.noBlocks"));
        return;
      }
      if (reason === "too_many") {
        setError(
          field === "site_ids"
            ? tb("errors.tooManySites")
            : tb("errors.tooManyBlocks"),
        );
        return;
      }
      if (reason === "invalid_id" || reason === "duplicate") {
        setError(
          field === "site_ids"
            ? tb("errors.invalidSites")
            : tb("errors.invalidBlocks"),
        );
        return;
      }
      if (reason === "not_in_campground") {
        setError(tb("errors.sitesGone"));
        return;
      }
    }

    if (reason === "partial_delete") {
      const deleted =
        typeof details?.deleted === "number" ? details.deleted : 0;
      const requested =
        typeof details?.requested === "number" ? details.requested : 0;
      setError(
        deleted === 0
          ? tb("errors.noneDeleted")
          : tb("partialDeleted", { deleted, requested }),
      );
      return;
    }

    const conflicts = conflictNamesFromDetails(details);
    if (conflicts.length > 0) {
      const sitesList = formatConflictSitesList(conflicts, (n) =>
        tb("conflictsMore", { count: n }),
      );
      const kind = details?.conflictKind;
      const message =
        kind === "bookings"
          ? tb("errors.bookingSites", {
              count: conflicts.length,
              sites: sitesList,
            })
          : tb("errors.overlapSites", {
              count: conflicts.length,
              sites: sitesList,
            });
      setError(
        withErrorReference(message, details, (errorId) =>
          tc("errorReference", { errorId }),
        ),
      );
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

  const toggleSite = (siteId: string, checked: boolean) => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(siteId);
      else next.delete(siteId);
      return next;
    });
  };

  const toggleAllSites = (checked: boolean) => {
    setSelectedSiteIds(checked ? new Set(sites.map((s) => s.id)) : new Set());
  };

  const toggleBlock = (blockId: string, checked: boolean) => {
    setSelectedBlockIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(blockId);
      else next.delete(blockId);
      return next;
    });
  };

  const toggleAllBlocks = (checked: boolean) => {
    if (!checked) {
      setSelectedBlockIds(new Set());
      return;
    }
    setSelectedBlockIds(
      new Set(blocks.slice(0, SITE_AVAILABILITY_BULK_MAX_DELETE).map((b) => b.id)),
    );
  };

  const handleBulkCreate = () => {
    setError(null);
    setSuccess(null);
    if (selectedSiteIds.size === 0) {
      setError(tb("errors.noSites"));
      return;
    }
    if (!preview.ok) {
      setError(availabilityParseMessage(preview.reason, t));
      return;
    }

    const confirmed = window.confirm(
      tb("confirmBlock", {
        count: selectedSiteIds.size,
        first: formatUtcDay(preview.firstNight),
        last: formatUtcDay(preview.lastNight),
      }),
    );
    if (!confirmed) return;

    startTransition(async () => {
      const result = await createBulkSiteAvailabilityBlocksAction(
        campgroundId,
        {
          siteIds: Array.from(selectedSiteIds),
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
      setSuccess(tb("created", { count: result.data.created }));
      router.refresh();
    });
  };

  const handleBulkDelete = () => {
    setError(null);
    setSuccess(null);
    if (liveSelectedBlockIds.size === 0) {
      setError(tb("errors.noBlocks"));
      return;
    }

    startTransition(async () => {
      const result = await deleteBulkSiteAvailabilityBlocksAction(
        campgroundId,
        Array.from(liveSelectedBlockIds),
      );
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        if (result.details?.reason === "partial_delete") {
          setSelectedBlockIds(new Set());
          router.refresh();
        }
        return;
      }
      setSelectedBlockIds(new Set());
      setSuccess(tb("deleted", { count: result.data.deleted }));
      router.refresh();
    });
  };

  const shiftMonth = (delta: number) => {
    const next = shiftUtcMonth(viewYear, viewMonth, delta);
    if (delta < 0 && utcMonthBeforeListFloor(next.year, next.month, listFloor)) {
      return;
    }
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  return (
    <div className="space-y-10">
      <Card>
        <CardHeader>
          <CardTitle>{tb("calendarTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{tb("calendarHint")}</p>
          {staysUnavailable ? (
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {tb("staysUnavailable")}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => shiftMonth(-1)}
              disabled={isPending || prevMonthDisabled}
              aria-label={tb("prevMonth")}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <p className="min-w-40 text-center font-medium">{monthLabel}</p>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => shiftMonth(1)}
              disabled={isPending}
              aria-label={tb("nextMonth")}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          {sites.length === 0 ? (
            <p className="text-muted-foreground italic">{tb("noSites")}</p>
          ) : (
            <>
            <ul className={parkOpsCardListClass}>
              {sites.map((site) => {
                const blockedDays = blockedBySite.get(site.id);
                const blockedCount = monthDays.filter((day) => {
                  if (day < listFloor) return false;
                  return blockedDays?.has(day) ?? false;
                }).length;
                return (
                  <li key={site.id}>
                    <Link
                      href={routes.platformAdmin.campgroundSiteAvailability(
                        campgroundId,
                        site.id,
                      )}
                      className={parkOpsCardClass}
                    >
                      <p className="font-medium">{site.name}</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {tb("mobileBlocked", {
                          count: blockedCount,
                          month: monthLabel,
                        })}
                      </p>
                      <p className="mt-2 text-sm text-link">
                        {tb("mobileOpenCalendar")}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto rounded-xl border border-border md:block">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="sticky left-0 z-10 bg-muted/40 px-2 py-2 text-left font-medium">
                      {tb("siteColumn")}
                    </th>
                    {monthDays.map((day) => (
                      <th
                        key={day}
                        className="px-0.5 py-2 text-center font-normal text-muted-foreground"
                        title={monthDayLabels.get(day)}
                      >
                        {day.slice(8)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sites.map((site) => {
                    const blockedDays = blockedBySite.get(site.id);
                    const bookedDays = bookedBySite.get(site.id);
                    const turnoverDays = turnoverBySite.get(site.id);
                    return (
                      <tr key={site.id} className="border-b last:border-0">
                        <td className="sticky left-0 z-10 max-w-40 truncate bg-background px-2 py-1.5 font-medium">
                          <Link
                            href={routes.platformAdmin.campgroundSiteAvailability(
                              campgroundId,
                              site.id,
                            )}
                            className="underline-offset-2 hover:underline"
                          >
                            {site.name}
                          </Link>
                        </td>
                        {monthDays.map((day) => {
                          const dayLabel = monthDayLabels.get(day) ?? day;
                          const notLoaded = day < listFloor;
                          const blocked =
                            !notLoaded && (blockedDays?.has(day) ?? false);
                          const staysUnknown =
                            !notLoaded && !blocked && staysUnavailable;
                          const booked =
                            !notLoaded &&
                            !blocked &&
                            !staysUnknown &&
                            (bookedDays?.has(day) ?? false);
                          const turnover =
                            !notLoaded &&
                            !blocked &&
                            !staysUnknown &&
                            !booked &&
                            (turnoverDays?.has(day) ?? false);
                          const label = notLoaded
                            ? tb("cellNotLoaded", {
                                site: site.name,
                                day: dayLabel,
                              })
                            : blocked
                              ? tb("cellBlocked", {
                                  site: site.name,
                                  day: dayLabel,
                                })
                              : staysUnknown
                                ? tb("cellStaysUnknown", {
                                    site: site.name,
                                    day: dayLabel,
                                  })
                                : booked
                                  ? tb("cellBooked", {
                                      site: site.name,
                                      day: dayLabel,
                                    })
                                  : turnover
                                    ? tb("cellTurnover", {
                                        site: site.name,
                                        day: dayLabel,
                                      })
                                    : tb("cellOpen", {
                                        site: site.name,
                                        day: dayLabel,
                                      });
                          const cellClass = notLoaded || staysUnknown
                            ? "mx-auto block h-4 w-4 rounded-sm bg-muted/40 ring-1 ring-inset ring-border"
                            : blocked
                              ? "mx-auto block h-4 w-4 rounded-sm bg-destructive/80"
                              : booked
                                ? "mx-auto block h-4 w-4 rounded-sm bg-amber-600/80"
                                : turnover
                                  ? "mx-auto block h-4 w-4 rounded-sm bg-amber-600/35 ring-1 ring-inset ring-amber-700"
                                  : "mx-auto block h-4 w-4 rounded-sm bg-muted";
                          return (
                            <td key={day} className="px-0.5 py-1 text-center">
                              <span
                                className={cellClass}
                                title={label}
                                aria-label={label}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
          <div className="hidden flex-wrap gap-4 text-sm text-muted-foreground md:flex">
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm bg-destructive/80" />
              {tb("legendBlocked")}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm bg-amber-600/80" />
              {tb("legendBooked")}
            </span>
            {sameDayTurnover ? null : (
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-3 rounded-sm bg-amber-600/35 ring-1 ring-inset ring-amber-700" />
                {tb("legendTurnover")}
              </span>
            )}
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm bg-muted" />
              {tb("legendOpen")}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm bg-muted/40 ring-1 ring-inset ring-border" />
              {tb("legendNotLoaded")}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tb("blockTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{tb("blockHint")}</p>

          {sites.length === 0 ? (
            <p className="text-muted-foreground italic">{tb("noSites")}</p>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="bulk-select-all-sites"
                    checked={
                      allSitesSelected
                        ? true
                        : someSitesSelected
                          ? "indeterminate"
                          : false
                    }
                    onCheckedChange={(value) =>
                      toggleAllSites(value === true)
                    }
                    disabled={isPending}
                  />
                  <Label htmlFor="bulk-select-all-sites">
                    {tb("selectAllSites", { count: sites.length })}
                  </Label>
                </div>
                <ul className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-3">
                  {sites.map((site) => {
                    const checked = selectedSiteIds.has(site.id);
                    const inputId = `bulk-site-${site.id}`;
                    return (
                      <li key={site.id} className="flex items-center gap-2">
                        <Checkbox
                          id={inputId}
                          checked={checked}
                          onCheckedChange={(value) =>
                            toggleSite(site.id, value === true)
                          }
                          disabled={isPending}
                        />
                        <Label htmlFor={inputId} className="font-normal">
                          {site.name}
                        </Label>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-sm text-muted-foreground">
                  {tb("selectedSites", { count: selectedSiteIds.size })}
                </p>
              </div>

              <p className="text-sm text-muted-foreground">{t("rangeHint")}</p>
              <div className="grid max-w-xl grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="bulk-first-night">{t("firstNightLabel")}</Label>
                  <Input
                    id="bulk-first-night"
                    type="date"
                    value={firstNight}
                    onChange={(e) => setFirstNight(e.target.value)}
                    disabled={isPending}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bulk-last-night">{t("lastNightLabel")}</Label>
                  <Input
                    id="bulk-last-night"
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
              <div className="max-w-xl space-y-2">
                <Label htmlFor="bulk-note">{t("noteLabel")}</Label>
                <Input
                  id="bulk-note"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={isPending}
                  maxLength={SITE_AVAILABILITY_NOTE_MAX}
                  placeholder={t("notePlaceholder")}
                />
              </div>
              <Button
                type="button"
                onClick={handleBulkCreate}
                disabled={isPending || selectedSiteIds.size === 0}
              >
                {isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : null}
                {tb("addBlocks")}
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tb("listTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{tb("listHint")}</p>
          {blocks.length === 0 ? (
            <p className="text-muted-foreground italic">{tb("empty")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="bulk-select-all-blocks"
                    checked={
                      liveSelectedBlockIds.size > 0 &&
                      liveSelectedBlockIds.size === selectableBlockCount
                        ? true
                        : liveSelectedBlockIds.size > 0
                          ? "indeterminate"
                          : false
                    }
                    onCheckedChange={(value) =>
                      toggleAllBlocks(value === true)
                    }
                    disabled={isPending}
                  />
                  <Label htmlFor="bulk-select-all-blocks">
                    {blocksExceedCap
                      ? tb("selectAllBlocksCapped", {
                          max: SITE_AVAILABILITY_BULK_MAX_DELETE,
                        })
                      : tb("selectAllBlocks")}
                  </Label>
                </div>
                {blocksExceedCap ? (
                  <p className="text-sm text-muted-foreground">
                    {tb("selectAllBlocksHint", {
                      max: SITE_AVAILABILITY_BULK_MAX_DELETE,
                      total: blocks.length,
                    })}
                  </p>
                ) : null}
                <DeleteButtonWithConfirmation
                  disabled={isPending || liveSelectedBlockIds.size === 0}
                  title={tb("deleteTitle")}
                  description={tb("deleteDescription", {
                    count: liveSelectedBlockIds.size,
                  })}
                  onConfirm={handleBulkDelete}
                />
              </div>
              <ul className="divide-y divide-border">
                {blocks.map((block) => {
                  const last = inclusiveLastNight(block.ends_on);
                  const nights = nightsBetween(block.starts_on, block.ends_on);
                  const siteName =
                    siteNameById.get(block.site_id) ?? tb("unknownSite");
                  const inputId = `bulk-block-${block.id}`;
                  return (
                    <li
                      key={block.id}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex items-start gap-3">
                        <Checkbox
                          id={inputId}
                          checked={liveSelectedBlockIds.has(block.id)}
                          onCheckedChange={(value) =>
                            toggleBlock(block.id, value === true)
                          }
                          disabled={isPending}
                          className="mt-1"
                        />
                        <div className="space-y-1">
                          <Label
                            htmlFor={inputId}
                            className="font-medium leading-snug"
                          >
                            {tb("blockRow", {
                              site: siteName,
                              first: formatUtcDay(block.starts_on),
                              last: formatUtcDay(last),
                              nights,
                            })}
                          </Label>
                          {block.note ? (
                            <p className="text-sm text-muted-foreground">
                              {block.note}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <Button asChild variant="ghost" size="sm">
                        <Link
                          href={routes.platformAdmin.campgroundSiteAvailability(
                            campgroundId,
                            block.site_id,
                          )}
                        >
                          {tb("openSite")}
                        </Link>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </CardContent>
      </Card>

      {success ? (
        <div className="text-sm text-success" role="status">
          {success}
        </div>
      ) : null}
      {error ? (
        <div className="whitespace-pre-line text-sm text-destructive">
          {error}
        </div>
      ) : null}
    </div>
  );
}
