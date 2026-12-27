"use client";

import {
  cancelPendingBookingHoldAction,
  confirmPayAtParkBookingAction,
  createBookingAction,
  simulateBookingPaymentAction,
} from "@/app/actions/bookings";
import { getBookingPaymentSnapshotAction } from "@/app/actions/booking-payment-snapshot";
import { PayAtParkNotice } from "@/components/booking/PayAtParkNotice";
import BookingCheckoutStepper from "@/components/booking/BookingCheckoutStepper";
import BookingHoldCountdown from "@/components/booking/BookingHoldCountdown";
import BookingSummaryCard from "@/components/booking/BookingSummaryCard";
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
import type { BookingRpcRow } from "@/lib/bookings/rpc-row";
import {
  ageBandsHavePaidChild,
  normalizeStayParty,
  parseAgeBandsSnapshot,
  partyNightlyBreakdown,
  stayPartyCapacityCount,
  type CampgroundAgeBand,
} from "@/lib/age-band-pricing";
import {
  bookStayQueryEquals,
  parseBookStayQuery,
  type BookStayQuery,
} from "@/lib/bookings/book-query";
import {
  BOOKING_MAX_NIGHTS,
  CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY,
  estimateStayTotal,
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
import { PaymentCurrencyNote } from "@/components/currency/PaymentCurrencyNote";
import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { GUEST_COUNT_MAX } from "@/lib/guest-count";
import {
  SEARCH_ADULTS_MIN,
  SEARCH_CHILD_AGE_DEFAULT,
  SEARCH_CHILD_AGE_MAX,
  SEARCH_CHILDREN_MAX,
  normalizeAdults,
} from "@/lib/search-party";
import {
  bookingPetsMax,
  clampBookingPets,
  parsePetFeeSnapshot,
  siteAllowsPets,
  stayPetFeeTotal,
  type PetFeeMode,
} from "@/lib/pet-fees";
import { routes } from "@/lib/routes";
import { holdRemainingMs } from "@/lib/bookings/hold-countdown";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  inclusiveLastNight,
  isIsoDateString,
} from "@/lib/site-availability-blocks";
import {
  pricingRulesHavePerPerson,
  siteEffectiveNightlyPrice,
  type SitePartyPriceContext,
} from "@/lib/site-effective-price";
import type { PricingRulesObject } from "@/lib/site-pricing-rules";
import type { CampgroundBookingTerms } from "@/lib/owner-plans";
import type { BookingPaymentSnapshot } from "@/data/bookings/get-booking-payment-snapshot";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { Link, getPathname, useRouter } from "@/i18n/navigation";
import { Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";

type Props = {
  campgroundId: string;
  campgroundName: string;
  siteId: string;
  siteName: string;
  /** First guest-safe site photo URL, if the site has one. */
  sitePhotoUrl?: string | null;
  /** Listed base nightly (`sites.price_per_night_base`). */
  pricePerNight: number;
  /** Optional weekend/season rules — same object booking RPC evaluates. */
  pricingRules?: PricingRulesObject;
  minStayNights: number;
  /** Site capacity (`sites.max_guests`); book rejects guests above this. */
  maxGuests: number;
  /** Site pet cap (`sites.max_pets`). NULL = no site cap. 0 disallows pets. */
  maxPets?: number | null;
  /** Park has the pet-friendly amenity. */
  petFriendly?: boolean;
  /** Amenities failed to load, so pet eligibility is unknown. */
  petRulesUnavailable?: boolean;
  /** Pet fee columns failed to load. Do not treat the fee as $0. */
  petFeesLoadFailed?: boolean;
  petFeeAmount?: number;
  petFeeMode?: PetFeeMode;
  currency: GuestPriceCurrency;
  /** Resume pay step after refresh when a live pending hold exists. */
  initialHold?: BookingRpcRow | null;
  /** Server clock at render, used to correct the hold countdown. */
  serverNowMs: number;
  /** Stay nights restored from the book URL after auth (D6). */
  initialStay?: BookStayQuery;
  /** Live park age bands. Empty = every guest prices as an adult. */
  ageBands?: CampgroundAgeBand[];
  /** App host must set CAMPY_SIMULATED_PAYMENTS=1 for D5 stub pay. */
  simulatedPaymentsEnabled: boolean;
  bookingTerms?: CampgroundBookingTerms | null;
  initialPayment?: BookingPaymentSnapshot | null;
};

type Step = "dates" | "pay" | "confirmed";

function isParseReason(
  value: unknown,
): value is ParseCreateBookingStayReason {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(
      CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY,
      value,
    )
  );
}

