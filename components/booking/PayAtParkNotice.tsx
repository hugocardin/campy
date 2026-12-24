"use client";

import {
  bookingPaymentAmounts,
  resolveBookingPaymentMode,
  type CampgroundBookingTerms,
} from "@/lib/owner-plans";
import { useTranslations } from "next-intl";

type Props = {
  terms: CampgroundBookingTerms | null;
  stayTotal: number | null;
  requestedMode: "online" | "pay_at_park" | null;
  formatMoney: (amount: number) => string;
  depositAmount?: number | null;
  amountDueAtPark?: number | null;
  paymentMode?: "online" | "pay_at_park" | null;
};

export function PayAtParkNotice({
  terms,
  stayTotal,
  requestedMode,
  formatMoney,
  depositAmount,
  amountDueAtPark,
  paymentMode,
}: Props) {
  const t = useTranslations("campgrounds.BookSitePage");
  if (!terms) return null;

  const resolved =
    paymentMode ??
    resolveBookingPaymentMode(terms.paymentMode, requestedMode);
  if (resolved !== "pay_at_park") return null;

  const amounts =
    depositAmount != null && amountDueAtPark != null
      ? {
          depositAmount,
          amountDueAtPark,
        }
      : stayTotal != null
        ? bookingPaymentAmounts({
            stayTotal,
            commissionPercent: terms.commissionPercent,
            minimumFee: terms.minimumFee,
            paymentMode: "pay_at_park",
          })
        : null;
  if (!amounts) return null;

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/40 p-3 text-sm">
      {amounts.depositAmount > 0 ? (
        <>
          <p className="font-medium">
            {t("payAtParkSplit", {
              now: formatMoney(amounts.depositAmount),
              park: formatMoney(amounts.amountDueAtPark),
            })}
          </p>
          <p className="text-muted-foreground">
            {terms.graceHours === 0
              ? t("depositRefundRuleNoGrace")
              : t("depositRefundRule", {
                  hours: terms.graceHours,
                  days: terms.minDaysBeforeStay,
                })}
          </p>
        </>
      ) : (
        <p className="font-medium">{t("payAtParkNoDeposit")}</p>
      )}
    </div>
  );
}
