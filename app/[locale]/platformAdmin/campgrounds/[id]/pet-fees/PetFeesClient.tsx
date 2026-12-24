"use client";

import { setCampgroundPetFeesAction } from "@/app/actions/pet-fees";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import {
  PET_FEE_AMOUNT_MAX,
  PET_FEE_MODES,
  isPetFeeMode,
  parsePetFeeAmountInput,
  parsePetFeeModeInput,
  type PetFeeMode,
} from "@/lib/pet-fees";
import { useRouter } from "@/i18n/navigation";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  currency: GuestPriceCurrency;
  petFeeAmount: number;
  petFeeMode: PetFeeMode;
};

export default function PetFeesClient({
  campgroundId,
  currency,
  petFeeAmount,
  petFeeMode,
}: Props) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("campgrounds.petFees");
  const tForm = useTranslations("campgrounds");
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [amount, setAmount] = useState(String(petFeeAmount));
  const [mode, setMode] = useState<PetFeeMode>(petFeeMode);

  const save = () => {
    if (isPending) return;
    setError(null);
    setSaved(false);
    const parsedAmount = parsePetFeeAmountInput(amount);
    if (parsedAmount == null) {
      setError(
        tForm("errors.petFeeAmountInvalid", { max: PET_FEE_AMOUNT_MAX }),
      );
      return;
    }
    const parsedMode = parsePetFeeModeInput(mode);
    if (parsedMode == null) {
      setError(tForm("errors.petFeeModeInvalid"));
      return;
    }

    startTransition(async () => {
      try {
        const result = await setCampgroundPetFeesAction({
          campgroundId,
          petFeeAmount: parsedAmount,
          petFeeMode: parsedMode,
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
        setAmount(String(parsedAmount));
        setMode(parsedMode);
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
        <CardContent>
          <form
            className="space-y-6"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
          <p className="text-sm text-muted-foreground">{t("hint")}</p>
          <p className="text-sm text-muted-foreground">
            {t("currencyHint", { currency })}
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="pet_fee_amount">
                {tForm("form.petFeeAmountLabel")} ({currency})
              </Label>
              <Input
                id="pet_fee_amount"
                name="pet_fee_amount"
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  setSaved(false);
                  setAmount(e.target.value);
                }}
                placeholder={tForm("form.petFeeAmountPlaceholder")}
                disabled={isPending}
                aria-describedby="pet-fee-amount-hint"
                {...PASSWORD_MANAGER_IGNORE_PROPS}
              />
              <p
                id="pet-fee-amount-hint"
                className="text-xs text-muted-foreground"
              >
                {tForm("form.petFeeAmountHint", { currency })}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pet_fee_mode">
                {tForm("form.petFeeModeLabel")}
              </Label>
              <Select
                value={mode}
                disabled={isPending}
                onValueChange={(value) => {
                  if (!isPetFeeMode(value)) return;
                  setSaved(false);
                  setMode(value);
                }}
              >
                <SelectTrigger
                  id="pet_fee_mode"
                  aria-describedby="pet-fee-mode-hint"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PET_FEE_MODES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item === "per_stay"
                        ? tForm("form.petFeeModePerStay")
                        : tForm("form.petFeeModePerNight")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p
                id="pet-fee-mode-hint"
                className="text-xs text-muted-foreground"
              >
                {tForm("form.petFeeModeHint")}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {tc("processing")}
                </>
              ) : (
                tc("save")
              )}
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
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
