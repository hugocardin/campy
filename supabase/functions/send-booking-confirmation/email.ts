/**
 * Booking confirmation email template (#207).
 * Pure rendering: party (adults, children with ages/bands, pets) and
 * matching price lines (base lodging, child-age fees, pet fees, total).
 * Locales: en and fr only.
 */

export type EmailLocale = "en" | "fr";

const GUEST_MAX_PRICE_CAP = 100_000;
const BOOKING_MAX_NIGHTS = 90;

export type ConfirmationAgeBand = {
  code: string;
  ageMin: number;
  ageMax: number;
  nightlyAmount: number;
  countsTowardIncluded: boolean;
};

export type ConfirmationFeeLine = {
  lodging: number | null;
  childFees: number | null;
  petFees: number | null;
  total: number | null;
};

export type ConfirmationChildLine = {
  age: number;
  bandMin: number | null;
  bandMaxInclusive: number | null;
};

export type BookingConfirmationEmailInput = {
  locale: EmailLocale;
  guestName: string | null;
  parkName: string;
  siteName: string;
  locationLine: string | null;
  checkIn: string;
  lastNight: string;
  checkOut: string;
  nights: number;
  totalPrice: number | string;
  currency: string;
  bookingId: string;
  adultCount: unknown;
  childAges: unknown;
  guestCount: unknown;
  petCount: unknown;
  ageBandsSnapshot: unknown;
  pricingRulesSnapshot: unknown;
  petFeeSnapshot: unknown;
  priceBaseSnapshot: unknown;
};

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asInt(value: unknown): number | undefined {
  const n = asFiniteNumber(value);
  if (n == null || !Number.isInteger(n)) return undefined;
  return n;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundToCents(value: number): number {
  return Math.round(value);
}

function intlLocale(locale: EmailLocale): "en-CA" | "fr-CA" {
  return locale === "fr" ? "fr-CA" : "en-CA";
}

export function formatConfirmationMoney(
  amount: number,
  currency: string,
  locale: EmailLocale,
): string {
  const code = /^[A-Z]{3}$/i.test(currency) ? currency.toUpperCase() : "CAD";
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "currency",
    currency: code,
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatDay(isoDate: string, locale: EmailLocale): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isChildAge(age: number): boolean {
  return Number.isInteger(age) && age >= 0 && age <= 17;
}

export function parseConfirmationChildAges(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const ages: number[] = [];
  for (const item of raw) {
    const n = asInt(item);
    if (n == null || !isChildAge(n)) continue;
    ages.push(n);
  }
  return ages;
}

export function parseConfirmationAgeBands(raw: unknown): ConfirmationAgeBand[] {
  if (!Array.isArray(raw)) return [];
  const bands: ConfirmationAgeBand[] = [];
  for (const item of raw) {
    if (item == null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const row = item as Record<string, unknown>;
    const ageMin = asInt(row.age_min);
    const ageMax = asInt(row.age_max);
    const nightly = asFiniteNumber(row.nightly_amount);
    if (
      ageMin == null ||
      ageMax == null ||
      ageMin < 0 ||
      ageMax <= ageMin ||
      nightly == null ||
      nightly < 0
    ) {
      continue;
    }
    bands.push({
      code: typeof row.code === "string" ? row.code : "",
      ageMin,
      ageMax,
      nightlyAmount: roundMoney(nightly),
      countsTowardIncluded: row.counts_toward_included !== false,
    });
  }
  return bands;
}

function ageBandForChild(
  bands: readonly ConfirmationAgeBand[],
  age: number,
): ConfirmationAgeBand | undefined {
  return bands.find((band) => age >= band.ageMin && age < band.ageMax);
}

function parsePerPersonRule(rules: unknown): { amount: number; included: number } {
  if (rules == null || typeof rules !== "object" || Array.isArray(rules)) {
    return { amount: 0, included: 0 };
  }
  const obj = rules as Record<string, unknown>;
  let fallbackIncluded: number | null = null;
  for (const key of ["perPerson", "per_person", "per-person"] as const) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const rule = raw as Record<string, unknown>;
    const amountRaw = asFiniteNumber(rule.amount);
    const includedRaw = asFiniteNumber(rule.included);
    let included = 0;
    if (includedRaw != null && includedRaw >= 0) {
      included = Math.min(20, Math.floor(includedRaw));
    }
    if (amountRaw != null && amountRaw > 0) {
      return { amount: amountRaw, included };
    }
    if (fallbackIncluded == null) {
      fallbackIncluded = included;
    }
  }
  return { amount: 0, included: fallbackIncluded ?? 0 };
}

function partyNightlyChildFees(
  pricingRules: unknown,
  adults: number,
  childAges: readonly number[],
  bands: readonly ConfirmationAgeBand[],
): number {
  if (bands.length === 0) return 0;

  const rule = parsePerPersonRule(pricingRules);
  let adultCount = adults;
  const includedRates: number[] = [];
  let childFees = 0;

  for (const age of childAges) {
    const band = ageBandForChild(bands, age);
    if (band == null) {
      adultCount += 1;
      continue;
    }
    if (band.countsTowardIncluded) {
      includedRates.push(band.nightlyAmount);
    } else {
      childFees += band.nightlyAmount;
    }
  }

  includedRates.sort((a, b) => b - a);
  let slots = Math.max(0, rule.included - adultCount);
  for (const rate of includedRates) {
    if (slots > 0) {
      slots -= 1;
      continue;
    }
    childFees += rate;
  }

  return roundMoney(childFees);
}

function parsePetFeeTotal(raw: unknown): number {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return 0;
  const total = asFiniteNumber((raw as Record<string, unknown>).pet_fee_total);
  if (total == null || total < 0) return 0;
  return roundMoney(total);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function pricingRulePositiveFinite(value: unknown): number | undefined {
  const n = asFiniteNumber(value);
  if (n == null || !(n > 0)) return undefined;
  return n;
}

function parseMmDd(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return month * 100 + day;
}

function isoDowUtc(isoDate: string): number {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
}

function nightMmDd(isoDate: string): number {
  return Number(isoDate.slice(5, 7)) * 100 + Number(isoDate.slice(8, 10));
}

function mmDdInRange(md: number, start: number, end: number): boolean {
  if (start <= end) return md >= start && md <= end;
  return md >= start || md <= end;
}

function applyAmountOrMultiplier(
  current: number,
  rule: { amount?: number; multiplier?: number },
): number | null {
  let nextCents: number;
  if (rule.amount != null) {
    nextCents = roundToCents(rule.amount * 100);
  } else if (rule.multiplier != null) {
    nextCents = roundToCents(roundToCents(current * 100) * rule.multiplier);
  } else {
    return null;
  }
  const next = nextCents / 100;
  if (!(next > 0) || next > GUEST_MAX_PRICE_CAP) return null;
  return next;
}

function lodgingNightly(
  base: number,
  pricingRules: unknown,
  nightIso: string,
): number {
  let price = roundMoney(base);
  if (!isPlainObject(pricingRules) || Object.keys(pricingRules).length === 0) {
    return price;
  }

  const seasonsRaw =
    pricingRules.seasons !== undefined && pricingRules.seasons !== null
      ? pricingRules.seasons
      : pricingRules.season;
  const seasons = Array.isArray(seasonsRaw)
    ? seasonsRaw
    : seasonsRaw != null
      ? [seasonsRaw]
      : [];
  const md = nightMmDd(nightIso);
  for (const item of seasons) {
    if (!isPlainObject(item)) continue;
    const start = parseMmDd(item.start);
    const end = parseMmDd(item.end);
    if (start == null || end == null) continue;
    if (!mmDdInRange(md, start, end)) continue;
    const amount = pricingRulePositiveFinite(item.amount);
    const multiplier = pricingRulePositiveFinite(item.multiplier);
    const applied = applyAmountOrMultiplier(price, {
      ...(amount != null ? { amount } : {}),
      ...(multiplier != null ? { multiplier } : {}),
    });
    if (applied != null) {
      price = applied;
      break;
    }
  }

  if (isPlainObject(pricingRules.weekend)) {
    const weekend = pricingRules.weekend;
    const amount = pricingRulePositiveFinite(weekend.amount);
    const multiplier = pricingRulePositiveFinite(weekend.multiplier);
    if (
      (amount != null || multiplier != null) &&
      (isoDowUtc(nightIso) === 5 || isoDowUtc(nightIso) === 6)
    ) {
      const applied = applyAmountOrMultiplier(price, {
        ...(amount != null ? { amount } : {}),
        ...(multiplier != null ? { multiplier } : {}),
      });
      if (applied != null) price = applied;
    }
  }

  return price;
}

function addUtcDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function lodgingStayTotal(
  base: number,
  pricingRules: unknown,
  checkIn: string,
  nights: number,
): number {
  let totalCents = 0;
  let cursor = checkIn.slice(0, 10);
  for (let i = 0; i < nights; i += 1) {
    totalCents += roundToCents(lodgingNightly(base, pricingRules, cursor) * 100);
    cursor = addUtcDays(cursor, 1);
  }
  return totalCents / 100;
}

export function resolveConfirmationParty(input: {
  adultCount: unknown;
  childAges: unknown;
  guestCount: unknown;
  petCount: unknown;
}): {
  adults: number | null;
  childAges: number[];
  pets: number;
} {
  const childAges = parseConfirmationChildAges(input.childAges);
  const adult = asInt(input.adultCount);
  const guests = asInt(input.guestCount);
  let adults: number | null = null;
  if (adult != null && adult >= 1) {
    adults = adult;
  } else if (guests != null && guests >= 1) {
    adults = Math.max(1, guests - childAges.length);
  }
  const petsRaw = asInt(input.petCount);
  const pets = petsRaw != null && petsRaw > 0 ? petsRaw : 0;
  return { adults, childAges, pets };
}

export function confirmationChildLines(
  childAges: readonly number[],
  bands: readonly ConfirmationAgeBand[],
): ConfirmationChildLine[] {
  return childAges.map((age) => {
    const band = ageBandForChild(bands, age);
    return {
      age,
      bandMin: band ? band.ageMin : null,
      bandMaxInclusive: band ? Math.max(band.ageMin, band.ageMax - 1) : null,
    };
  });
}

/**
 * Split a stored stay total into lodging, child-age fees, and pet fees.
 * Child-age fees use the booking-time band snapshot. Pet fees use
 * `pet_fee_snapshot.pet_fee_total`. Lodging is the remainder so the lines
 * add up to the charged total, including weekend/season pricing.
 */
export function confirmationFeeBreakdown(input: {
  nights: number;
  checkIn: string;
  totalPrice: unknown;
  adultCount: unknown;
  childAges: unknown;
  guestCount: unknown;
  ageBandsSnapshot: unknown;
  pricingRulesSnapshot: unknown;
  petFeeSnapshot: unknown;
  priceBaseSnapshot: unknown;
}): ConfirmationFeeLine {
  const totalRaw = asFiniteNumber(input.totalPrice);
  const total = totalRaw != null && totalRaw >= 0 ? roundMoney(totalRaw) : null;
  const nights =
    Number.isInteger(input.nights) &&
    input.nights >= 1 &&
    input.nights <= BOOKING_MAX_NIGHTS
      ? input.nights
      : 0;
  const party = resolveConfirmationParty({
    adultCount: input.adultCount,
    childAges: input.childAges,
    guestCount: input.guestCount,
    petCount: 0,
  });
  const bands = parseConfirmationAgeBands(input.ageBandsSnapshot);
  const petFees = parsePetFeeTotal(input.petFeeSnapshot);

  let childFees = 0;
  if (nights > 0 && party.adults != null) {
    childFees = roundMoney(
      partyNightlyChildFees(
        input.pricingRulesSnapshot,
        party.adults,
        party.childAges,
        bands,
      ) * nights,
    );
  }

  if (total == null) {
    return {
      lodging: null,
      childFees: childFees > 0 ? childFees : party.childAges.length > 0 ? 0 : null,
      petFees: petFees > 0 ? petFees : null,
      total: null,
    };
  }

  const remainder = roundMoney(total - childFees - petFees);
  if (remainder >= 0) {
    return { lodging: remainder, childFees, petFees, total };
  }

  const base = asFiniteNumber(input.priceBaseSnapshot);
  if (base != null && base >= 0 && nights > 0) {
    const siteLodging = lodgingStayTotal(
      base,
      input.pricingRulesSnapshot,
      input.checkIn,
      nights,
    );
    return {
      lodging: roundMoney(Math.max(0, siteLodging)),
      childFees,
      petFees,
      total,
    };
  }

  return { lodging: total, childFees: 0, petFees: 0, total };
}

function formatChildAge(age: number, locale: EmailLocale): string {
  const fr = locale === "fr";
  if (age === 0) return fr ? "moins de 1 an" : "under 1";
  if (fr) return age === 1 ? "1 an" : `${age} ans`;
  return age === 1 ? "1 year" : `${age} years`;
}

function formatChildrenValue(
  lines: readonly ConfirmationChildLine[],
  locale: EmailLocale,
): string {
  const fr = locale === "fr";
  if (lines.length === 0) return fr ? "Aucun" : "None";
  return lines
    .map((line) => {
      const age = formatChildAge(line.age, locale);
      if (line.bandMin == null || line.bandMaxInclusive == null) return age;
      const band = fr
        ? `âges ${line.bandMin}–${line.bandMaxInclusive}`
        : `ages ${line.bandMin}–${line.bandMaxInclusive}`;
      return `${age} (${band})`;
    })
    .join(", ");
}

function formatAdultsValue(adults: number | null, locale: EmailLocale): string {
  const fr = locale === "fr";
  if (adults == null) return fr ? "Non indiqué" : "Not recorded";
  if (fr) return adults === 1 ? "1 adulte" : `${adults} adultes`;
  return adults === 1 ? "1 adult" : `${adults} adults`;
}

function formatPetsValue(pets: number, locale: EmailLocale): string {
  const fr = locale === "fr";
  if (pets <= 0) return fr ? "Aucun" : "None";
  if (fr) return pets === 1 ? "1 animal" : `${pets} animaux`;
  return pets === 1 ? "1 pet" : `${pets} pets`;
}

function moneyOrDash(
  amount: number | null,
  currency: string,
  locale: EmailLocale,
): string {
  if (amount == null) return "—";
  return formatConfirmationMoney(amount, currency, locale);
}

export function buildBookingConfirmationEmail(
  input: BookingConfirmationEmailInput,
): { subject: string; html: string; text: string } {
  const fr = input.locale === "fr";
  const greeting = input.guestName
    ? fr
      ? `Bonjour ${input.guestName},`
      : `Hi ${input.guestName},`
    : fr
      ? "Bonjour,"
      : "Hi,";

  const subject = fr
    ? `Réservation confirmée — ${input.parkName}`
    : `Booking confirmed — ${input.parkName}`;

  const intro = fr
    ? "Votre réservation Campy est confirmée."
    : "Your Campy booking is confirmed.";

  const labels = fr
    ? {
        park: "Camping",
        site: "Emplacement",
        location: "Lieu",
        checkIn: "Arrivée (première nuit)",
        lastNight: "Dernière nuit",
        checkOut: "Départ (matin)",
        nights: "Nuits",
        party: "Groupe",
        adults: "Adultes",
        children: "Enfants",
        pets: "Animaux",
        fees: "Détail du prix",
        lodging: "Hébergement de base",
        childFees: "Frais selon l’âge des enfants",
        petFees: "Frais pour animaux",
        total: "Total",
        ref: "Réf. réservation",
        footer: "Merci d’avoir réservé avec Campy.",
      }
    : {
        park: "Park",
        site: "Site",
        location: "Location",
        checkIn: "Check-in (first night)",
        lastNight: "Last night",
        checkOut: "Check-out (morning)",
        nights: "Nights",
        party: "Party",
        adults: "Adults",
        children: "Children",
        pets: "Pets",
        fees: "Price breakdown",
        lodging: "Base lodging",
        childFees: "Child-age fees",
        petFees: "Pet fees",
        total: "Total",
        ref: "Booking ref",
        footer: "Thanks for booking with Campy.",
      };

  const party = resolveConfirmationParty({
    adultCount: input.adultCount,
    childAges: input.childAges,
    guestCount: input.guestCount,
    petCount: input.petCount,
  });
  const bands = parseConfirmationAgeBands(input.ageBandsSnapshot);
  const childLines = confirmationChildLines(party.childAges, bands);
  const fees = confirmationFeeBreakdown({
    nights: input.nights,
    checkIn: input.checkIn,
    totalPrice: input.totalPrice,
    adultCount: input.adultCount,
    childAges: input.childAges,
    guestCount: input.guestCount,
    ageBandsSnapshot: input.ageBandsSnapshot,
    pricingRulesSnapshot: input.pricingRulesSnapshot,
    petFeeSnapshot: input.petFeeSnapshot,
    priceBaseSnapshot: input.priceBaseSnapshot,
  });
  const currency = input.currency;
  const totalLabel =
    fees.total != null
      ? formatConfirmationMoney(fees.total, currency, input.locale)
      : String(input.totalPrice);

  const rows: Array<[string, string]> = [
    [labels.park, input.parkName],
    [labels.site, input.siteName],
  ];
  if (input.locationLine) {
    rows.push([labels.location, input.locationLine]);
  }
  rows.push(
    [labels.checkIn, formatDay(input.checkIn, input.locale)],
    [labels.lastNight, formatDay(input.lastNight, input.locale)],
    [labels.checkOut, formatDay(input.checkOut, input.locale)],
    [labels.nights, String(input.nights)],
    [labels.party, labels.party],
    [labels.adults, formatAdultsValue(party.adults, input.locale)],
    [labels.children, formatChildrenValue(childLines, input.locale)],
    [labels.pets, formatPetsValue(party.pets, input.locale)],
    [labels.fees, labels.fees],
    [labels.lodging, moneyOrDash(fees.lodging, currency, input.locale)],
    [labels.childFees, moneyOrDash(fees.childFees ?? 0, currency, input.locale)],
    [labels.petFees, moneyOrDash(fees.petFees ?? 0, currency, input.locale)],
    [labels.total, totalLabel],
    [labels.ref, input.bookingId],
  );

  const htmlRows = rows
    .map(([k, v]) => {
      if (k === labels.party || k === labels.fees) {
        return `<tr><td colspan="2" style="padding:12px 0 4px;font-weight:700">${escapeHtml(k)}</td></tr>`;
      }
      return `<tr><td style="padding:4px 12px 4px 0;color:#555;vertical-align:top">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(v)}</td></tr>`;
    })
    .join("");

  const html = `<!DOCTYPE html>
<html lang="${input.locale}">
<body style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#111;max-width:560px;margin:0 auto;padding:24px">
  <p>${escapeHtml(greeting)}</p>
  <p>${escapeHtml(intro)}</p>
  <table style="border-collapse:collapse;margin:16px 0">${htmlRows}</table>
  <p style="color:#555">${escapeHtml(labels.footer)}</p>
</body>
</html>`;

  const text = [
    greeting,
    "",
    intro,
    "",
    ...rows.map(([k, v]) => (k === v ? k : `${k}: ${v}`)),
    "",
    labels.footer,
  ].join("\n");

  return { subject, html, text };
}
