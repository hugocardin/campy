"use client";

import {
  confirmSeasonalRenewalAction,
  releaseSeasonalRenewalAction,
  rolloverSeasonalRenewalsAction,
  saveCampgroundSeasonAction,
  saveSeasonSiteRateAction,
  saveSeasonTypeRateAction,
  setSiteStayModeAction,
} from "@/app/actions/seasonal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { CampgroundSeasonalData } from "@/data/campgrounds/get-campground-seasonal";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { SITE_STAY_MODES, type SiteStayMode } from "@/lib/seasonal";
import { inclusiveLastNight } from "@/lib/site-availability-blocks";
import { useRouter } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  currency: GuestPriceCurrency;
  data: CampgroundSeasonalData;
};

export default function SeasonalClient({ campgroundId, currency, data }: Props) {
  const t = useTranslations("campgrounds.seasonal");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!error && !notice) return;
    statusRef.current?.scrollIntoView({ block: "nearest" });
  }, [error, notice]);

  const selected = data.seasons.find((season) => season.id === data.selectedSeasonId);
  const siteTypes = useMemo(() => {
    const map = new Map<number, string>();
    for (const site of data.sites) {
      if (!map.has(site.siteTypeId)) map.set(site.siteTypeId, site.siteTypeCode);
    }
    return [...map.entries()];
  }, [data.sites]);

  const run = (work: () => Promise<void>) => {
    if (isPending) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        await work();
      } catch {
        setError(t("errors.unexpected"));
      }
    });
  };

  const fail = (result: {
    success: false;
    errorCode?: string;
    details?: Record<string, unknown>;
  }) => {
    setError(
      withErrorReference(
        translateErrorCode(result.errorCode, tErrors, tc("error"), result.details),
        result.details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  return (
    <div className="space-y-6">
      {error ? (
        <p
          ref={statusRef}
          role="alert"
          className="text-sm text-destructive whitespace-pre-line"
        >
          {error}
        </p>
      ) : null}
      {notice ? (
        <p ref={statusRef} role="status" className="text-sm text-primary">
          {notice}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("stayModesTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("stayModesHint")}</p>
          {data.sites.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noSites")}</p>
          ) : (
            data.sites.map((site) => (
              <form
                key={site.id}
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  const stayMode = String(form.get("stayMode") ?? "");
                  run(async () => {
                    const result = await setSiteStayModeAction({
                      campgroundId,
                      siteId: site.id,
                      stayMode,
                    });
                    if (!result.success) {
                      fail(result);
                      return;
                    }
                    setNotice(t("saved"));
                    router.refresh();
                  });
                }}
              >
                <div className="min-w-40">
                  <Label htmlFor={`stay-${site.id}`}>{site.name}</Label>
                  <select
                    id={`stay-${site.id}`}
                    name="stayMode"
                    defaultValue={site.stayMode}
                    className="mt-1 flex h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                  >
                    {SITE_STAY_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {t(`stayMode.${mode}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" disabled={isPending}>
                  {isPending ? <Loader2 className="animate-spin" /> : null}
                  {t("saveStayMode")}
                </Button>
              </form>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("seasonsTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("seasonsHint")}</p>
          <SeasonForm
            campgroundId={campgroundId}
            disabled={isPending}
            onSubmitSeason={(input) =>
              run(async () => {
                const result = await saveCampgroundSeasonAction(input);
                if (!result.success) {
                  fail(result);
                  return;
                }
                setNotice(t("saved"));
                router.refresh();
              })
            }
            labels={{
              name: t("seasonName"),
              start: t("startDate"),
              end: t("endDate"),
              deadline: t("renewalDeadline"),
              active: t("active"),
              save: t("createSeason"),
            }}
          />
          {data.seasons.map((season) => (
            <div key={season.id} className="rounded-lg border border-border p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {season.name} · {season.startDate} – {season.endDate}
                  {season.active ? "" : ` · ${t("inactive")}`}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    router.push(
                      `${routes.platformAdmin.campgroundSeasonal(campgroundId)}?season=${season.id}`,
                    )
                  }
                >
                  {t("manageSeason")}
                </Button>
              </div>
              <SeasonForm
                campgroundId={campgroundId}
                season={season}
                disabled={isPending}
                onSubmitSeason={(input) =>
                  run(async () => {
                    const result = await saveCampgroundSeasonAction(input);
                    if (!result.success) {
                      fail(result);
                      return;
                    }
                    setNotice(t("saved"));
                    router.refresh();
                  })
                }
                labels={{
                  name: t("seasonName"),
                  start: t("startDate"),
                  end: t("endDate"),
                  deadline: t("renewalDeadline"),
                  active: t("active"),
                  save: t("saveSeason"),
                }}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      {selected ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("ratesTitle", { season: selected.name })}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("ratesHint", { currency })}
            </p>
            {siteTypes.map(([siteTypeId, code]) => {
              const existing = data.typeRates.find(
                (rate) =>
                  rate.seasonId === selected.id && rate.siteTypeId === siteTypeId,
              );
              return (
                <form
                  key={`${selected.id}-${siteTypeId}-${existing?.amount ?? ""}`}
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const amount = String(new FormData(event.currentTarget).get("amount") ?? "");
                    run(async () => {
                      const result = await saveSeasonTypeRateAction({
                        campgroundId,
                        seasonId: selected.id,
                        siteTypeId,
                        amount,
                      });
                      if (!result.success) {
                        fail(result);
                        return;
                      }
                      setNotice(t("saved"));
                      router.refresh();
                    });
                  }}
                >
                  <div>
                    <Label htmlFor={`type-rate-${siteTypeId}`}>
                      {t("siteTypeRate", { code })}
                    </Label>
                    <Input
                      id={`type-rate-${siteTypeId}`}
                      name="amount"
                      defaultValue={existing ? String(existing.amount) : ""}
                      inputMode="decimal"
                    />
                  </div>
                  <Button type="submit" disabled={isPending}>
                    {t("saveRate")}
                  </Button>
                </form>
              );
            })}
            {data.sites
              .filter((site) => site.stayMode !== "nightly")
              .map((site) => {
                const existing = data.siteRates.find(
                  (rate) => rate.seasonId === selected.id && rate.siteId === site.id,
                );
                return (
                  <form
                    key={`${selected.id}-${site.id}-${existing?.amount ?? ""}`}
                    className="flex flex-wrap items-end gap-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const amount = String(
                        new FormData(event.currentTarget).get("amount") ?? "",
                      );
                      run(async () => {
                        const result = await saveSeasonSiteRateAction({
                          campgroundId,
                          seasonId: selected.id,
                          siteId: site.id,
                          amount,
                        });
                        if (!result.success) {
                          fail(result);
                          return;
                        }
                        setNotice(t("saved"));
                        router.refresh();
                      });
                    }}
                  >
                    <div>
                      <Label htmlFor={`site-rate-${site.id}`}>
                        {t("siteOverride", { name: site.name })}
                      </Label>
                      <Input
                        id={`site-rate-${site.id}`}
                        name="amount"
                        defaultValue={existing ? String(existing.amount) : ""}
                        inputMode="decimal"
                      />
                    </div>
                    <Button type="submit" disabled={isPending}>
                      {t("saveRate")}
                    </Button>
                  </form>
                );
              })}
          </CardContent>
        </Card>
      ) : null}

      {selected ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("rosterTitle", { season: selected.name })}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("rosterHint")}</p>
            <Button
              type="button"
              disabled={isPending}
              onClick={() =>
                run(async () => {
                  const result = await rolloverSeasonalRenewalsAction({
                    campgroundId,
                    seasonId: selected.id,
                  });
                  if (!result.success) {
                    fail(result);
                    return;
                  }
                  const held = result.data?.held ?? 0;
                  const sources = result.data?.sources ?? 0;
                  const skipped = result.data?.skipped;
                  const reasons = skipped
                    ? (
                        [
                          ["missing_rate", skipped.missing_rate],
                          ["conflict", skipped.conflict],
                          ["site_not_seasonal", skipped.site_not_seasonal],
                          ["already_held", skipped.already_held],
                        ] as const
                      )
                        .filter(([, count]) => count > 0)
                        .map(([reason, count]) =>
                          t(`rolloverSkip.${reason}`, { count }),
                        )
                    : [];
                  if (sources === 0) {
                    setNotice(t("rolloverNoGuests"));
                  } else if (reasons.length === 0) {
                    setNotice(t("rolloverDone", { count: held }));
                  } else {
                    setNotice(
                      `${t("rolloverDone", { count: held })}. ${t("rolloverSkipped", { reasons: reasons.join(" ") })}`,
                    );
                  }
                  router.refresh();
                })
              }
            >
              {t("rollover")}
            </Button>
            {data.roster.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("rosterEmpty")}</p>
            ) : (
              data.roster.map((row) => (
                <div
                  key={row.bookingId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
                >
                  <div>
                    <p className="font-medium">
                      {row.siteName} · {row.guestName ?? t("guestUnknown")}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {t(`rosterStatus.${row.statusName}` as "rosterStatus.confirmed")} ·{" "}
                      {row.checkIn} – {inclusiveLastNight(row.checkOut)} ·{" "}
                      {row.totalPrice} {currency}
                    </p>
                  </div>
                  {row.statusName === "renewal_hold" ? (
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        disabled={isPending}
                        onClick={() =>
                          run(async () => {
                            const result = await confirmSeasonalRenewalAction({
                              campgroundId,
                              bookingId: row.bookingId,
                            });
                            if (!result.success) {
                              fail(result);
                              return;
                            }
                            setNotice(t("confirmed"));
                            router.refresh();
                          })
                        }
                      >
                        {t("confirmRenewal")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isPending}
                        onClick={() =>
                          run(async () => {
                            const result = await releaseSeasonalRenewalAction({
                              campgroundId,
                              bookingId: row.bookingId,
                            });
                            if (!result.success) {
                              fail(result);
                              return;
                            }
                            setNotice(t("released"));
                            router.refresh();
                          })
                        }
                      >
                        {t("releaseRenewal")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function SeasonForm({
  campgroundId,
  season,
  disabled,
  onSubmitSeason,
  labels,
}: {
  campgroundId: string;
  season?: {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    renewalDeadline: string | null;
    active: boolean;
  };
  disabled: boolean;
  onSubmitSeason: (input: {
    campgroundId: string;
    seasonId?: string;
    name: string;
    startDate: string;
    endDate: string;
    renewalDeadline: string;
    active: boolean;
  }) => void;
  labels: {
    name: string;
    start: string;
    end: string;
    deadline: string;
    active: string;
    save: string;
  };
}) {
  return (
    <form
      className="grid gap-3 md:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        onSubmitSeason({
          campgroundId,
          seasonId: season?.id,
          name: String(form.get("name") ?? ""),
          startDate: String(form.get("startDate") ?? ""),
          endDate: String(form.get("endDate") ?? ""),
          renewalDeadline: String(form.get("renewalDeadline") ?? ""),
          active: form.get("active") === "on",
        });
      }}
    >
      <div>
        <Label>{labels.name}</Label>
        <Input name="name" defaultValue={season?.name ?? ""} required />
      </div>
      <div>
        <Label>{labels.start}</Label>
        <Input name="startDate" type="date" defaultValue={season?.startDate ?? ""} required />
      </div>
      <div>
        <Label>{labels.end}</Label>
        <Input name="endDate" type="date" defaultValue={season?.endDate ?? ""} required />
      </div>
      <div>
        <Label>{labels.deadline}</Label>
        <Input
          name="renewalDeadline"
          type="date"
          defaultValue={season?.renewalDeadline ?? ""}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input name="active" type="checkbox" defaultChecked={season?.active ?? true} />
        {labels.active}
      </label>
      <div>
        <Button type="submit" disabled={disabled}>
          {labels.save}
        </Button>
      </div>
    </form>
  );
}

export type { SiteStayMode };
