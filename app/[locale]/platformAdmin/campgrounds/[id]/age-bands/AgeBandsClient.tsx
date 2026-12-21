"use client";

import { setCampgroundAgeBandsAction } from "@/app/actions/age-bands";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ageBandToFormRow,
  ageBandWriteToDomain,
  emptyAgeBandFormRow,
  parseAgeBandsForWrite,
  type AgeBandFormRow,
  type AgeBandParseReason,
} from "@/lib/age-band-admin";
import type { CampgroundAgeBand } from "@/lib/age-band-pricing";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { useRouter } from "@/i18n/navigation";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type DraftRow = AgeBandFormRow & { key: string };

type Props = {
  campgroundId: string;
  currency: GuestPriceCurrency;
  bands: CampgroundAgeBand[];
};

function toDraft(row: AgeBandFormRow): DraftRow {
  return { ...row, key: crypto.randomUUID() };
}

const PARSE_REASON_MESSAGE_KEY: Record<AgeBandParseReason, string> = {
  not_array: "errors.invalid",
  too_many: "errors.tooMany",
  invalid_code: "errors.invalidCode",
  duplicate_code: "errors.duplicateCode",
  invalid_age: "errors.invalidAge",
  must_start_at_zero: "errors.mustStartAtZero",
  not_contiguous: "errors.notContiguous",
  invalid_amount: "errors.invalidAmount",
  invalid_flag: "errors.invalid",
};

export default function AgeBandsClient({
  campgroundId,
  currency,
  bands,
}: Props) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("campgrounds.ageBands");
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [rows, setRows] = useState<DraftRow[]>(() =>
    bands.map(ageBandToFormRow).map(toDraft),
  );

  const updateRow = (index: number, patch: Partial<AgeBandFormRow>) => {
    setSaved(false);
    setRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  const saveBands = (nextRows: DraftRow[]) => {
    setError(null);
    setSaved(false);
    const parsed = parseAgeBandsForWrite(nextRows);
    if (!parsed.ok) {
      setError(t(PARSE_REASON_MESSAGE_KEY[parsed.reason]));
      return;
    }

    startTransition(async () => {
      try {
        const result = await setCampgroundAgeBandsAction({
          campgroundId,
          bands: nextRows,
        });
        if (!result.success) {
          setError(
            withErrorReference(
              translateErrorCode(
                result.errorCode,
                t_errors,
                tc("error"),
                result.details,
              ),
              result.details,
              (errorId) => tc("errorReference", { errorId }),
            ),
          );
          return;
        }
        setRows(
          parsed.bands.map(ageBandWriteToDomain).map(ageBandToFormRow).map(toDraft),
        );
        setSaved(true);
        router.refresh();
      } catch {
        setError(tc("error"));
      }
    });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <p className="text-sm text-muted-foreground">{t("hint")}</p>
          <p className="text-sm text-muted-foreground">
            {t("currencyHint", { currency })}
          </p>

          {rows.length === 0 ? (
            <p className="text-sm italic text-muted-foreground">{t("empty")}</p>
          ) : (
            <div className="space-y-6">
              {rows.map((row, index) => (
                <div
                  key={row.key}
                  className="space-y-4 rounded-md border p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-medium">
                      {t("bandHeading", { n: index + 1 })}
                    </h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isPending}
                      onClick={() => {
                        setSaved(false);
                        setRows((prev) => prev.filter((_, i) => i !== index));
                      }}
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      {t("removeBand")}
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-2">
                      <Label htmlFor={`age-band-code-${index}`}>
                        {t("codeLabel")}
                      </Label>
                      <Input
                        id={`age-band-code-${index}`}
                        value={row.code}
                        onChange={(e) =>
                          updateRow(index, { code: e.target.value })
                        }
                        placeholder={t("codePlaceholder")}
                        disabled={isPending}
                        {...PASSWORD_MANAGER_IGNORE_PROPS}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={`age-band-from-${index}`}>
                        {t("ageFromLabel")}
                      </Label>
                      <Input
                        id={`age-band-from-${index}`}
                        inputMode="numeric"
                        value={row.ageFrom}
                        onChange={(e) =>
                          updateRow(index, { ageFrom: e.target.value })
                        }
                        disabled={isPending}
                        {...PASSWORD_MANAGER_IGNORE_PROPS}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={`age-band-to-${index}`}>
                        {t("ageToLabel")}
                      </Label>
                      <Input
                        id={`age-band-to-${index}`}
                        inputMode="numeric"
                        value={row.ageTo}
                        onChange={(e) =>
                          updateRow(index, { ageTo: e.target.value })
                        }
                        disabled={isPending}
                        {...PASSWORD_MANAGER_IGNORE_PROPS}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={`age-band-amount-${index}`}>
                        {t("nightlyLabel", { currency })}
                      </Label>
                      <Input
                        id={`age-band-amount-${index}`}
                        inputMode="decimal"
                        value={row.nightlyAmount}
                        onChange={(e) =>
                          updateRow(index, { nightlyAmount: e.target.value })
                        }
                        disabled={isPending}
                        {...PASSWORD_MANAGER_IGNORE_PROPS}
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 sm:flex-row sm:gap-8">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`age-band-capacity-${index}`}
                        checked={row.countsTowardCapacity}
                        disabled={isPending}
                        onCheckedChange={(checked) =>
                          updateRow(index, {
                            countsTowardCapacity: checked === true,
                          })
                        }
                      />
                      <Label
                        htmlFor={`age-band-capacity-${index}`}
                        className="cursor-pointer"
                      >
                        {t("countsTowardCapacity")}
                      </Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`age-band-included-${index}`}
                        checked={row.countsTowardIncluded}
                        disabled={isPending}
                        onCheckedChange={(checked) =>
                          updateRow(index, {
                            countsTowardIncluded: checked === true,
                          })
                        }
                      />
                      <Label
                        htmlFor={`age-band-included-${index}`}
                        className="cursor-pointer"
                      >
                        {t("countsTowardIncluded")}
                      </Label>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isPending || rows.length >= 18}
              onClick={() => {
                setSaved(false);
                setRows((prev) => [
                  ...prev,
                  toDraft(emptyAgeBandFormRow(prev[prev.length - 1])),
                ]);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              {t("addBand")}
            </Button>
            <Button
              type="button"
              disabled={isPending}
              onClick={() => saveBands(rows)}
            >
              {isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {tc("processing")}
                </>
              ) : (
                tc("save")
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isPending || (rows.length === 0 && bands.length === 0)}
              onClick={() => {
                if (!confirm(t("clearConfirm"))) return;
                saveBands([]);
              }}
            >
              {t("clear")}
            </Button>
          </div>

          {saved ? (
            <p className="text-sm text-primary">{t("saved")}</p>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive whitespace-pre-line">
              {error}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
