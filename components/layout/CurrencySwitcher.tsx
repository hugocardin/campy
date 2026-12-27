"use client";

import { setDisplayCurrencyAction } from "@/app/actions/display-currency";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import { GUEST_PRICE_CURRENCIES } from "@/lib/campground-price";
import { Coins } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

export default function CurrencySwitcher() {
  const t = useTranslations("common");
  const { currency } = useDisplayCurrency();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 rounded-full px-1.5 text-xs font-medium sm:gap-1.5 sm:px-2.5 [&_svg]:size-3.5"
          aria-label={t("header.currencyToggle")}
          disabled={pending}
        >
          <Coins className="h-3.5 w-3.5" aria-hidden />
          <span>{currency}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {GUEST_PRICE_CURRENCIES.map((code) => (
          <DropdownMenuItem
            key={code}
            disabled={code === currency || pending}
            className={code === currency ? "font-medium" : "cursor-pointer"}
            onSelect={() => {
              if (code === currency) return;
              startTransition(async () => {
                const result = await setDisplayCurrencyAction(code);
                if (!result.ok) {
                  toast.error(t("header.currencyUpdateFailed"));
                  return;
                }
                router.refresh();
              });
            }}
          >
            {t(`header.currency${code}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