export default function BookSiteClient({
  campgroundId,
  campgroundName,
  siteId,
  siteName,
  sitePhotoUrl = null,
  pricePerNight,
  pricingRules,
  minStayNights,
  maxGuests,
  maxPets = null,
  petFriendly = false,
  petRulesUnavailable = false,
  petFeesLoadFailed = false,
  petFeeAmount = 0,
  petFeeMode = "per_night",
  currency,
  initialHold = null,
  serverNowMs,
  initialStay = {},
  ageBands = [],
  simulatedPaymentsEnabled,
  bookingTerms = null,
  initialPayment = null,
}: Props) {
  const t = useTranslations("campgrounds.BookSitePage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [banner, setBanner] = useState<{
    kind: "error" | "notice";
    content: ReactNode;
  } | null>(null);
  // Live pending hold wins over URL stay so pay resume is consistent; the
  // effect below rewrites the URL to the hold nights when they differ.
  const seededCheckIn = initialHold?.check_in ?? initialStay.checkIn ?? "";
  const seededLastNight = initialHold
    ? inclusiveLastNight(initialHold.check_out)
    : (initialStay.lastNight ?? "");
  const seededAdults =
    initialHold?.adult_count != null
      ? initialHold.adult_count
      : initialHold?.guest_count != null
        ? initialHold.guest_count
        : (initialStay.adults ?? initialStay.guests ?? null);
  const seededChildAges =
    initialHold?.adult_count != null
      ? (initialHold.child_ages ?? [])
      : initialHold?.guest_count != null
        ? []
        : (initialStay.childAges ?? []);
  const petsAllowed =
    !petRulesUnavailable && siteAllowsPets(petFriendly, maxPets);
  const petsMax = petRulesUnavailable
    ? 0
    : bookingPetsMax(petFriendly, maxPets);
  // Live holds keep the frozen pet count for the pay summary. Clamp only the
  // dates-form seed from the URL, and again when returning from Change dates.
  const seededPets =
    initialHold?.pet_count != null
      ? Math.max(0, initialHold.pet_count)
      : petRulesUnavailable
        ? (initialStay.pets ?? 0)
        : clampBookingPets(initialStay.pets ?? 0, petFriendly, maxPets);
  // Seed the ref from the *URL* stay (not hold) so a mismatched deep link is
  // rewritten to the held nights on mount; location.search makes a no-op when equal.
  const urlStay: BookStayQuery = {
    ...(isIsoDateString(initialStay.checkIn ?? "")
      ? { checkIn: initialStay.checkIn }
      : {}),
    ...(isIsoDateString(initialStay.lastNight ?? "")
      ? { lastNight: initialStay.lastNight }
      : {}),
    ...(initialStay.guests != null ? { guests: initialStay.guests } : {}),
    ...(initialStay.adults != null ? { adults: initialStay.adults } : {}),
    ...(initialStay.childAges != null
      ? { childAges: initialStay.childAges }
      : {}),
    ...(initialStay.pets != null ? { pets: initialStay.pets } : {}),
  };

  const [checkIn, setCheckIn] = useState(seededCheckIn);
  const [lastNight, setLastNight] = useState(seededLastNight);
  const [adultsDraft, setAdultsDraft] = useState(
    seededAdults != null ? String(seededAdults) : "",
  );
  const [childAges, setChildAges] = useState<number[]>(() =>
    seededChildAges.filter(
      (age) => Number.isInteger(age) && age >= 0 && age <= SEARCH_CHILD_AGE_MAX,
    ),
  );
  const [pets, setPets] = useState(seededPets);
  const [petsDraft, setPetsDraft] = useState(String(seededPets));
  const petsDroppedFromUrl =
    (initialStay.pets ?? 0) > 0 && !petsAllowed && !petRulesUnavailable;
  const liveBands = ageBands;
  const guestsRequired =
    pricingRulesHavePerPerson(pricingRules ?? {}) ||
    ageBandsHavePaidChild(liveBands);
  const [step, setStep] = useState<Step>(
    initialHold && simulatedPaymentsEnabled ? "pay" : "dates",
  );
  const [hold, setHold] = useState<BookingRpcRow | null>(
    simulatedPaymentsEnabled ? initialHold : null,
  );
  const [paymentChoice, setPaymentChoice] = useState<
    "online" | "pay_at_park" | null
  >(
    bookingTerms?.paymentMode === "pay_at_park"
      ? "pay_at_park"
      : bookingTerms?.paymentMode === "online"
        ? "online"
        : (initialPayment?.paymentMode ?? null),
  );
  const [paymentSnapshot, setPaymentSnapshot] =
    useState<BookingPaymentSnapshot | null>(initialPayment);
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [clockStep, setClockStep] = useState<Step>(
    initialHold && simulatedPaymentsEnabled ? "pay" : "dates",
  );
  const clockAnchorRef = useRef<{ serverMs: number; clientMs: number } | null>(
    null,
  );
  const anchoredServerNowRef = useRef<number | null>(null);
  const expiredHoldIdRef = useRef<string | null>(null);

  if (step !== clockStep) {
    setClockStep(step);
    if (step !== "pay") {
      setNowMs(null);
    }
  }
  // Price a live hold from its frozen snapshot, including an empty snapshot.
  // After Change dates, hold is null so the form uses the park's current bands.
  const activeBands =
    hold != null && Array.isArray(hold.age_bands_snapshot)
      ? parseAgeBandsSnapshot(hold.age_bands_snapshot)
      : liveBands;
  const lastBookHrefRef = useRef(
    routes.campgroundSiteBook(campgroundId, siteId, urlStay),
  );

  const adults = normalizeAdults(adultsDraft);
  const hasPartyInput = adultsDraft.trim() !== "" || childAges.length > 0;
  const party = useMemo(
    () => normalizeStayParty(adultsDraft, childAges),
    [adultsDraft, childAges],
  );
  const partyInvalid = hasPartyInput && party == null;
  const guests =
    party == null ? undefined : party.adults + party.childAges.length;
  const partyContext: SitePartyPriceContext | null =
    party == null ? null : { party, ageBands: activeBands };
  const capacityCount =
    party == null ? null : stayPartyCapacityCount(party, activeBands);

  // Keep stay nights + guests on the book URL so auth / refresh restores them
  // (D6 / A23). history.replaceState(null, …) avoids an RSC refetch; pass null
  // so Next's patched replaceState syncs canonicalUrl (state with __NA
  // early-returns).
  useEffect(() => {
    const nextStay: BookStayQuery = {
      ...(isIsoDateString(checkIn) ? { checkIn } : {}),
      ...(isIsoDateString(lastNight) ? { lastNight } : {}),
      ...(guests != null ? { guests } : {}),
      ...(party != null
        ? { adults: party.adults, childAges: party.childAges }
        : {}),
      ...(pets > 0 ? { pets } : {}),
    };
    const href = routes.campgroundSiteBook(campgroundId, siteId, nextStay);
    if (lastBookHrefRef.current === href) {
      return;
    }
    if (
      typeof window !== "undefined" &&
      bookStayQueryEquals(
        parseBookStayQuery(new URLSearchParams(window.location.search)),
        nextStay,
      )
    ) {
      lastBookHrefRef.current = href;
      return;
    }
    lastBookHrefRef.current = href;
    const localizedPath = getPathname({ href, locale });
    window.history.replaceState(null, "", localizedPath);
  }, [campgroundId, siteId, checkIn, lastNight, guests, party, pets, locale]);

  const clearBanner = () => setBanner(null);
  const showError = (content: ReactNode) =>
    setBanner({ kind: "error", content });
  const showHoldGoneNotice = () =>
    setBanner({
      kind: "notice",
      content: t.rich("holdNoLongerActive", {
        link: (chunks) => (
          <Link
            href={routes.profileBookings()}
            className="underline underline-offset-2"
          >
            {chunks}
          </Link>
        ),
      }),
    });

  // Live region lives outside step cards so content updates announce after pay→dates.
  const bannerNode = (
    <div
      className={
        banner?.kind === "notice"
          ? "text-sm text-muted-foreground"
          : banner?.kind === "error"
            ? "text-sm text-destructive"
            : "sr-only"
      }
      aria-live={banner?.kind === "error" ? "assertive" : "polite"}
      aria-atomic="true"
    >
      {banner?.content ?? null}
    </div>
  );

  const preview = useMemo(
    () =>
      parseCreateBookingStay(
        { checkIn, lastNight },
        { minStayNights },
      ),
    [checkIn, lastNight, minStayNights],
  );

  const draftPets = (() => {
    const raw = petsDraft.trim();
    if (raw === "") return 0;
    if (!/^\d+$/.test(raw)) return pets;
    return Number(raw);
  })();
  const formPets = hold != null ? pets : draftPets;
  const petsOverMax = petsAllowed && formPets > petsMax;
  const stayPetFee =
    preview.ok && !petFeesLoadFailed
      ? stayPetFeeTotal(formPets, petFeeAmount, petFeeMode, preview.nights)
      : 0;
  const estimate =
    preview.ok
      ? estimateStayTotal(
          pricePerNight,
          pricingRules ?? {},
          preview.checkIn,
          preview.checkOut,
          guests,
          partyContext,
        ) + stayPetFee
      : null;
  const summaryPets =
    hold != null ? Math.max(0, hold.pet_count ?? 0) : formPets;
  const summaryNights =
    hold != null ? hold.nights : preview.ok ? preview.nights : null;

  const averageNightly =
    preview.ok
      ? siteEffectiveNightlyPrice(
          pricePerNight,
          pricingRules ?? {},
          preview.checkIn,
          preview.checkOut,
          guests,
          partyContext,
        )
      : null;
  const priceBreakdown =
    party == null
      ? null
      : partyNightlyBreakdown(pricingRules ?? {}, party, activeBands);
  const showAverage =
    averageNightly != null &&
    Math.round(averageNightly * 100) !== Math.round(pricePerNight * 100);

  const messageForReason = (reason: ParseCreateBookingStayReason) => {
    const key = CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY[reason];
    if (reason === "too_long") {
      return t(key, { max: BOOKING_MAX_NIGHTS });
    }
    if (reason === "below_min_stay") {
      return t(key, { min: minStayNights });
    }
    return t(key);
  };

  const showActionError = (
    errorCode: Parameters<typeof translateErrorCode>[0],
    details?: Record<string, unknown>,
  ) => {
    if (details?.reason === "guests_required") {
      showError(t("errors.guestsRequired"));
      return;
    }
    if (details?.reason === "invalid_guests" || details?.reason === "invalid_party") {
      showError(
        t("errors.invalidParty", {
          maxChildren: SEARCH_CHILDREN_MAX,
          maxGuests: GUEST_COUNT_MAX,
        }),
      );
      return;
    }
    if (details?.reason === "over_capacity") {
      const liveMax =
        typeof details.max === "number" && Number.isInteger(details.max)
          ? details.max
          : maxGuests;
      showError(t("errors.overCapacity", { max: liveMax }));
      return;
    }
    if (details?.reason === "invalid_pets") {
      showError(t("errors.invalidPets"));
      return;
    }
    if (details?.reason === "pets_not_allowed") {
      showError(t("errors.petsNotAllowed"));
      return;
    }
    if (details?.reason === "payment_mode_required") {
      showError(t("errors.paymentModeRequired"));
      return;
    }
    if (details?.reason === "over_pet_capacity") {
      const liveMax =
        typeof details.max === "number" && Number.isInteger(details.max)
          ? details.max
          : petsMax;
      showError(t("errors.overPetCapacity", { max: liveMax }));
      return;
    }
    if (details && isParseReason(details.reason)) {
      showError(messageForReason(details.reason));
      return;
    }
    showError(
      withErrorReference(
        translateErrorCode(errorCode, tErrors, tc("error"), details),
        details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  useEffect(() => {
    if (anchoredServerNowRef.current !== serverNowMs) {
      anchoredServerNowRef.current = serverNowMs;
      clockAnchorRef.current = { serverMs: serverNowMs, clientMs: Date.now() };
    }
    if (step !== "pay" || !hold?.hold_expires_at) {
      return;
    }
    const tick = () => {
      const anchor = clockAnchorRef.current;
      setNowMs(
        anchor
          ? anchor.serverMs + (Date.now() - anchor.clientMs)
          : Date.now(),
      );
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [serverNowMs, step, hold?.id, hold?.hold_expires_at]);

  const holdRemaining =
    step === "pay" && hold?.hold_expires_at && nowMs != null
      ? holdRemainingMs(hold.hold_expires_at, nowMs)
      : null;
  const holdExpired = holdRemaining === 0;

  const resetToDates = (
    row?: BookingRpcRow | null,
    opts?: { clearDates?: boolean },
  ) => {
    if (opts?.clearDates) {
      setCheckIn("");
      setLastNight("");
    } else if (row) {
      setCheckIn(row.check_in);
      setLastNight(inclusiveLastNight(row.check_out));
    }
    setHold(null);
    setPaymentSnapshot(null);
    setStep("dates");
    const nextPets = petRulesUnavailable
      ? pets
      : clampBookingPets(pets, petFriendly, maxPets);
    setPets(nextPets);
    setPetsDraft(String(nextPets));
  };

  useEffect(() => {
    if (!holdExpired || !hold || isPending) return;
    if (expiredHoldIdRef.current === hold.id) return;
    expiredHoldIdRef.current = hold.id;
    showError(tErrors("BOOKING_HOLD_EXPIRED"));
    resetToDates(hold);
    router.refresh();
    // resetToDates / showError close over the latest render; expiry is keyed by hold id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdExpired, hold, isPending, router, tErrors]);

  const onHold = () => {
    clearBanner();
    if (!simulatedPaymentsEnabled) {
      showError(t("paymentsUnavailable"));
      return;
    }
    if (!preview.ok) {
      showError(messageForReason(preview.reason));
      return;
    }
    if (partyInvalid) {
      showError(
        t("errors.invalidParty", {
          maxChildren: SEARCH_CHILDREN_MAX,
          maxGuests: GUEST_COUNT_MAX,
        }),
      );
      return;
    }
    if (guestsRequired && party == null) {
      showError(t("errors.guestsRequired"));
      return;
    }
    if (capacityCount != null && capacityCount > maxGuests) {
      showError(t("errors.overCapacity", { max: maxGuests }));
      return;
    }
    if (petRulesUnavailable && pets > 0) {
      showError(t("petRulesLoadError"));
      return;
    }
    const petsRaw = petsDraft.trim();
    let heldPets = 0;
    if (petsAllowed) {
      if (petsRaw !== "" && !/^\d+$/.test(petsRaw)) {
        showError(t("errors.invalidPets"));
        return;
      }
      const requested = petsRaw === "" ? 0 : Number(petsRaw);
      if (requested > petsMax) {
        showError(t("errors.overPetCapacity", { max: petsMax }));
        return;
      }
      heldPets = clampBookingPets(requested, petFriendly, maxPets);
      setPets(heldPets);
      setPetsDraft(String(heldPets));
    }
    if (petFeesLoadFailed && heldPets > 0) {
      showError(t("petFeesLoadError"));
      return;
    }
    if (bookingTerms?.paymentMode === "both" && paymentChoice == null) {
      showError(t("errors.paymentModeRequired"));
      return;
    }
    startTransition(async () => {
      const result = await createBookingAction({
        campgroundId,
        siteId,
        checkIn,
        lastNight,
        guests,
        adults: party?.adults ?? null,
        childAges: party?.childAges ?? null,
        pets: heldPets,
        paymentMode: paymentChoice,
      });
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      clockAnchorRef.current = {
        serverMs: result.data.serverNowMs,
        clientMs: Date.now(),
      };
      setHold(result.data.booking);
      setNowMs(result.data.serverNowMs);
      setPaymentSnapshot(null);
      const snapshot = await getBookingPaymentSnapshotAction(
        result.data.booking.id,
      );
      if (snapshot.success) setPaymentSnapshot(snapshot.data);
      setStep("pay");
    });
  };

  const onConfirmPayAtPark = () => {
    if (!hold) return;
    if (holdExpired) {
      showError(tErrors("BOOKING_HOLD_EXPIRED"));
      resetToDates(hold);
      router.refresh();
      return;
    }
    clearBanner();
    startTransition(async () => {
      const currentHold = hold;
      const result = await confirmPayAtParkBookingAction({
        campgroundId,
        siteId,
        bookingId: currentHold.id,
      });
      if (!result.success) {
        if (result.errorCode === "BOOKING_HOLD_EXPIRED") {
          showActionError(result.errorCode, result.details);
          resetToDates(currentHold);
          router.refresh();
          return;
        }
        showActionError(result.errorCode, result.details);
        return;
      }
      setHold(result.data);
      setStep("confirmed");
      router.refresh();
    });
  };

  const onPay = (success: boolean) => {
    if (!hold) return;
    if (holdExpired) {
      showError(tErrors("BOOKING_HOLD_EXPIRED"));
      resetToDates(hold);
      router.refresh();
      return;
    }
    clearBanner();
    startTransition(async () => {
      const currentHold = hold;
      const result = await simulateBookingPaymentAction({
        campgroundId,
        siteId,
        bookingId: currentHold.id,
        success,
      });
      if (!result.success) {
        const reason =
          result.details && typeof result.details.reason === "string"
            ? result.details.reason
            : null;
        if (
          result.errorCode === "BOOKING_PAYMENT_FAILED" ||
          result.errorCode === "BOOKING_HOLD_EXPIRED"
        ) {
          showActionError(result.errorCode, result.details);
          resetToDates(currentHold);
          router.refresh();
          return;
        }
        if (result.errorCode === "DB_NOT_FOUND" || reason === "not_pending") {
          // May already be confirmed elsewhere — clear dates so we don't invite a re-hold.
          showHoldGoneNotice();
          resetToDates(null, { clearDates: true });
          router.refresh();
          return;
        }
        showActionError(result.errorCode, result.details);
        return;
      }
      setHold(result.data);
      setStep("confirmed");
      router.refresh();
    });
  };

  const onChangeDates = () => {
    if (!hold) return;
    clearBanner();
    startTransition(async () => {
      const currentHold = hold;
      const result = await cancelPendingBookingHoldAction({
        campgroundId,
        siteId,
        bookingId: currentHold.id,
      });
      if (!result.success) {
        const reason =
          result.details && typeof result.details.reason === "string"
            ? result.details.reason
            : null;
        // Hold already gone (other tab / sweep / confirmed) — leave pay step.
        if (result.errorCode === "BOOKING_HOLD_EXPIRED") {
          // Cancel committed; treat like success for Change dates.
          resetToDates(currentHold);
          router.refresh();
          return;
        }
        if (result.errorCode === "DB_NOT_FOUND" || reason === "not_pending") {
          showHoldGoneNotice();
          resetToDates(null, { clearDates: true });
          router.refresh();
          return;
        }
        showActionError(result.errorCode, result.details);
        return;
      }
      resetToDates(result.data);
      router.refresh();
    });
  };

  const { formatCheckout } = useDisplayCurrency();
  const formatMoney = (amount: number) =>
    formatCheckout(amount, locale, currency, {
      fractionDigits: 2,
    }) ?? "";

  const formatStayDate = (iso: string) =>
    isIsoDateString(iso)
      ? formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
          dateStyle: "medium",
          timeZone: "UTC",
        })
      : iso;

  const summaryCheckIn = hold?.check_in ?? (isIsoDateString(checkIn) ? checkIn : "");
  const summaryLastNight = hold
    ? inclusiveLastNight(hold.check_out)
    : isIsoDateString(lastNight)
      ? lastNight
      : "";

  const childAgesSummary =
    party != null ? (
      <div className="space-y-1 border-t border-border pt-2 text-sm">
        <p className="font-medium">{t("breakdownTitle")}</p>
        <p>
          {t("breakdownParty", {
            adults: party.adults,
            children: party.childAges.length,
          })}
        </p>
        {priceBreakdown != null &&
        priceBreakdown.paidAdults > 0 &&
        priceBreakdown.adultNightlyAmount > 0 ? (
          <p>
            {t("breakdownAdults", {
              count: priceBreakdown.paidAdults,
              amount: formatMoney(priceBreakdown.adultNightlyAmount),
              total: formatMoney(priceBreakdown.adultNightlyTotal),
            })}
          </p>
        ) : null}
        {priceBreakdown?.bands.map((band) => (
          <p key={`${band.code}-${band.ageMin}-${band.ageMax}`}>
            {band.nightlyAmount > 0
              ? t("breakdownBand", {
                  count: band.count,
                  min: band.ageMin,
                  max: Math.max(band.ageMin, band.ageMax - 1),
                  amount: formatMoney(band.nightlyAmount),
                  charged: band.chargedCount,
                  total: formatMoney(band.nightlyTotal),
                })
              : t("breakdownBandFree", {
                  count: band.count,
                  min: band.ageMin,
                  max: Math.max(band.ageMin, band.ageMax - 1),
                })}
          </p>
        ))}
        {priceBreakdown != null && activeBands.length === 0 ? (
          <p className="text-muted-foreground">{t("breakdownNoBands")}</p>
        ) : null}
      </div>
    ) : null;

  const petFeesSummary =
    summaryPets > 0 ? (
      <div className="space-y-1 border-t border-border pt-2 text-sm">
        {party == null ? (
          <p className="font-medium">{t("breakdownTitle")}</p>
        ) : null}
        <p>
          {(() => {
            const snapshot =
              hold != null ? parsePetFeeSnapshot(hold.pet_fee_snapshot) : null;
            if (hold == null && petFeesLoadFailed) {
              return t("petFeesLoadError");
            }
            const feeAmount = snapshot?.petFeeAmount ?? petFeeAmount;
            const feeMode = snapshot?.petFeeMode ?? petFeeMode;
            const nights = summaryNights;
            const feeTotal =
              snapshot?.petFeeTotal ??
              (nights != null
                ? stayPetFeeTotal(summaryPets, feeAmount, feeMode, nights)
                : feeMode === "per_stay"
                  ? stayPetFeeTotal(summaryPets, feeAmount, feeMode, 1)
                  : null);
            if (feeAmount <= 0 || (feeTotal != null && feeTotal <= 0)) {
              return t("breakdownPetsFree", { count: summaryPets });
            }
            if (feeTotal == null) {
              return t("breakdownPetsRate", {
                count: summaryPets,
                amount: formatMoney(feeAmount),
                mode: t("breakdownPetsPerNight"),
              });
            }
            if (feeMode === "per_night" && nights != null) {
              return t("breakdownPetsNights", {
                count: summaryPets,
                amount: formatMoney(feeAmount),
                nights,
                total: formatMoney(feeTotal),
              });
            }
            return t("breakdownPets", {
              count: summaryPets,
              amount: formatMoney(feeAmount),
              mode: t("breakdownPetsPerStay"),
              total: formatMoney(feeTotal),
            });
          })()}
        </p>
      </div>
    ) : null;

  const summaryLines = [
    {
      label: t("pricePerNightLabel"),
      value: formatMoney(pricePerNight),
    },
    ...(showAverage && averageNightly != null
      ? [
          {
            label: t("averagePerNightLabel"),
            value: formatMoney(averageNightly),
          },
        ]
      : []),
    {
      label: t("minStayLabel"),
      value: t("minStayValue", { count: minStayNights }),
    },
    ...(summaryCheckIn
      ? [{ label: t("checkInLabel"), value: formatStayDate(summaryCheckIn) }]
      : []),
    ...(summaryLastNight
      ? [{ label: t("lastNightLabel"), value: formatStayDate(summaryLastNight) }]
      : []),
  ];

  const canShowEstimate =
    preview.ok &&
    estimate != null &&
    !partyInvalid &&
    !petsOverMax &&
    !(petFeesLoadFailed && formPets > 0);

  return (
    <div className="space-y-6">
      <BookingCheckoutStepper
        current={step}
        label={t("stepperLabel")}
        labels={{
          dates: t("stepDates"),
          pay: t("stepPay"),
          confirmed: t("stepConfirmed"),
        }}
        currentLabel={t("stepCurrent")}
      />

      {bannerNode}

      <div className="grid min-w-0 gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="order-1 min-w-0 space-y-6">

          {step === "dates" ? (
            <Card>
              <CardHeader>
                <CardTitle>{t("datesTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  {t("datesDescription")}
                </p>
                {!simulatedPaymentsEnabled ? (
                  <p className="text-sm rounded-md border border-dashed border-muted-foreground/40 bg-muted/40 px-3 py-2">
                    {t("paymentsUnavailable")}
                  </p>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="check_in">{t("checkInLabel")}</Label>
                    <Input
                      id="check_in"
                      type="date"
                      value={checkIn}
                      onChange={(e) => setCheckIn(e.target.value)}
                      disabled={isPending || !simulatedPaymentsEnabled}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="last_night">{t("lastNightLabel")}</Label>
                    <Input
                      id="last_night"
                      type="date"
                      value={lastNight}
                      min={checkIn || undefined}
                      onChange={(e) => setLastNight(e.target.value)}
                      disabled={isPending || !simulatedPaymentsEnabled}
                    />
                  </div>
                  <div className="space-y-3 sm:col-span-2" data-slot="party">
                    <p className="text-sm font-medium">{t("partySectionTitle")}</p>
                    <div className="space-y-2" data-slot="child-ages">
                      <div className="space-y-2">
                        <Label htmlFor="adults">
                          {guestsRequired
                            ? t("adultsLabelRequired")
                            : t("adultsLabel")}
                        </Label>
                        <Input
                          id="adults"
                          type="number"
                          inputMode="numeric"
                          min={SEARCH_ADULTS_MIN}
                          max={GUEST_COUNT_MAX - childAges.length}
                          step={1}
                          className="w-28"
                          placeholder={t("adultsPlaceholder")}
                          value={adultsDraft}
                          onChange={(e) => setAdultsDraft(e.target.value)}
                          disabled={isPending || !simulatedPaymentsEnabled}
                          required={guestsRequired}
                          aria-required={guestsRequired}
                          autoComplete="off"
                          {...PASSWORD_MANAGER_IGNORE_PROPS}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="children">{t("childrenLabel")}</Label>
                        <Input
                          id="children"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={Math.min(
                            SEARCH_CHILDREN_MAX,
                            GUEST_COUNT_MAX - (adults ?? SEARCH_ADULTS_MIN),
                          )}
                          step={1}
                          className="w-28"
                          value={String(childAges.length)}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw.trim() === "") {
                              setChildAges([]);
                              return;
                            }
                            if (!/^\d+$/.test(raw.trim())) return;
                            const count = Math.min(
                              SEARCH_CHILDREN_MAX,
                              Math.max(
                                0,
                                GUEST_COUNT_MAX - (adults ?? SEARCH_ADULTS_MIN),
                              ),
                              Math.max(0, Number(raw.trim())),
                            );
                            setChildAges((current) => {
                              const next = current.slice(0, count);
                              while (next.length < count) {
                                next.push(SEARCH_CHILD_AGE_DEFAULT);
                              }
                              return next;
                            });
                          }}
                          disabled={isPending || !simulatedPaymentsEnabled}
                          autoComplete="off"
                          {...PASSWORD_MANAGER_IGNORE_PROPS}
                        />
                      </div>
                      {childAges.length > 0 ? (
                        <div className="space-y-2">
                          <p className="text-sm font-medium">
                            {t("childAgesLabel")}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("childAgesHint")}
                          </p>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {childAges.map((age, index) => (
                              <label
                                key={index}
                                className="space-y-1 text-xs text-muted-foreground"
                              >
                                {t("childAgeLabel", { n: index + 1 })}
                                <Select
                                  value={String(age)}
                                  disabled={
                                    isPending || !simulatedPaymentsEnabled
                                  }
                                  onValueChange={(value) => {
                                    const nextAge = Number(value);
                                    setChildAges((current) => {
                                      const next = [...current];
                                      next[index] = nextAge;
                                      return next;
                                    });
                                  }}
                                >
                                  <SelectTrigger
                                    aria-label={t("childAgeLabel", {
                                      n: index + 1,
                                    })}
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="0">
                                      {t("childAgeUnder1")}
                                    </SelectItem>
                                    {Array.from(
                                      { length: SEARCH_CHILD_AGE_MAX },
                                      (_, i) => i + 1,
                                    ).map((years) => (
                                      <SelectItem
                                        key={years}
                                        value={String(years)}
                                      >
                                        {t("childAgeYears", { years })}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </label>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                    <div className="space-y-2" data-slot="pet-fees">
                      {petRulesUnavailable ? (
                        <p className="text-sm text-destructive" role="alert">
                          {t("petRulesLoadError")}
                        </p>
                      ) : petsAllowed ? (
                        <div className="space-y-2">
                          <Label htmlFor="pets">{t("petsLabel")}</Label>
                          <Input
                            id="pets"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={petsMax}
                            step={1}
                            className="w-28"
                            value={petsDraft}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (
                                raw.trim() !== "" &&
                                !/^\d+$/.test(raw.trim())
                              ) {
                                return;
                              }
                              setPetsDraft(raw);
                              if (raw.trim() === "") {
                                setPets(0);
                                return;
                              }
                              const requested = Number(raw.trim());
                              if (requested <= petsMax) {
                                setPets(requested);
                                clearBanner();
                              }
                            }}
                            onBlur={() => {
                              if (petsDraft.trim() === "") {
                                setPets(0);
                                setPetsDraft("0");
                              }
                            }}
                            disabled={isPending || !simulatedPaymentsEnabled}
                            autoComplete="off"
                            {...PASSWORD_MANAGER_IGNORE_PROPS}
                          />
                          <p className="text-xs text-muted-foreground">
                            {maxPets == null
                              ? petFeeAmount > 0
                                ? t("petsHintUnlimited")
                                : t("petsHintUnlimitedFree")
                              : t("petsHint", { max: petsMax })}
                          </p>
                          {petsOverMax ? (
                            <p className="text-xs text-destructive" role="alert">
                              {t("errors.overPetCapacity", { max: petsMax })}
                            </p>
                          ) : null}
                          {petFeesLoadFailed ? (
                            <p className="text-xs text-destructive">
                              {t("petFeesLoadError")}
                            </p>
                          ) : null}
                        </div>
                      ) : petsDroppedFromUrl ? (
                        <p className="text-sm text-muted-foreground">
                          {t("petsNotAllowed")}
                        </p>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t(guestsRequired ? "partyHintRequired" : "partyHint", {
                        siteMax: maxGuests,
                      })}
                    </p>
                    {partyInvalid ? (
                      <p className="text-sm text-destructive" role="alert">
                        {t("errors.invalidParty", {
                          maxChildren: SEARCH_CHILDREN_MAX,
                          maxGuests: GUEST_COUNT_MAX,
                        })}
                      </p>
                    ) : null}
                  </div>
                </div>
                {canShowEstimate ? (
                  <p className="text-sm">
                    {t("estimate", {
                      nights: preview.nights,
                      total: formatMoney(estimate),
                    })}
                  </p>
                ) : null}
                {bookingTerms?.paymentMode === "both" ? (
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">
                      {t("paymentModeChoiceLabel")}
                    </legend>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="payment-mode"
                        checked={paymentChoice === "online"}
                        onChange={() => setPaymentChoice("online")}
                        disabled={isPending || !simulatedPaymentsEnabled}
                      />
                      {t("paymentModeOnline")}
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="payment-mode"
                        checked={paymentChoice === "pay_at_park"}
                        onChange={() => setPaymentChoice("pay_at_park")}
                        disabled={isPending || !simulatedPaymentsEnabled}
                      />
                      {t("paymentModePayAtPark")}
                    </label>
                  </fieldset>
                ) : null}
                <PayAtParkNotice
                  terms={bookingTerms}
                  stayTotal={canShowEstimate ? estimate : null}
                  requestedMode={paymentChoice}
                  formatMoney={formatMoney}
                />
                <PaymentCurrencyNote listingCurrency={currency} />
                {petFeesLoadFailed && formPets > 0 ? (
                  <p className="text-sm text-destructive">
                    {t("petFeesLoadError")}
                  </p>
                ) : null}
                <Button
                  onClick={onHold}
                  disabled={
                    isPending ||
                    !preview.ok ||
                    !simulatedPaymentsEnabled ||
                    partyInvalid ||
                    (guestsRequired && party == null) ||
                    (capacityCount != null && capacityCount > maxGuests)
                  }
                >
                  {isPending ? (
                    <>
                      <Loader2
                        className="mr-2 h-4 w-4 animate-spin"
                        aria-hidden
                      />
                      {t("holding")}
                    </>
                  ) : (
                    t("holdCta")
                  )}
                </Button>
              </CardContent>
            </Card>
          ) : null}

          {step === "pay" && hold ? (
            <Card>
              <CardHeader>
                <CardTitle>{t("payTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm rounded-md border border-dashed border-muted-foreground/40 bg-muted/40 px-3 py-2">
                  {t("payStubNotice")}
                </p>
                <p className="text-sm">
                  {paymentSnapshot?.paymentMode === "pay_at_park"
                    ? t("payAmountNow", {
                        total: formatMoney(
                          Number(paymentSnapshot.depositAmount ?? 0),
                        ),
                      })
                    : t("payAmount", {
                        total: formatMoney(Number(hold.total_price)),
                      })}
                </p>
                <PayAtParkNotice
                  terms={bookingTerms}
                  stayTotal={Number(hold.total_price)}
                  requestedMode={paymentChoice}
                  formatMoney={formatMoney}
                  depositAmount={paymentSnapshot?.depositAmount}
                  amountDueAtPark={paymentSnapshot?.amountDueAtPark}
                  paymentMode={paymentSnapshot?.paymentMode}
                />
                <BookingHoldCountdown
                  remainingMs={holdRemaining}
                  label={t("holdCountdownLabel")}
                  remainingLabel={t("holdCountdownRemaining")}
                  expiredLabel={t("holdCountdownExpired")}
                />
                {nowMs != null &&
                hold.hold_expires_at &&
                Number.isFinite(Date.parse(hold.hold_expires_at)) ? (
                  <p className="text-xs text-muted-foreground">
                    {t("holdExpires", {
                      when: formatCanadianDateTime(
                        locale,
                        new Date(hold.hold_expires_at),
                        { dateStyle: "medium", timeStyle: "short" },
                      ),
                    })}
                  </p>
                ) : null}
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  {paymentSnapshot?.paymentMode === "pay_at_park" &&
                  (paymentSnapshot.depositAmount ?? 0) === 0 ? (
                    <Button
                      onClick={onConfirmPayAtPark}
                      disabled={isPending || holdExpired}
                    >
                      {isPending ? (
                        <Loader2
                          className="mr-2 h-4 w-4 animate-spin"
                          aria-hidden
                        />
                      ) : null}
                      {t("confirmPayAtParkCta")}
                    </Button>
                  ) : (
                    <>
                  <Button
                    onClick={() => onPay(true)}
                    disabled={isPending || holdExpired}
                  >
                    {isPending ? (
                      <Loader2
                        className="mr-2 h-4 w-4 animate-spin"
                        aria-hidden
                      />
                    ) : null}
                    {paymentSnapshot?.paymentMode === "pay_at_park"
                      ? t("payDepositSuccessCta")
                      : t("paySuccessCta")}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => onPay(false)}
                    disabled={isPending || holdExpired}
                  >
                    {t("payFailureCta")}
                  </Button>
                    </>
                  )}
                  <Button
                    variant="ghost"
                    onClick={onChangeDates}
                    disabled={isPending}
                  >
                    {isPending ? (
                      <Loader2
                        className="mr-2 h-4 w-4 animate-spin"
                        aria-hidden
                      />
                    ) : null}
                    {t("changeDatesCta")}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}

          {step === "confirmed" && hold ? (
            <Card>
              <CardHeader>
                <CardTitle>{t("confirmedTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  {paymentSnapshot?.paymentMode === "pay_at_park" &&
                  Number(paymentSnapshot.depositAmount ?? 0) === 0
                    ? t("confirmedPayAtParkDescription")
                    : t("confirmedDescription")}
                </p>
                <p className="text-sm">
                  {t("confirmedTotal", {
                    total: formatMoney(Number(hold.total_price)),
                  })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild>
                    <Link href={routes.profileBookings()}>
                      {t("myBookingsCta")}
                    </Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link
                      href={routes.profileMessageCompose({
                        campgroundId,
                        bookingId: hold.id,
                      })}
                    >
                      {t("messageBookingCta")}
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>

        <aside className="order-2 min-w-0 lg:sticky lg:top-4">
          <BookingSummaryCard
            title={t("summaryTitle")}
            photoUrl={sitePhotoUrl}
            photoAlt={t("sitePhotoAlt", { name: siteName })}
            noPhotoLabel={t("siteNoPhoto")}
            campgroundName={campgroundName}
            siteName={siteName}
            capacityLabel={t("capacityValue", { count: maxGuests })}
            lines={summaryLines}
            childAgesSlot={childAgesSummary}
            petFeesSlot={petFeesSummary}
            estimate={
              canShowEstimate
                ? t("estimate", {
                    nights: preview.nights,
                    total: formatMoney(estimate),
                  })
                : null
            }
            holdTotal={
              hold != null && (step === "pay" || step === "confirmed")
                ? step === "confirmed"
                  ? t("confirmedTotal", {
                      total: formatMoney(Number(hold.total_price)),
                    })
                  : paymentSnapshot?.paymentMode === "pay_at_park"
                    ? t("payAmountNow", {
                        total: formatMoney(
                          Number(paymentSnapshot.depositAmount ?? 0),
                        ),
                      })
                    : t("payAmount", {
                        total: formatMoney(Number(hold.total_price)),
                      })
                : null
            }
          />
          <PaymentCurrencyNote listingCurrency={currency} />
        </aside>
      </div>
    </div>
  );
}
