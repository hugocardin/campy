/**
 * Booking confirmation email template (#207).
 * Pure rendering: party (adults, children with ages/bands, pets) and
 * matching price lines (base lodging, child-age fees, pet fees, total).
 * Locales: en, fr, and es. Unknown locales fall back in resolveLocale.
 */

export type EmailLocale = "en" | "fr" | "es";

const BOOKING_MAX_NIGHTS = 90;

type EmailLine =
  | { kind: "section"; label: string }
  | { kind: "row"; label: string; value: string };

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
  /** nightly stays omit this or pass "nightly". */
  stayType?: "nightly" | "seasonal";
  seasonName?: string | null;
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

function intlLocale(locale: EmailLocale): "en-CA" | "fr-CA" | "es-419" {
  if (locale === "fr") return "fr-CA";
  if (locale === "es") return "es-419";
  return "en-CA";
}

function pickLocale<T>(
  locale: EmailLocale,
  copy: { en: T; fr: T; es: T },
): T {
  return copy[locale];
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
  totalPrice: unknown;
  adultCount: unknown;
  childAges: unknown;
  guestCount: unknown;
  ageBandsSnapshot: unknown;
  pricingRulesSnapshot: unknown;
  petFeeSnapshot: unknown;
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
      childFees: null,
      petFees: null,
      total: null,
    };
  }

  const remainder = roundMoney(total - childFees - petFees);
  if (remainder >= 0) {
    return { lodging: remainder, childFees, petFees, total };
  }

  // Snapshot fees that exceed the charged total cannot be itemized without
  // breaking lodging + child + pet = total. Keep the charged total only.
  return { lodging: null, childFees: null, petFees: null, total };
}

function formatChildAge(age: number, locale: EmailLocale): string {
  if (age === 0) {
    return pickLocale(locale, {
      en: "under 1",
      fr: "moins de 1 an",
      es: "menos de 1 año",
    });
  }
  if (locale === "fr") return age === 1 ? "1 an" : `${age} ans`;
  if (locale === "es") return age === 1 ? "1 año" : `${age} años`;
  return age === 1 ? "1 year" : `${age} years`;
}

function formatChildrenValue(
  lines: readonly ConfirmationChildLine[],
  locale: EmailLocale,
): string {
  if (lines.length === 0) {
    return pickLocale(locale, { en: "None", fr: "Aucun", es: "Ninguno" });
  }
  return lines
    .map((line) => {
      const age = formatChildAge(line.age, locale);
      if (line.bandMin == null || line.bandMaxInclusive == null) return age;
      const band =
        line.bandMin === line.bandMaxInclusive
          ? pickLocale(locale, {
              en: `age ${line.bandMin}`,
              fr: `âge ${line.bandMin}`,
              es: `edad ${line.bandMin}`,
            })
          : pickLocale(locale, {
              en: `ages ${line.bandMin}–${line.bandMaxInclusive}`,
              fr: `âges ${line.bandMin}–${line.bandMaxInclusive}`,
              es: `edades ${line.bandMin}–${line.bandMaxInclusive}`,
            });
      return `${age} (${band})`;
    })
    .join(", ");
}

function formatAdultsValue(adults: number | null, locale: EmailLocale): string {
  if (adults == null) {
    return pickLocale(locale, {
      en: "Not recorded",
      fr: "Non indiqué",
      es: "No registrado",
    });
  }
  if (locale === "fr") return adults === 1 ? "1 adulte" : `${adults} adultes`;
  if (locale === "es") return adults === 1 ? "1 adulto" : `${adults} adultos`;
  return adults === 1 ? "1 adult" : `${adults} adults`;
}

