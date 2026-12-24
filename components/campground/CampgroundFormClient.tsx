"use client";

import { Save } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import {
  applyListingCountryChange,
  CampgroundFormData,
  DEFAULT_CAMPGROUND_FORM_TIME_ZONE,
} from "@/components/campground/campground-form-utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { CampgroundCreateUpdateInput } from "@/entities/campground_create_update_input";
import { CommissionType } from "@/entities/commission-type";
import { UserProfileNoRole } from "@/entities/user-profile";
import {
  normalizeCommissionInput,
  parseCommissionTypeName,
} from "@/lib/campground-commission";
import {
  CAMPGROUND_CURRENCY_LOCKED_FIELD,
  type CampgroundCurrencyLockState,
} from "@/lib/campground-currency-lock";
import {
  GUEST_PRICE_CURRENCIES,
  GUEST_PRICE_CURRENCY,
  parseGuestPriceCurrency,
} from "@/lib/campground-price";
import {
  DEFAULT_COUNTRY_CODE,
  countryDefaultCurrency,
  countryNameLocaleFromUi,
  getCountryConfig,
  isValidPostalCode,
  listCountryOptions,
  listCountrySubdivisions,
  parseCountryCode,
  postalLabel,
  regionDisplayName,
  regionLabel,
  resolveRegionCode,
} from "@/lib/countries";
import {
  isValidIanaTimeZone,
  parkTimeZoneOptions,
} from "@/lib/park-timezone";
import {
  isOwnerPlanCode,
  isParkPaymentMode,
  OWNER_PLAN_CODES,
  PARK_PAYMENT_MODES,
} from "@/lib/owner-plans";
import {
  ActionResult,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { toSafeHttpUrl } from "@/lib/safe-http-url";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";

const COMMISSION_TYPE_NONE = "__none__";

type CampgroundFormProps = {
  owners: UserProfileNoRole[];
  commissionTypes: CommissionType[];
  initialData?: CampgroundFormData;
  onSubmit: (data: CampgroundCreateUpdateInput) => Promise<ActionResult>;
  /** When set on edit, listing currency control is disabled (#24/#51). */
  currencyLockReason?: CampgroundCurrencyLockState | null;
  /**
   * Platform fields (owner picker + commission). Callers must pass explicitly
   * (create → true; park-ops edit → false) (E1 / #140).
   */
  allowPlatformFields: boolean;
};

function currencyLockErrorMessage(
  reason: CampgroundCurrencyLockState,
  t: (key: string) => string,
): string {
  if (reason === "bookings") return t("errors.currencyLockedBookings");
  if (reason === "unknown") return t("errors.currencyLockedUnknown");
  return t("errors.currencyLockedSites");
}

function currencyLockHintMessage(
  reason: CampgroundCurrencyLockState,
  t: (key: string) => string,
): string {
  if (reason === "bookings") return t("form.currencyLockedHintBookings");
  if (reason === "unknown") return t("form.currencyLockedHintUnknown");
  return t("form.currencyLockedHintSites");
}

function commissionTypeLabel(
  name: string,
  t: (key: string) => string,
): string {
  const parsed = parseCommissionTypeName(name);
  if (parsed === "percent") return t("commissionTypes.percent");
  if (parsed === "fixed") return t("commissionTypes.fixed");
  return name;
}

export default function CampgroundFormClient({
  owners,
  commissionTypes,
  initialData,
  onSubmit,
  currencyLockReason = null,
  allowPlatformFields,
}: CampgroundFormProps) {
  const locale = useLocale();
  const nameLocale = countryNameLocaleFromUi(locale);
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t_campgrounds = useTranslations("campgrounds");

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!error) return;
    errorRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [error]);

  const [form, setForm] = useState<CampgroundFormData>(() => ({
    name: initialData?.name ?? "",
    owner_id: initialData?.owner_id ?? "",
    description: initialData?.description ?? "",
    address: initialData?.address ?? "",
    city: initialData?.city ?? "",
    province: initialData?.province ?? "",
    country:
      parseCountryCode(initialData?.country) ??
      (initialData ? "" : DEFAULT_COUNTRY_CODE),
    postal: initialData?.postal ?? "",
    currency:
      initialData?.currency ??
      countryDefaultCurrency(initialData?.country) ??
      GUEST_PRICE_CURRENCY,
    timezone: initialData?.timezone ?? DEFAULT_CAMPGROUND_FORM_TIME_ZONE,
    website: initialData?.website ?? "",
    phone: initialData?.phone ?? "",
    location: {
      lat: initialData?.location?.lat ?? "",
      lng: initialData?.location?.lng ?? "",
    },
    commission_type_id: initialData?.commission_type_id ?? "",
    commission_value: initialData?.commission_value ?? "",
    plan_code: initialData?.plan_code ?? "starter",
    payment_mode: initialData?.payment_mode ?? "online",
    same_day_turnover: initialData?.same_day_turnover !== false,
  }));

  const isFormValid = Boolean(
    form.name.trim() &&
    (allowPlatformFields ? form.owner_id : true) &&
    form.location.lat.trim() &&
    form.location.lng.trim() &&
    !isNaN(parseFloat(form.location.lat)) &&
    !isNaN(parseFloat(form.location.lng)),
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const latNum = parseFloat(form.location.lat);
    const lngNum = parseFloat(form.location.lng);

    if (!form.name.trim())
      return setError(t_campgrounds("errors.nameRequired"));
    if (allowPlatformFields && !form.owner_id) {
      return setError(t_campgrounds("errors.ownerRequired"));
    }
    if (isNaN(latNum) || latNum < -90 || latNum > 90)
      return setError(t_campgrounds("errors.latitudeInvalid"));
    if (isNaN(lngNum) || lngNum < -180 || lngNum > 180)
      return setError(t_campgrounds("errors.longitudeInvalid"));
    if (form.website.trim() && !toSafeHttpUrl(form.website))
      return setError(t_campgrounds("errors.websiteInvalid"));
    if (!parseGuestPriceCurrency(form.currency))
      return setError(t_campgrounds("errors.currencyInvalid"));
    const countryCode = parseCountryCode(form.country);
    if (!countryCode) {
      return setError(t_campgrounds("errors.countryInvalid"));
    }
    if (form.province.trim() && !resolveRegionCode(countryCode, form.province)) {
      return setError(t_campgrounds("errors.regionInvalid"));
    }
    if (form.postal.trim() && !isValidPostalCode(countryCode, form.postal)) {
      return setError(
        t_campgrounds("errors.postalInvalid", {
          example: getCountryConfig(countryCode)?.postal.example ?? "",
        }),
      );
    }
    if (!isValidIanaTimeZone(form.timezone)) {
      return setError(t_campgrounds("errors.timezoneInvalid"));
    }

    let commissionTypeId: number | null = null;
    let commissionValue: number | null = null;
    if (allowPlatformFields) {
      const parsedTypeId =
        form.commission_type_id.trim() === ""
          ? null
          : Number.parseInt(form.commission_type_id, 10);
      if (
        parsedTypeId != null &&
        (!Number.isInteger(parsedTypeId) ||
          !knownCommissionTypes.some((t) => t.id === parsedTypeId))
      ) {
        return setError(t_campgrounds("errors.commissionTypeInvalid"));
      }

      const selectedTypeRow =
        parsedTypeId == null
          ? null
          : knownCommissionTypes.find((t) => t.id === parsedTypeId);
      const selectedKnownType = parseCommissionTypeName(selectedTypeRow?.name);
      const selectedTypeName = selectedKnownType ?? null;
      if (parsedTypeId != null && selectedTypeName == null) {
        return setError(t_campgrounds("errors.commissionTypeInvalid"));
      }

      const commissionNormalized = normalizeCommissionInput({
        commission_type_id: parsedTypeId,
        commission_value: form.commission_value,
        typeName: selectedTypeName,
      });
      if (!commissionNormalized.ok) {
        if (commissionNormalized.field === "commission_type_id") {
          return setError(t_campgrounds("errors.commissionTypeInvalid"));
        }
        if (commissionNormalized.reason === "value_out_of_range") {
          return setError(
            selectedKnownType === "percent"
              ? t_campgrounds("errors.commissionValuePercentRange")
              : t_campgrounds("errors.commissionValueFixedRange"),
          );
        }
        return setError(t_campgrounds("errors.commissionValueInvalid"));
      }
      commissionTypeId = commissionNormalized.data.commission_type_id;
      commissionValue = commissionNormalized.data.commission_value;
    }

    // Locked parks cannot change currency (DB trigger also rejects).
    if (
      currencyLockReason &&
      initialData?.currency &&
      form.currency !== initialData.currency
    ) {
      return setError(
        currencyLockErrorMessage(currencyLockReason, t_campgrounds),
      );
    }

    // Changing currency reinterprets existing site base prices (no FX) — #51.
    // Only offered when unlocked (no sites / amount-bookings yet).
    if (
      !currencyLockReason &&
      initialData?.id &&
      initialData.currency &&
      form.currency !== initialData.currency
    ) {
      const confirmed = window.confirm(
        t_campgrounds("form.currencyChangeConfirm", {
          from: initialData.currency,
          to: form.currency,
        }),
      );
      if (!confirmed) return;
    }

    const payload: CampgroundCreateUpdateInput = {
      id: initialData?.id,
      name: form.name,
      // Server ignores owner/commission for park-ops; keep initial for type shape.
      owner_id: allowPlatformFields
        ? form.owner_id
        : (initialData?.owner_id ?? form.owner_id),
      description: form.description,
      address: form.address,
      city: form.city,
      province: form.province,
      country: form.country,
      postal: form.postal,
      currency: form.currency,
      timezone: form.timezone,
      website: form.website,
      phone: form.phone,
      location: {
        lat: latNum,
        lng: lngNum,
      },
      commission_type_id: commissionTypeId,
      commission_value: commissionValue,
      plan_code: allowPlatformFields
        ? isOwnerPlanCode(form.plan_code)
          ? form.plan_code
          : "starter"
        : undefined,
      payment_mode: allowPlatformFields
        ? isParkPaymentMode(form.payment_mode)
          ? form.payment_mode
          : "online"
        : undefined,
      same_day_turnover: form.same_day_turnover,
    };

    startTransition(async () => {
      const result = await onSubmit(payload);

      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              t_errors,
              tc("error"),
              result.details,
              {
                fieldMessages: {
                  "campground.website": t_campgrounds("errors.websiteInvalid"),
                  "campground.currency": t_campgrounds("errors.currencyInvalid"),
                  "campground.country": t_campgrounds("errors.countryInvalid"),
                  "campground.province": t_campgrounds("errors.regionInvalid"),
                  "campground.postal": t_campgrounds("errors.postalInvalid", {
                    example:
                      getCountryConfig(form.country)?.postal.example ?? "",
                  }),
                  "campground.commission_type_id": t_campgrounds(
                    "errors.commissionTypeInvalid",
                  ),
                  "campground.commission_value":
                    result.details?.reason === "value_out_of_range"
                      ? parseCommissionTypeName(
                          knownCommissionTypes.find(
                            (t) =>
                              String(t.id) === form.commission_type_id,
                          )?.name,
                        ) === "percent"
                        ? t_campgrounds("errors.commissionValuePercentRange")
                        : t_campgrounds("errors.commissionValueFixedRange")
                      : t_campgrounds("errors.commissionValueInvalid"),
                  "campground.timezone":
                    result.details?.reason === "timezone_unavailable"
                      ? t_campgrounds("errors.timezoneUnavailable")
                      : t_campgrounds("errors.timezoneInvalid"),
                  [CAMPGROUND_CURRENCY_LOCKED_FIELD]:
                    result.details?.reason === "currency_locked_bookings"
                      ? t_campgrounds("errors.currencyLockedBookings")
                      : result.details?.reason === "currency_locked_sites"
                        ? t_campgrounds("errors.currencyLockedSites")
                        : t_campgrounds("errors.currencyLockedUnknown"),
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

  const handleOwnerChange = (value: string) => {
    setForm((prev) => ({ ...prev, owner_id: value }));
    setError(null);
  };

  const handleCountryChange = (value: string) => {
    setForm((prev) =>
      applyListingCountryChange(prev, value, {
        currencyLocked: Boolean(currencyLockReason),
      }),
    );
    setError(null);
  };

  const handleRegionChange = (value: string) => {
    setForm((prev) => ({ ...prev, province: value }));
    setError(null);
  };

  const selectedCountry = parseCountryCode(form.country);
  const listingCountry = selectedCountry ?? DEFAULT_COUNTRY_CODE;
  const listingConfig = getCountryConfig(listingCountry);
  const countryOptions = listCountryOptions(nameLocale);
  const regionOptions = listCountrySubdivisions(listingCountry);
  const regionFieldLabel =
    regionLabel(listingCountry, nameLocale) ??
    t_campgrounds("form.provinceLabel");
  const postalFieldLabel =
    postalLabel(listingCountry, nameLocale) ??
    t_campgrounds("form.postalLabel");
  const selectedRegionCode = resolveRegionCode(listingCountry, form.province);
  const orphanRegion =
    form.province && !selectedRegionCode ? form.province : null;

  const knownCommissionTypes = commissionTypes.filter((type) =>
    Boolean(parseCommissionTypeName(type.name)),
  );
  /** Current id not in the closed percent/fixed set (e.g. future lookup row). */
  const orphanCommissionTypeId =
    form.commission_type_id &&
    !knownCommissionTypes.some((t) => String(t.id) === form.commission_type_id)
      ? form.commission_type_id
      : null;

  const handleCommissionTypeChange = (value: string) => {
    const nextId = value === COMMISSION_TYPE_NONE ? "" : value;
    setForm((prev) => ({
      ...prev,
      commission_type_id: nextId,
      // Reset amount whenever the type changes (percent ↔ fixed ↔ none).
      commission_value: nextId === "" ? "" : "0",
    }));
    setError(null);
  };

  const selectedCommissionTypeName = parseCommissionTypeName(
    knownCommissionTypes.find((t) => String(t.id) === form.commission_type_id)
      ?.name,
  );

  const handleLocationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setForm((prev) => ({
      ...prev,
      location: {
        ...prev.location,
        [name]: value,
      },
    }));
    setError(null);
  };

  const sortedOwners = [...owners].sort((a, b) =>
    a.email.localeCompare(b.email),
  );

  return (
    <div className="space-y-10">
      <div ref={errorRef} className="scroll-mt-24">
        <ErrorAlert errorMsg={error}></ErrorAlert>
      </div>

      <form id="campground-form" onSubmit={handleSubmit} className="space-y-10">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
          {/* Left column */}
          <div className="space-y-6">
            <div>
              <Label htmlFor="name">
                {t_campgrounds("form.nameLabel")}{" "}
                <span className="text-destructive">*</span>
              </Label>
              <Input
                id="name"
                name="name"
                value={form.name}
                onChange={handleChange}
                required
                className="mt-1.5"
                placeholder={t_campgrounds("form.namePlaceholder")}
              />
            </div>

            {allowPlatformFields ? (
              <div>
                <Label htmlFor="owner_id">
                  {t_campgrounds("form.ownerLabel")}{" "}
                  <span className="text-destructive">*</span>
                </Label>
                <Select
                  value={form.owner_id}
                  onValueChange={handleOwnerChange}
                  required
                >
                  <SelectTrigger className="mt-1.5">
                    <SelectValue
                      placeholder={t_campgrounds("form.ownerPlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedOwners.map((owner) => (
                      <SelectItem key={owner.id} value={owner.id}>
                        {owner.full_name
                          ? `${owner.full_name} (${owner.email})`
                          : owner.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div>
              <Label htmlFor="description">
                {t_campgrounds("form.descriptionLabel")}
              </Label>
              <Textarea
                id="description"
                name="description"
                value={form.description}
                onChange={handleChange}
                rows={5}
                className="mt-1.5 resize-y"
                placeholder={t_campgrounds("form.descriptionPlaceholder")}
              />
            </div>

            <div>
              <Label htmlFor="website">
                {t_campgrounds("form.websiteLabel")}
              </Label>
              <Input
                id="website"
                name="website"
                type="url"
                value={form.website}
                onChange={handleChange}
                placeholder={t_campgrounds("form.websitePlaceholder")}
                className="mt-1.5"
              />
            </div>

            <div>
              <Label htmlFor="phone">{t_campgrounds("form.phoneLabel")}</Label>
              <Input
                id="phone"
                name="phone"
                type="tel"
                value={form.phone}
                onChange={handleChange}
                placeholder={t_campgrounds("form.phonePlaceholder")}
                className="mt-1.5"
              />
            </div>
          </div>

          {/* Right column */}
          <div className="space-y-6">
            <div>
              <Label htmlFor="address">
                {t_campgrounds("form.addressLabel")}
              </Label>
              <Input
                id="address"
                name="address"
                value={form.address}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={t_campgrounds("form.addressPlaceholder")}
              />
            </div>

            <div>
              <Label htmlFor="country">
                {t_campgrounds("form.countryLabel")}
              </Label>
              <Select
                value={selectedCountry ?? ""}
                onValueChange={handleCountryChange}
              >
                <SelectTrigger id="country" className="mt-1.5">
                  <SelectValue
                    placeholder={t_campgrounds("form.countryPlaceholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {countryOptions.map((option) => (
                    <SelectItem key={option.code} value={option.code}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="city">{t_campgrounds("form.cityLabel")}</Label>
                <Input
                  id="city"
                  name="city"
                  value={form.city}
                  onChange={handleChange}
                  placeholder={t_campgrounds("form.cityPlaceholder")}
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="province">{regionFieldLabel}</Label>
                <Select
                  value={selectedRegionCode ?? orphanRegion ?? ""}
                  onValueChange={handleRegionChange}
                >
                  <SelectTrigger id="province" className="mt-1.5">
                    <SelectValue
                      placeholder={t_campgrounds("form.regionPlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {orphanRegion ? (
                      <SelectItem value={orphanRegion}>{orphanRegion}</SelectItem>
                    ) : null}
                    {regionOptions.map((sub) => (
                      <SelectItem key={sub.code} value={sub.code}>
                        {regionDisplayName(
                          listingCountry,
                          sub.code,
                          nameLocale,
                        ) ?? sub.code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div>
              <Label htmlFor="postal">{postalFieldLabel}</Label>
              <Input
                id="postal"
                name="postal"
                value={form.postal}
                onChange={handleChange}
                className="mt-1.5"
                placeholder={listingConfig?.postal.example ?? ""}
                autoComplete="postal-code"
              />
            </div>

            <div>
              <Label htmlFor="currency">
                {t_campgrounds("form.currencyLabel")}
              </Label>
              <Select
                value={form.currency || GUEST_PRICE_CURRENCY}
                disabled={Boolean(currencyLockReason)}
                onValueChange={(value) => {
                  const currency =
                    parseGuestPriceCurrency(value) ?? GUEST_PRICE_CURRENCY;
                  setForm((prev) => ({ ...prev, currency }));
                }}
              >
                <SelectTrigger
                  id="currency"
                  className="mt-1.5"
                  aria-describedby="currency-hint"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GUEST_PRICE_CURRENCIES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p
                id="currency-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {currencyLockReason
                  ? currencyLockHintMessage(
                      currencyLockReason,
                      t_campgrounds,
                    )
                  : t_campgrounds("form.currencyHint")}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="lat">
                  {t_campgrounds("form.latitudeLabel")}{" "}
                  <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="lat"
                  name="lat"
                  type="number"
                  step="any"
                  min="-90"
                  max="90"
                  value={form.location.lat}
                  onChange={handleLocationChange}
                  required
                  className="mt-1.5"
                  placeholder={t_campgrounds("form.latitudePlaceholder")}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t_campgrounds("form.latitudeRange")}
                </p>
              </div>

              <div>
                <Label htmlFor="lng">
                  {t_campgrounds("form.longitudeLabel")}{" "}
                  <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="lng"
                  name="lng"
                  type="number"
                  step="any"
                  min="-180"
                  max="180"
                  value={form.location.lng}
                  onChange={handleLocationChange}
                  required
                  className="mt-1.5"
                  placeholder={t_campgrounds("form.longitudePlaceholder")}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t_campgrounds("form.longitudeRange")}
                </p>
              </div>
            </div>

            <div>
              <Label htmlFor="timezone">
                {t_campgrounds("form.timezoneLabel")}
              </Label>
              <Select
                value={form.timezone}
                onValueChange={(value) => {
                  if (!isValidIanaTimeZone(value)) return;
                  setForm((prev) => ({ ...prev, timezone: value }));
                  setError(null);
                }}
              >
                <SelectTrigger
                  id="timezone"
                  className="mt-1.5"
                  aria-describedby="timezone-hint"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {parkTimeZoneOptions(form.timezone).map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {zone}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p
                id="timezone-hint"
                className="mt-1 text-xs text-muted-foreground"
              >
                {t_campgrounds("form.timezoneHint")}
              </p>
            </div>

            <div className="flex items-start gap-3">
              <Checkbox
                id="same_day_turnover"
                checked={form.same_day_turnover}
                onCheckedChange={(checked) => {
                  setForm((prev) => ({
                    ...prev,
                    same_day_turnover: checked === true,
                  }));
                  setError(null);
                }}
                aria-describedby="same-day-turnover-hint"
                className="mt-1"
              />
              <div>
                <Label htmlFor="same_day_turnover">
                  {t_campgrounds("form.sameDayTurnoverLabel")}
                </Label>
                <p
                  id="same-day-turnover-hint"
                  className="mt-1 text-xs text-muted-foreground"
                >
                  {t_campgrounds("form.sameDayTurnoverHint")}
                </p>
              </div>
            </div>

            {allowPlatformFields ? (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="commission_type_id">
                    {t_campgrounds("form.commissionTypeLabel")}
                  </Label>
                  <Select
                    value={
                      form.commission_type_id
                        ? form.commission_type_id
                        : COMMISSION_TYPE_NONE
                    }
                    onValueChange={handleCommissionTypeChange}
                  >
                    <SelectTrigger
                      id="commission_type_id"
                      className="mt-1.5"
                      aria-describedby="commission-type-hint"
                    >
                      <SelectValue
                        placeholder={t_campgrounds(
                          "form.commissionTypePlaceholder",
                        )}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={COMMISSION_TYPE_NONE}>
                        {t_campgrounds("form.commissionTypeNone")}
                      </SelectItem>
                      {orphanCommissionTypeId ? (
                        <SelectItem value={orphanCommissionTypeId}>
                          {t_campgrounds("commissionTypes.unknown")}
                        </SelectItem>
                      ) : null}
                      {[...knownCommissionTypes]
                        .sort((a, b) => a.id - b.id)
                        .map((type) => (
                          <SelectItem key={type.id} value={String(type.id)}>
                            {commissionTypeLabel(type.name, t_campgrounds)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p
                    id="commission-type-hint"
                    className="mt-1 text-xs text-muted-foreground"
                  >
                    {orphanCommissionTypeId
                      ? t_campgrounds("form.commissionTypeUnknownHint")
                      : t_campgrounds("form.commissionTypeHint")}
                  </p>
                </div>

                <div>
                  <Label htmlFor="commission_value">
                    {selectedCommissionTypeName === "percent"
                      ? t_campgrounds("form.commissionValuePercentLabel")
                      : selectedCommissionTypeName === "fixed"
                        ? t_campgrounds("form.commissionValueFixedLabel")
                        : t_campgrounds("form.commissionValueLabel")}
                  </Label>
                  <Input
                    id="commission_value"
                    name="commission_value"
                    type="text"
                    inputMode="decimal"
                    value={form.commission_value}
                    onChange={handleChange}
                    disabled={
                      !form.commission_type_id || Boolean(orphanCommissionTypeId)
                    }
                    className="mt-1.5"
                    placeholder={
                      orphanCommissionTypeId || !form.commission_type_id
                        ? t_campgrounds("form.commissionValuePlaceholder")
                        : selectedCommissionTypeName === "percent"
                          ? t_campgrounds(
                              "form.commissionValuePercentPlaceholder",
                            )
                          : t_campgrounds(
                              "form.commissionValueFixedPlaceholder",
                            )
                    }
                    aria-describedby="commission-value-hint"
                  />
                  <p
                    id="commission-value-hint"
                    className="mt-1 text-xs text-muted-foreground"
                  >
                    {orphanCommissionTypeId
                      ? t_campgrounds("form.commissionValueHintUnknown")
                      : !form.commission_type_id
                        ? t_campgrounds("form.commissionValueHintNone")
                        : selectedCommissionTypeName === "percent"
                          ? t_campgrounds("form.commissionValuePercentHint")
                          : t_campgrounds("form.commissionValueFixedHint")}
                  </p>
                </div>
              </div>
            ) : null}

            {allowPlatformFields ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="plan_code">
                    {t_campgrounds("form.planLabel")}
                  </Label>
                  <Select
                    value={form.plan_code || "starter"}
                    onValueChange={(value) =>
                      setForm((current) => ({ ...current, plan_code: value }))
                    }
                  >
                    <SelectTrigger id="plan_code" className="mt-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OWNER_PLAN_CODES.map((code) => (
                        <SelectItem key={code} value={code}>
                          {t_campgrounds(`form.plan.${code}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t_campgrounds("form.planHint")}
                  </p>
                </div>
                <div>
                  <Label htmlFor="payment_mode">
                    {t_campgrounds("form.paymentModeLabel")}
                  </Label>
                  <Select
                    value={form.payment_mode || "online"}
                    onValueChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        payment_mode: value,
                      }))
                    }
                  >
                    <SelectTrigger id="payment_mode" className="mt-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PARK_PAYMENT_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {t_campgrounds(`form.paymentMode.${mode}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t_campgrounds("form.paymentModeHint")}
                  </p>
                </div>
              </div>
            ) : null}

            <div className="flex justify-end pt-4">
              <Button
                type="submit"
                form="campground-form"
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
