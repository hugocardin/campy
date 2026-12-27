"use client";

import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import { resolveCampgroundPriceCurrency } from "@/lib/campground-price";
import { useTranslations } from "next-intl";

export function PaymentCurrencyNote({
  listingCurrency,
}: {
  listingCurrency: string | null | undefined;
}) {
  const t = useTranslations("common");
  const { currency } = useDisplayCurrency();
  const listing = resolveCampgroundPriceCurrency(listingCurrency);
  if (listing === currency) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {t("currency.paymentInLocalCurrency", { currency: listing })}
    </p>
  );
}