function formatPetsValue(pets: number, locale: EmailLocale): string {
  if (pets <= 0) {
    return pickLocale(locale, { en: "None", fr: "Aucun", es: "Ninguno" });
  }
  if (locale === "fr") return pets === 1 ? "1 animal" : `${pets} animaux`;
  if (locale === "es") return pets === 1 ? "1 mascota" : `${pets} mascotas`;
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
  const greeting = input.guestName
    ? pickLocale(input.locale, {
        en: `Hi ${input.guestName},`,
        fr: `Bonjour ${input.guestName},`,
        es: `Hola ${input.guestName},`,
      })
    : pickLocale(input.locale, { en: "Hi,", fr: "Bonjour,", es: "Hola," });

  const subject = pickLocale(input.locale, {
    en: `Booking confirmed — ${input.parkName}`,
    fr: `Réservation confirmée — ${input.parkName}`,
    es: `Reserva confirmada — ${input.parkName}`,
  });

  const intro = pickLocale(input.locale, {
    en: "Your Campy booking is confirmed.",
    fr: "Votre réservation Campy est confirmée.",
    es: "Su reserva de Campy está confirmada.",
  });

  const seasonal = input.stayType === "seasonal";
  const labels = pickLocale(input.locale, {
    en: {
      park: "Park",
      site: "Site",
      location: "Location",
      stayType: "Stay type",
      stayTypeNightly: "Nightly stay",
      stayTypeSeasonal: "Seasonal stay",
      season: "Season",
      seasonDates: "Season dates",
      checkIn: seasonal ? "Season start" : "Check-in (first night)",
      lastNight: seasonal ? "Season end" : "Last night",
      checkOut: "Check-out (morning)",
      nights: seasonal ? "Season length" : "Nights",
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
    },
    fr: {
      park: "Camping",
      site: "Emplacement",
      location: "Lieu",
      stayType: "Type de séjour",
      stayTypeNightly: "Séjour à la nuit",
      stayTypeSeasonal: "Séjour saisonnier",
      season: "Saison",
      seasonDates: "Dates de la saison",
      checkIn: seasonal ? "Début de la saison" : "Arrivée (première nuit)",
      lastNight: seasonal ? "Fin de la saison" : "Dernière nuit",
      checkOut: "Départ (matin)",
      nights: seasonal ? "Durée de la saison" : "Nuits",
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
    },
    es: {
      park: "Camping",
      site: "Sitio",
      location: "Ubicación",
      stayType: "Tipo de estancia",
      stayTypeNightly: "Estancia por noche",
      stayTypeSeasonal: "Estancia de temporada",
      season: "Temporada",
      seasonDates: "Fechas de la temporada",
      checkIn: seasonal ? "Inicio de la temporada" : "Llegada (primera noche)",
      lastNight: seasonal ? "Fin de la temporada" : "Última noche",
      checkOut: "Salida (mañana)",
      nights: seasonal ? "Duración de la temporada" : "Noches",
      party: "Grupo",
      adults: "Adultos",
      children: "Niños",
      pets: "Mascotas",
      fees: "Desglose del precio",
      lodging: "Alojamiento base",
      childFees: "Cargos por edad de los niños",
      petFees: "Cargos por mascotas",
      total: "Total",
      ref: "Ref. de reserva",
      footer: "Gracias por reservar con Campy.",
    },
  });

  const party = resolveConfirmationParty({
    adultCount: input.adultCount,
    childAges: input.childAges,
    guestCount: input.guestCount,
    petCount: input.petCount,
  });
  const bands = parseConfirmationAgeBands(input.ageBandsSnapshot);
  const childLines = confirmationChildLines(party.childAges, bands);
  const fees = confirmationFeeBreakdown({
    nights: seasonal ? 0 : input.nights,
    totalPrice: input.totalPrice,
    adultCount: input.adultCount,
    childAges: input.childAges,
    guestCount: input.guestCount,
    ageBandsSnapshot: input.ageBandsSnapshot,
    pricingRulesSnapshot: input.pricingRulesSnapshot,
    petFeeSnapshot: seasonal
      ? { pet_fee_total: 0 }
      : input.petFeeSnapshot,
  });
  const currency = input.currency;
  const totalLabel =
    fees.total != null
      ? formatConfirmationMoney(fees.total, currency, input.locale)
      : String(input.totalPrice);

  const rows: EmailLine[] = [
    { kind: "row", label: labels.park, value: input.parkName },
    { kind: "row", label: labels.site, value: input.siteName },
  ];
  if (input.locationLine) {
    rows.push({ kind: "row", label: labels.location, value: input.locationLine });
  }
  rows.push({
    kind: "row",
    label: labels.stayType,
    value: seasonal ? labels.stayTypeSeasonal : labels.stayTypeNightly,
  });
  if (seasonal && input.seasonName) {
    rows.push({
      kind: "row",
      label: labels.season,
      value: input.seasonName,
    });
  }
  rows.push(
    {
      kind: "row",
      label: labels.checkIn,
      value: formatDay(input.checkIn, input.locale),
    },
    {
      kind: "row",
      label: labels.lastNight,
      value: formatDay(input.lastNight, input.locale),
    },
    {
      kind: "row",
      label: labels.checkOut,
      value: formatDay(input.checkOut, input.locale),
    },
    {
      kind: "row",
      label: labels.nights,
      value: seasonal
        ? `${formatDay(input.checkIn, input.locale)} – ${formatDay(input.lastNight, input.locale)}`
        : String(input.nights),
    },
    { kind: "section", label: labels.party },
    {
      kind: "row",
      label: labels.adults,
      value: formatAdultsValue(party.adults, input.locale),
    },
    {
      kind: "row",
      label: labels.children,
      value: formatChildrenValue(childLines, input.locale),
    },
    {
      kind: "row",
      label: labels.pets,
      value: formatPetsValue(party.pets, input.locale),
    },
    { kind: "section", label: labels.fees },
    {
      kind: "row",
      label: labels.lodging,
      value: moneyOrDash(fees.lodging, currency, input.locale),
    },
    {
      kind: "row",
      label: labels.childFees,
      value: moneyOrDash(fees.childFees, currency, input.locale),
    },
    {
      kind: "row",
      label: labels.petFees,
      value: moneyOrDash(fees.petFees, currency, input.locale),
    },
    { kind: "row", label: labels.total, value: totalLabel },
    { kind: "row", label: labels.ref, value: input.bookingId },
  );

  const htmlRows = rows
    .map((line) => {
      if (line.kind === "section") {
        return `<tr><td colspan="2" style="padding:12px 0 4px;font-weight:700">${escapeHtml(line.label)}</td></tr>`;
      }
      return `<tr><td style="padding:4px 12px 4px 0;color:#555;vertical-align:top">${escapeHtml(line.label)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(line.value)}</td></tr>`;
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
    ...rows.map((line) =>
      line.kind === "section" ? line.label : `${line.label}: ${line.value}`,
    ),
    "",
    labels.footer,
  ].join("\n");

  return { subject, html, text };
}
