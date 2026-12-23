"use client";

import { Save } from "lucide-react";
import { useMemo, useState, useTransition } from "react";

import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import {
  resolvePricingRulesFormState,
  type SiteFormData,
} from "@/components/site/site-form-utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { SiteType } from "@/entities/site-type";
import { SiteCreateUpdateInput } from "@/entities/site_create_update_input";
import type { DrivewayType } from "@/lib/driveway-type";
import { DRIVEWAY_TYPES } from "@/lib/driveway-type";
import {
  ELECTRICITY_AMP_MESSAGE_KEYS,
  ELECTRICITY_AMP_VALUES,
  type ElectricityAmp,
  normalizeElectricityAmps,
} from "@/lib/electricity-amps";
import RigLengthInput from "@/components/rig-length/RigLengthInput";
import { useRigLengthInput } from "@/components/rig-length/useRigLengthInput";
import {
  isLodgingSiteTypeAttrs,
  siteTypeAllowsDrivewayAttrs,
  siteTypeLabel,
  siteTypeRequiresMaxRigLengthAttrs,
} from "@/lib/site-types/attributes";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";
import {
  ActionResult,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { GUEST_PRICE_CURRENCY } from "@/lib/campground-price";
import {
  GUEST_COUNT_MAX,
  GUEST_COUNT_MIN,
  SITE_MAX_GUESTS_DEFAULT,
  parseGuestCount,
} from "@/lib/guest-count";
import {
  SITE_MAX_PETS_MAX,
  SITE_MAX_PETS_MIN,
  parseMaxPetsWriteInput,
} from "@/lib/pet-fees";
import {
  PRICING_RULES_AMOUNT_MAX,
  PRICING_RULES_MAX_CHARS,
  PRICING_RULES_MAX_DEPTH,
  PRICING_RULES_MULTIPLIER_MAX,
  PRICING_RULES_MULTIPLIER_MIN,
  PRICING_RULES_WARNING_KEYS_PREVIEW,
  type ParsePricingRulesReason,
  type PricingRulesWarning,
  formatPricingRulesWarningKeys,
  isParsePricingRulesReason,
  pricingRulesDefaultPath,
  pricingRulesErrorMessageKey,
  pricingRulesWarningMessageKey,
} from "@/lib/site-pricing-rules";

const DRIVEWAY_NONE = "__none__";

type SiteFormProps = {
  campgroundId: string;
  /** Park listing currency shown next to the price field (#51). */
  listingCurrency?: GuestPriceCurrency;
  siteTypes: SiteType[];
  initialData?: SiteFormData;
  onSubmit: (
    campgroundId: string,
    site: SiteCreateUpdateInput,
  ) => Promise<ActionResult>;
};

export default function SiteFormClient({
  campgroundId,
  listingCurrency = GUEST_PRICE_CURRENCY,
  siteTypes,
  initialData,
  onSubmit,
}: SiteFormProps) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t_sites = useTranslations("sites");

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [pricingRulesTouched, setPricingRulesTouched] = useState(false);
  const [pricingRulesSubmitAttempted, setPricingRulesSubmitAttempted] =
    useState(false);

  // initialData.max_rig_length is canonical feet (string from site-form-utils).
  // Create mode starts blank (parses to {}); edit loads pretty/compact text.
  const [form, setForm] = useState<SiteFormData>(() => ({
    name: initialData?.name ?? "",
    description: initialData?.description ?? "",
    site_type_id: initialData?.site_type_id ?? "",
    max_rig_length: initialData?.max_rig_length ?? "",
    price_per_night: initialData?.price_per_night ?? "",
    min_stay_nights: initialData?.min_stay_nights ?? "",
    max_guests: initialData?.max_guests ?? String(SITE_MAX_GUESTS_DEFAULT),
    max_pets: initialData?.max_pets ?? "",
    electricity_amps: normalizeElectricityAmps(
      initialData?.electricity_amps ?? [],
    ),
    driveway_type: initialData?.driveway_type ?? "",
    pricing_rules: initialData?.pricing_rules ?? "",
    pricing_rules_unexpected: initialData?.pricing_rules_unexpected,
  }));

  const {
    unit: rigUnit,
    setDraft: setRigDraft,
    onUnitChange: handleRigUnitChange,
    parse: parseRigDraft,
    invalidLengthParams,
  } = useRigLengthInput({
    initialUnit: "ft",
    draft: form.max_rig_length,
    onDraftChange: (value) => {
      setForm((prev) => ({ ...prev, max_rig_length: value }));
      setError(null);
    },
  });

  const locale = useLocale();
  const selectedType = useMemo(() => {
    if (!form.site_type_id) return undefined;
    return siteTypes.find((t) => String(t.id) === form.site_type_id);
  }, [form.site_type_id, siteTypes]);

  const isLodging = isLodgingSiteTypeAttrs(selectedType);
  const requiresMaxRig = siteTypeRequiresMaxRigLengthAttrs(selectedType);
  const allowsDriveway = siteTypeAllowsDrivewayAttrs(selectedType);
  const invalidMaxLengthMessage = t_sites(
    "errors.invalidMaxLength",
    invalidLengthParams,
  );

  const maxRigParsed = parseRigDraft();
  const initialPricingRulesText = initialData?.pricing_rules ?? "";
  const isEdit = Boolean(initialData?.id);
  const pricingRulesState = useMemo(
    () =>
      resolvePricingRulesFormState({
        isEdit,
        text: form.pricing_rules,
        initialText: initialPricingRulesText,
        unexpected: form.pricing_rules_unexpected,
      }),
    [
      isEdit,
      form.pricing_rules,
      form.pricing_rules_unexpected,
      initialPricingRulesText,
    ],
  );
  const {
    blocking: pricingRulesBlocking,
    storedOutOfBounds: pricingRulesStoredOutOfBounds,
    payload: pricingRulesForPayload,
    parsed: pricingRulesParsed,
    unknownKeys: pricingRulesUnknownKeys,
    warnings: pricingRulesWarnings,
  } = pricingRulesState;

  const pricingRulesErrorText = (
    reason: ParsePricingRulesReason,
    path?: string,
  ): string => {
    const key = pricingRulesErrorMessageKey(reason);
    const displayPath = path ?? pricingRulesDefaultPath(reason);
    if (key === "pricingRulesTooLong") {
      return t_sites(`errors.${key}`, { max: PRICING_RULES_MAX_CHARS });
    }
    if (key === "pricingRulesTooDeep") {
      return t_sites(`errors.${key}`, { max: PRICING_RULES_MAX_DEPTH });
    }
    if (
      key === "pricingRulesInvalidWeekend" ||
      key === "pricingRulesInvalidSeason" ||
      key === "pricingRulesInvalidPerPerson"
    ) {
      return t_sites(`errors.${key}`, { path: displayPath });
    }
    if (key === "pricingRulesAmountOutOfBounds") {
      return t_sites(`errors.${key}`, {
        path: displayPath,
        max: PRICING_RULES_AMOUNT_MAX,
      });
    }
    if (key === "pricingRulesMultiplierOutOfBounds") {
      return t_sites(`errors.${key}`, {
        path: displayPath,
        min: PRICING_RULES_MULTIPLIER_MIN,
        max: PRICING_RULES_MULTIPLIER_MAX,
      });
    }
    return t_sites(`errors.${key}`);
  };

  const pricingRulesUnknownPreview = formatPricingRulesWarningKeys(
    pricingRulesUnknownKeys,
  );

  const translatePricingRulesWarning = (
    warning: PricingRulesWarning,
  ): string => {
    const key = pricingRulesWarningMessageKey(warning.code);
    return t_sites(`form.${key}`, {
      path: warning.path,
      other: warning.other ?? "",
    });
  };

  const pricingRulesWarningTexts = pricingRulesWarnings.map(
    translatePricingRulesWarning,
  );
  const pricingRulesWarningsPreview = formatPricingRulesWarningKeys(
    pricingRulesWarningTexts,
    PRICING_RULES_WARNING_KEYS_PREVIEW,
  );

  const showPricingRulesInlineError =
    (pricingRulesTouched || pricingRulesSubmitAttempted) &&
    pricingRulesBlocking;

  const maxGuestsParsedForm = parseGuestCount(form.max_guests);

  const isFormValid = Boolean(
    form.name.trim() &&
    form.site_type_id &&
    form.price_per_night &&
    !isNaN(parseFloat(form.price_per_night)) &&
    !isNaN(parseFloat(form.min_stay_nights || "0")) &&
    maxGuestsParsedForm != null &&
    (!requiresMaxRig || maxRigParsed.ok) &&
    !pricingRulesBlocking,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPricingRulesSubmitAttempted(true);

    const maxRigParsedSubmit = parseRigDraft();
    const pricePerNightNum = parseFloat(form.price_per_night);
    const minStayNightsNum = parseFloat(form.min_stay_nights);
    const maxGuestsParsed = parseGuestCount(form.max_guests);
    const siteTypeIdNum = parseInt(form.site_type_id, 10);

    if (!form.name.trim()) return setError(t_sites("errors.nameRequired"));
    if (!form.site_type_id) return setError(t_sites("errors.typeRequired"));
    if (!form.price_per_night) return setError(t_sites("errors.priceRequired"));
    if (isLodging) {
      // Lodging: force null max_rig_length (issue #27).
    } else if (requiresMaxRig) {
      if (!maxRigParsedSubmit.ok && maxRigParsedSubmit.reason === "empty") {
        return setError(t_sites("errors.maxRigLengthRequired"));
      }
      if (!maxRigParsedSubmit.ok) {
        return setError(invalidMaxLengthMessage);
      }
    } else if (form.max_rig_length.trim() !== "" && !maxRigParsedSubmit.ok) {
      return setError(invalidMaxLengthMessage);
    }
    if (isNaN(pricePerNightNum) || pricePerNightNum < 0) {
      return setError(t_sites("errors.invalidPricePerNight"));
    }
    if (!isNaN(minStayNightsNum) && minStayNightsNum < 0) {
      return setError(t_sites("errors.invalidMinStayNights"));
    }
    if (maxGuestsParsed == null) {
      return setError(
        t_sites("errors.invalidMaxGuests", {
          min: GUEST_COUNT_MIN,
          max: GUEST_COUNT_MAX,
        }),
      );
    }
    const maxPetsParsed = parseMaxPetsWriteInput(form.max_pets);
    if (!maxPetsParsed.ok) {
      return setError(
        t_sites("errors.invalidMaxPets", {
          min: SITE_MAX_PETS_MIN,
          max: SITE_MAX_PETS_MAX,
        }),
      );
    }
    if (isNaN(siteTypeIdNum)) {
      return setError(t_sites("errors.typeRequired"));
    }

    // blocking ⇒ !parsed.ok (resolvePricingRulesFormState invariant)
    if (!pricingRulesParsed.ok && pricingRulesBlocking) {
      return setError(
        pricingRulesErrorText(
          pricingRulesParsed.reason,
          pricingRulesParsed.path,
        ),
      );
    }

    const driveway: DrivewayType | null = isLodging
      ? null
      : form.driveway_type === ""
        ? null
        : form.driveway_type;

    const payload: SiteCreateUpdateInput = {
      id: initialData?.id,
      name: form.name,
      description: form.description,
      site_type_id: siteTypeIdNum,
      max_rig_length: isLodging
        ? undefined
        : maxRigParsedSubmit.ok
          ? maxRigParsedSubmit.feet
          : undefined,
      price_per_night: pricePerNightNum,
      min_stay_nights: isNaN(minStayNightsNum) ? undefined : minStayNightsNum,
      max_guests: maxGuestsParsed,
      max_pets: maxPetsParsed.maxPets,
      electricity_amps: normalizeElectricityAmps(form.electricity_amps),
      driveway_type: driveway,
      pricing_rules: pricingRulesForPayload,
    };

    startTransition(async () => {
      const result = await onSubmit(campgroundId, payload);

      if (!result.success) {
        const serverReason = result.details?.reason;
        const serverPath =
          typeof result.details?.path === "string"
            ? result.details.path
            : undefined;
        const pricingFieldMessage = isParsePricingRulesReason(serverReason)
          ? pricingRulesErrorText(serverReason, serverPath)
          : t_sites("errors.pricingRulesInvalidJson");

        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              t_errors,
              tc("error"),
              result.details,
              {
                fieldMessages: {
                  electricity_amps: t_sites("errors.invalidElectricityAmps"),
                  driveway_type: t_sites("errors.invalidDrivewayType"),
                  max_rig_length: t_sites("errors.maxRigLengthRequired"),
                  max_pets: t_sites("errors.invalidMaxPets", {
                    min: SITE_MAX_PETS_MIN,
                    max: SITE_MAX_PETS_MAX,
                  }),
                  pricing_rules: pricingFieldMessage,
                },
                fieldTooLongMessages: {
                  pricing_rules: t_sites("errors.pricingRulesTooLong", {
                    max: PRICING_RULES_MAX_CHARS,
                  }),
                },
              },
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
      }
    });
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setError(null);
  };

  const handleSiteTypeChange = (value: string) => {
    const next = siteTypes.find((t) => String(t.id) === value);
    setForm((prev) => ({
      ...prev,
      site_type_id: value,
      // Clear rig length when lodging; clear driveway when disallowed.
      max_rig_length: next?.is_lodging ? "" : prev.max_rig_length,
      driveway_type: next && !next.allows_driveway ? "" : prev.driveway_type,
    }));
    setError(null);
  };

  const handleAmpToggle = (amp: ElectricityAmp, checked: boolean) => {
    setForm((prev) => {
      const set = new Set(prev.electricity_amps);
      if (checked) set.add(amp);
      else set.delete(amp);
      return {
        ...prev,
        electricity_amps: normalizeElectricityAmps([...set]),
      };
    });
    setError(null);
  };

  const sortedSiteTypes = [...siteTypes].sort((a, b) =>
    a.code.localeCompare(b.code),
  );
  const selectedAmps = new Set(form.electricity_amps);

  return (
    <div className="space-y-10">
      <ErrorAlert errorMsg={error} />

      <form id="site-form" onSubmit={handleSubmit} className="space-y-10">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
          {/* Left column */}
          <div className="space-y-6">
            <div>
              <Label htmlFor="name">
                {t_sites("form.nameLabel")}{" "}
                <span className="text-destructive">*</span>
              </Label>
              <Input
                id="name"
                name="name"
                value={form.name}
                onChange={handleChange}
                required
                className="mt-1.5"
                placeholder={t_sites("form.namePlaceholder")}
              />
            </div>

            <div>
              <Label htmlFor="description">
                {t_sites("form.descriptionLabel")}
              </Label>
              <Textarea
                id="description"
                name="description"
                value={form.description}
                onChange={handleChange}
                rows={5}
                className="mt-1.5 resize-y"
                placeholder={t_sites("form.descriptionPlaceholder")}
              />
            </div>

            {!isLodging ? (
              <div>
                <Label htmlFor="max_rig_length">
                  {t_sites("form.maxRigLengthLabel")}
                  {requiresMaxRig ? (
                    <span className="text-destructive"> *</span>
                  ) : null}
                </Label>
                <RigLengthInput
                  id="max_rig_length"
                  name="max_rig_length"
                  className="mt-1.5"
                  value={form.max_rig_length}
                  onChange={setRigDraft}
                  unit={rigUnit}
                  onUnitChange={handleRigUnitChange}
                  groupLabel={t_sites("form.rigLengthUnitGroupLabel")}
                  placeholderFt={t_sites("form.maxRigLengthPlaceholderFt")}
                  placeholderM={t_sites("form.maxRigLengthPlaceholderM")}
                  required={requiresMaxRig}
                  hint={
                    <>
                      {requiresMaxRig
                        ? t_sites("form.maxRigLengthRequiredHint")
                        : null}
                      {requiresMaxRig ? " " : null}
                      {t_sites("form.maxRigLengthStoredHint")}
                    </>
                  }
                />
              </div>
            ) : null}
          </div>

          {/* Right column */}
          <div className="space-y-6">
            <div>
              <Label htmlFor="site_type_id">
                {t_sites("form.siteTypeLabel")}{" "}
                <span className="text-destructive">*</span>
              </Label>
              <Select
                value={form.site_type_id}
                onValueChange={handleSiteTypeChange}
                required
              >
                <SelectTrigger className="mt-1.5">
                  <SelectValue
                    placeholder={t_sites("form.siteTypePlaceholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {sortedSiteTypes.map((siteType) => (
                    <SelectItem key={siteType.id} value={String(siteType.id)}>
                      {`${siteTypeLabel(siteType, locale)} (${siteType.code})`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="price_per_night">
                {t_sites("form.pricePerNightLabel")} ({listingCurrency}){" "}
                <span className="text-destructive">*</span>
              </Label>
              <Input
                id="price_per_night"
                name="price_per_night"
                type="number"
                step="0.01"
                value={form.price_per_night}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={t_sites("form.pricePerNightPlaceholder")}
                aria-describedby="price-currency-hint"
              />
              <p
                id="price-currency-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {t_sites("form.priceCurrencyHint", {
                  currency: listingCurrency,
                })}
              </p>
            </div>

            <div>
              <Label htmlFor="min_stay_nights">
                {t_sites("form.minStayNightLabel")}
              </Label>
              <Input
                id="min_stay_nights"
                name="min_stay_nights"
                type="number"
                min="0"
                value={form.min_stay_nights}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={t_sites("form.minStayNightPlaceholder")}
              />
            </div>

            <div>
              <Label htmlFor="max_guests">
                {t_sites("form.maxGuestsLabel")}
              </Label>
              <Input
                id="max_guests"
                name="max_guests"
                type="number"
                min={GUEST_COUNT_MIN}
                max={GUEST_COUNT_MAX}
                step="1"
                value={form.max_guests}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={t_sites("form.maxGuestsPlaceholder")}
                aria-describedby="max-guests-hint"
                required
              />
              <p
                id="max-guests-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {t_sites("form.maxGuestsHint", {
                  min: GUEST_COUNT_MIN,
                  max: GUEST_COUNT_MAX,
                })}
              </p>
            </div>

            <div>
              <Label htmlFor="max_pets">
                {t_sites("form.maxPetsLabel")}
              </Label>
              <Input
                id="max_pets"
                name="max_pets"
                type="text"
                inputMode="numeric"
                value={form.max_pets}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={t_sites("form.maxPetsPlaceholder")}
                aria-describedby="max-pets-hint"
              />
              <p
                id="max-pets-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {t_sites("form.maxPetsHint", {
                  min: SITE_MAX_PETS_MIN,
                  max: SITE_MAX_PETS_MAX,
                })}
              </p>
            </div>

            <div>
              <Label htmlFor="pricing_rules">
                {t_sites("form.pricingRulesLabel")}
              </Label>
              {form.pricing_rules_unexpected ? (
                <p className="mt-1 text-xs text-warning">
                  {t_sites("form.pricingRulesUnexpected")}
                </p>
              ) : null}
              {pricingRulesStoredOutOfBounds && !pricingRulesParsed.ok ? (
                <p
                  id="pricing-rules-stored-warning"
                  className="mt-1 text-xs text-warning"
                >
                  {t_sites("form.pricingRulesStoredInvalid", {
                    detail: pricingRulesErrorText(
                      pricingRulesParsed.reason,
                      pricingRulesParsed.path,
                    ),
                  })}
                </p>
              ) : null}
              <Textarea
                id="pricing_rules"
                name="pricing_rules"
                value={form.pricing_rules}
                onChange={handleChange}
                onBlur={() => setPricingRulesTouched(true)}
                rows={8}
                spellCheck={false}
                className="mt-1.5 font-mono text-sm resize-y"
                placeholder={t_sites("form.pricingRulesPlaceholder")}
                aria-describedby={[
                  "pricing-rules-hint",
                  pricingRulesStoredOutOfBounds
                    ? "pricing-rules-stored-warning"
                    : null,
                  pricingRulesUnknownKeys.length > 0
                    ? "pricing-rules-unknown-keys"
                    : null,
                  pricingRulesWarnings.length > 0
                    ? "pricing-rules-shadow-warnings"
                    : null,
                  showPricingRulesInlineError ? "pricing-rules-error" : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-invalid={showPricingRulesInlineError}
              />
              <p
                id="pricing-rules-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {t_sites("form.pricingRulesHint", {
                  max: PRICING_RULES_MAX_CHARS,
                  multiplierMin: PRICING_RULES_MULTIPLIER_MIN,
                  multiplierMax: PRICING_RULES_MULTIPLIER_MAX,
                })}
              </p>
              {pricingRulesUnknownKeys.length > 0 ? (
                <p
                  id="pricing-rules-unknown-keys"
                  className="mt-1 text-xs text-warning"
                >
                  {pricingRulesUnknownPreview.more > 0
                    ? t_sites("form.pricingRulesUnknownKeysMore", {
                        keys: pricingRulesUnknownPreview.keys,
                        more: pricingRulesUnknownPreview.more,
                      })
                    : t_sites("form.pricingRulesUnknownKeys", {
                        keys: pricingRulesUnknownPreview.keys,
                      })}
                </p>
              ) : null}
              {pricingRulesWarnings.length > 0 ? (
                <p
                  id="pricing-rules-shadow-warnings"
                  className="mt-1 text-xs text-warning"
                >
                  {pricingRulesWarningsPreview.more > 0
                    ? t_sites("form.pricingRulesShadowWarningsMore", {
                        keys: pricingRulesWarningsPreview.keys,
                        more: pricingRulesWarningsPreview.more,
                      })
                    : t_sites("form.pricingRulesShadowWarnings", {
                        keys: pricingRulesWarningsPreview.keys,
                      })}
                </p>
              ) : null}
              {showPricingRulesInlineError && !pricingRulesParsed.ok ? (
                <p
                  id="pricing-rules-error"
                  className="mt-1 text-xs text-destructive"
                >
                  {pricingRulesErrorText(
                    pricingRulesParsed.reason,
                    pricingRulesParsed.path,
                  )}
                </p>
              ) : null}
            </div>

            {allowsDriveway ? (
              <div>
                <Label htmlFor="driveway_type">
                  {t_sites("form.drivewayLabel")}
                </Label>
                <Select
                  value={form.driveway_type || DRIVEWAY_NONE}
                  onValueChange={(value) => {
                    setForm((prev) => ({
                      ...prev,
                      driveway_type:
                        value === DRIVEWAY_NONE
                          ? ""
                          : (value as DrivewayType),
                    }));
                    setError(null);
                  }}
                >
                  <SelectTrigger id="driveway_type" className="mt-1.5">
                    <SelectValue
                      placeholder={t_sites("form.drivewayPlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DRIVEWAY_NONE}>
                      {t_sites("form.drivewayPlaceholder")}
                    </SelectItem>
                    {DRIVEWAY_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {type === "PULL_THROUGH"
                          ? t_sites("form.drivewayPullThrough")
                          : t_sites("form.drivewayBackIn")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  {t_sites("form.drivewayHint")}
                </p>
              </div>
            ) : null}

            <fieldset className="space-y-2 border-0 p-0 m-0">
              <legend className="text-sm font-medium leading-none">
                {t_sites("form.electricityAmpsLabel")}
              </legend>
              <p className="text-xs text-muted-foreground">
                {t_sites("form.electricityAmpsHint")}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
                {ELECTRICITY_AMP_VALUES.map((amp) => {
                  const id = `electricity-amp-${amp}`;
                  return (
                    <div key={amp} className="flex items-center gap-2">
                      <Checkbox
                        id={id}
                        checked={selectedAmps.has(amp)}
                        onCheckedChange={(checked) =>
                          handleAmpToggle(amp, checked === true)
                        }
                      />
                      <Label
                        htmlFor={id}
                        className="font-normal cursor-pointer"
                      >
                        {t_sites(
                          `electricityAmps.${ELECTRICITY_AMP_MESSAGE_KEYS[amp]}`,
                        )}
                      </Label>
                    </div>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex justify-end pt-4">
              <Button
                type="submit"
                form="site-form"
                disabled={isPending || !isFormValid}
                size="lg"
                className={cn(
                  "min-w-40",
                  (isPending || !isFormValid) &&
                    "opacity-70 cursor-not-allowed",
                )}
              >
                {isPending ? (
                  tc("processing")
                ) : (
                  <>
                    <Save className="mr-2 h-4 w-4" />
                    {tc("save")}
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
