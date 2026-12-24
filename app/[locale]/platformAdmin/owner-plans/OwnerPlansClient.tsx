"use client";

import {
  updateDepositRefundRuleAction,
  updateOwnerPlanFeeAction,
} from "@/app/actions/owner-plans";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  DepositRefundRuleRow,
  OwnerPlanFeeRow,
} from "@/data/owner-plans/get-owner-plan-settings";
import { useRouter } from "@/i18n/navigation";
import {
  translateErrorCode,
  withErrorReference,
  type ActionResult,
} from "@/lib/errors";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  fees: OwnerPlanFeeRow[];
  refundRules: DepositRefundRuleRow[];
};

function feeKey(row: OwnerPlanFeeRow): string {
  return `${row.planCode}:${row.currency}`;
}

export default function OwnerPlansClient({ fees, refundRules }: Props) {
  const t = useTranslations("ownerPlans.AdminOwnerPlansPage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feeDrafts, setFeeDrafts] = useState(() =>
    Object.fromEntries(
      fees.map((row) => [
        feeKey(row),
        {
          monthlyFee: String(row.monthlyFee),
          commissionPercent: String(row.commissionPercent),
          minimumFee: String(row.minimumFee),
        },
      ]),
    ),
  );
  const [ruleDrafts, setRuleDrafts] = useState(() =>
    Object.fromEntries(
      refundRules.map((row) => [
        row.country,
        {
          graceHours: String(row.graceHours),
          minDaysBeforeStay: String(row.minDaysBeforeStay),
        },
      ]),
    ),
  );

  function showActionError(result: Extract<ActionResult<unknown>, { success: false }>) {
    setMessage(null);
    setError(
      withErrorReference(
        translateErrorCode(
          result.errorCode,
          tErrors,
          tc("error"),
          result.details,
        ),
        result.details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  }

  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground">{t("placeholderHint")}</p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {message ? <p className="text-sm text-primary">{message}</p> : null}

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t("feesTitle")}</h2>
        <div className="space-y-4">
          {fees.map((row) => {
            const draft = feeDrafts[feeKey(row)] ?? {
              monthlyFee: String(row.monthlyFee),
              commissionPercent: String(row.commissionPercent),
              minimumFee: String(row.minimumFee),
            };
            return (
              <form
                key={feeKey(row)}
                className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-6"
                onSubmit={(event) => {
                  event.preventDefault();
                  setError(null);
                  setMessage(null);
                  startTransition(async () => {
                    const result = await updateOwnerPlanFeeAction({
                      planCode: row.planCode,
                      currency: row.currency,
                      monthlyFee: draft.monthlyFee,
                      commissionPercent: draft.commissionPercent,
                      minimumFee: draft.minimumFee,
                    });
                    if (!result.success) {
                      showActionError(result);
                      return;
                    }
                    setMessage(t("feeSaved"));
                    router.refresh();
                  });
                }}
              >
                <div className="flex items-center gap-2 lg:col-span-2">
                  <p className="font-medium">
                    {t(`plans.${row.planCode}`)} · {row.currency}
                  </p>
                  {row.isPlaceholder ? (
                    <Badge variant="outline">{t("placeholderBadge")}</Badge>
                  ) : null}
                </div>
                <div>
                  <Label htmlFor={`${feeKey(row)}-monthly`}>
                    {t("monthlyFeeLabel")}
                  </Label>
                  <Input
                    id={`${feeKey(row)}-monthly`}
                    inputMode="decimal"
                    value={draft.monthlyFee}
                    onChange={(event) =>
                      setFeeDrafts((current) => ({
                        ...current,
                        [feeKey(row)]: {
                          ...draft,
                          monthlyFee: event.target.value,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <Label htmlFor={`${feeKey(row)}-percent`}>
                    {t("commissionPercentLabel")}
                  </Label>
                  <Input
                    id={`${feeKey(row)}-percent`}
                    inputMode="decimal"
                    value={draft.commissionPercent}
                    onChange={(event) =>
                      setFeeDrafts((current) => ({
                        ...current,
                        [feeKey(row)]: {
                          ...draft,
                          commissionPercent: event.target.value,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <Label htmlFor={`${feeKey(row)}-min`}>
                    {t("minimumFeeLabel")}
                  </Label>
                  <Input
                    id={`${feeKey(row)}-min`}
                    inputMode="decimal"
                    value={draft.minimumFee}
                    onChange={(event) =>
                      setFeeDrafts((current) => ({
                        ...current,
                        [feeKey(row)]: {
                          ...draft,
                          minimumFee: event.target.value,
                        },
                      }))
                    }
                  />
                </div>
                <div className="flex items-end">
                  <Button type="submit" disabled={pending}>
                    {t("saveFee")}
                  </Button>
                </div>
              </form>
            );
          })}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t("refundTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("refundHint")}</p>
        {refundRules.map((row) => {
          const draft = ruleDrafts[row.country] ?? {
            graceHours: String(row.graceHours),
            minDaysBeforeStay: String(row.minDaysBeforeStay),
          };
          const countryKey =
            row.country === "CA" || row.country === "US" || row.country === "MX"
              ? row.country
              : "CA";
          return (
            <form
              key={row.country}
              className="grid gap-3 rounded-lg border p-4 sm:grid-cols-4"
              onSubmit={(event) => {
                event.preventDefault();
                setError(null);
                setMessage(null);
                startTransition(async () => {
                  const result = await updateDepositRefundRuleAction({
                    country: row.country,
                    graceHours: draft.graceHours,
                    minDaysBeforeStay: draft.minDaysBeforeStay,
                  });
                  if (!result.success) {
                    showActionError(result);
                    return;
                  }
                  setMessage(t("ruleSaved"));
                  router.refresh();
                });
              }}
            >
              <p className="self-end font-medium">
                {t(`countries.${countryKey}`)}
              </p>
              <div>
                <Label htmlFor={`${row.country}-grace`}>{t("graceHoursLabel")}</Label>
                <Input
                  id={`${row.country}-grace`}
                  inputMode="numeric"
                  value={draft.graceHours}
                  onChange={(event) =>
                    setRuleDrafts((current) => ({
                      ...current,
                      [row.country]: {
                        ...draft,
                        graceHours: event.target.value,
                      },
                    }))
                  }
                />
              </div>
              <div>
                <Label htmlFor={`${row.country}-days`}>{t("minDaysLabel")}</Label>
                <Input
                  id={`${row.country}-days`}
                  inputMode="numeric"
                  value={draft.minDaysBeforeStay}
                  onChange={(event) =>
                    setRuleDrafts((current) => ({
                      ...current,
                      [row.country]: {
                        ...draft,
                        minDaysBeforeStay: event.target.value,
                      },
                    }))
                  }
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={pending}>
                  {t("saveRule")}
                </Button>
              </div>
            </form>
          );
        })}
      </section>
    </div>
  );
}
