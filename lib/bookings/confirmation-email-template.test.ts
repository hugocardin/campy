import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingConfirmationEmail,
  confirmationFeeBreakdown,
  type BookingConfirmationEmailInput,
} from "../../supabase/functions/send-booking-confirmation/email";

const aliceBands = [
  {
    code: "infant",
    age_min: 0,
    age_max: 6,
    nightly_amount: 0,
    counts_toward_capacity: false,
    counts_toward_included: false,
  },
  {
    code: "child",
    age_min: 6,
    age_max: 16,
    nightly_amount: 8,
    counts_toward_capacity: true,
    counts_toward_included: true,
  },
];

function baseInput(
  overrides: Partial<BookingConfirmationEmailInput> = {},
): BookingConfirmationEmailInput {
  return {
    locale: "en",
    guestName: "Ada",
    parkName: "Alice Lake",
    siteName: "AL-1",
    locationLine: "Squamish, BC",
    checkIn: "2026-07-10",
    lastNight: "2026-07-11",
    checkOut: "2026-07-12",
    nights: 2,
    totalPrice: 56,
    currency: "CAD",
    bookingId: "11111111-1111-4111-8111-111111111111",
    adultCount: 2,
    childAges: [],
    guestCount: 2,
    petCount: 0,
    ageBandsSnapshot: aliceBands,
    pricingRulesSnapshot: {},
    petFeeSnapshot: {
      pet_fee_amount: 0,
      pet_fee_mode: "per_night",
      pet_fee_total: 0,
    },
    ...overrides,
  };
}

describe("confirmationFeeBreakdown", () => {
  it("charges lodging only when the stay has no children or pets", () => {
    assert.deepEqual(
      confirmationFeeBreakdown(baseInput()),
      { lodging: 56, childFees: 0, petFees: 0, total: 56 },
    );
  });

  it("splits child-age fees from lodging for a banded child", () => {
    // 2 nights × $28 lodging + 2 nights × $8 child = $72
    const fees = confirmationFeeBreakdown(
      baseInput({
        childAges: [8],
        guestCount: 3,
        totalPrice: 72,
      }),
    );
    assert.deepEqual(fees, {
      lodging: 56,
      childFees: 16,
      petFees: 0,
      total: 72,
    });
  });

  it("keeps an infant fee at zero and still lists the child", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        childAges: [3],
        guestCount: 3,
        totalPrice: 56,
      }),
    );
    assert.equal(fees.childFees, 0);
    assert.equal(fees.lodging, 56);
    assert.equal(fees.total, 56);
  });

  it("reads pet fees from the booking snapshot", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        petCount: 2,
        totalPrice: 76,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 20,
        },
      }),
    );
    assert.deepEqual(fees, {
      lodging: 56,
      childFees: 0,
      petFees: 20,
      total: 76,
    });
  });

  it("splits lodging, child-age fees, and pet fees together", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        childAges: [8],
        guestCount: 3,
        petCount: 1,
        totalPrice: 82,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 10,
        },
      }),
    );
    assert.deepEqual(fees, {
      lodging: 56,
      childFees: 16,
      petFees: 10,
      total: 82,
    });
  });

  it("does not charge a banded child who fills a leftover included slot", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        adultCount: 1,
        childAges: [8],
        guestCount: 2,
        pricingRulesSnapshot: { perPerson: { amount: 10, included: 2 } },
        totalPrice: 56,
      }),
    );
    assert.equal(fees.childFees, 0);
    assert.equal(fees.lodging, 56);
    assert.equal(fees.total, 56);
  });

  it("treats no-bands children as lodging rather than child-age fees", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        childAges: [8],
        guestCount: 3,
        ageBandsSnapshot: [],
        pricingRulesSnapshot: { perPerson: { amount: 10, included: 2 } },
        totalPrice: 76,
      }),
    );
    assert.equal(fees.childFees, 0);
    assert.equal(fees.lodging, 76);
    assert.equal(fees.petFees, 0);
  });

  it("keeps the charged total and drops split lines when fees exceed it", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        childAges: [8],
        guestCount: 3,
        totalPrice: 10,
      }),
    );
    assert.deepEqual(fees, {
      lodging: null,
      childFees: null,
      petFees: null,
      total: 10,
    });
  });

  it("returns unavailable fee lines when the total cannot be parsed", () => {
    const fees = confirmationFeeBreakdown(
      baseInput({
        totalPrice: "n/a",
      }),
    );
    assert.deepEqual(fees, {
      lodging: null,
      childFees: null,
      petFees: null,
      total: null,
    });
  });
});

describe("buildBookingConfirmationEmail", () => {
  it("lists adults and omits children and pets when the stay has none", () => {
    const email = buildBookingConfirmationEmail(baseInput());
    assert.match(email.subject, /Booking confirmed — Alice Lake/);
    assert.match(email.text, /Adults: 2 adults/);
    assert.match(email.text, /Children: None/);
    assert.match(email.text, /Pets: None/);
    assert.match(email.text, /Base lodging: \$56/);
    assert.match(email.text, /Child-age fees: \$0/);
    assert.match(email.text, /Pet fees: \$0/);
    assert.match(email.text, /Total: \$56/);
    assert.doesNotMatch(email.text, /ages /);
    assert.match(email.html, /Adults/);
    assert.match(email.html, /2 adults/);
  });

  it("lists children with ages and bands plus child-age fees", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        childAges: [3, 8],
        guestCount: 4,
        totalPrice: 72,
      }),
    );
    assert.match(
      email.text,
      /Children: 3 years \(ages 0–5\), 8 years \(ages 6–15\)/,
    );
    assert.match(email.text, /Child-age fees: \$16/);
    assert.match(email.text, /Base lodging: \$56/);
    assert.match(email.text, /Total: \$72/);
    assert.match(email.html, /3 years \(ages 0–5\)/);
    assert.match(email.html, /8 years \(ages 6–15\)/);
  });

  it("lists pets and pet fees when the stay includes pets", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        petCount: 1,
        totalPrice: 66,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 10,
        },
      }),
    );
    assert.match(email.text, /Pets: 1 pet/);
    assert.match(email.text, /Pet fees: \$10/);
    assert.match(email.text, /Children: None/);
    assert.match(email.text, /Total: \$66/);
  });

  it("lists children and pets together with matching fee lines", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        childAges: [8],
        guestCount: 3,
        petCount: 2,
        totalPrice: 92,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 20,
        },
      }),
    );
    assert.match(email.text, /Adults: 2 adults/);
    assert.match(email.text, /Children: 8 years \(ages 6–15\)/);
    assert.match(email.text, /Pets: 2 pets/);
    assert.match(email.text, /Base lodging: \$56/);
    assert.match(email.text, /Child-age fees: \$16/);
    assert.match(email.text, /Pet fees: \$20/);
    assert.match(email.text, /Total: \$92/);
  });

  it("renders Spanish party and fee copy", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        locale: "es",
        childAges: [0, 8],
        guestCount: 4,
        petCount: 1,
        totalPrice: 82,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 10,
        },
      }),
    );
    assert.match(email.subject, /Reserva confirmada — Alice Lake/);
    assert.match(email.text, /Adultos: 2 adultos/);
    assert.match(
      email.text,
      /Niños: menos de 1 año \(edades 0–5\), 8 años \(edades 6–15\)/,
    );
    assert.match(email.text, /Mascotas: 1 mascota/);
    assert.match(email.text, /Alojamiento base:/);
    assert.match(email.text, /Cargos por edad de los niños:/);
    assert.match(email.text, /Cargos por mascotas:/);
    assert.match(email.html, /lang="es"/);
    assert.doesNotMatch(email.text, /Adults:/);
    assert.doesNotMatch(email.text, /Child-age fees/);
    assert.match(email.text, /10 de julio de 2026/);
    assert.match(email.text, /CAD\s*82/);
  });

  it("renders French party and fee copy", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        locale: "fr",
        childAges: [0, 8],
        guestCount: 4,
        petCount: 1,
        totalPrice: 82,
        petFeeSnapshot: {
          pet_fee_amount: 5,
          pet_fee_mode: "per_night",
          pet_fee_total: 10,
        },
      }),
    );
    assert.match(email.subject, /Réservation confirmée — Alice Lake/);
    assert.match(email.text, /Adultes: 2 adultes/);
    assert.match(
      email.text,
      /Enfants: moins de 1 an \(âges 0–5\), 8 ans \(âges 6–15\)/,
    );
    assert.match(email.text, /Animaux: 1 animal/);
    assert.match(email.text, /Hébergement de base:/);
    assert.match(email.text, /Frais selon l’âge des enfants:/);
    assert.match(email.text, /Frais pour animaux:/);
    assert.match(email.html, /lang="fr"/);
    assert.doesNotMatch(email.text, /Adults:/);
    assert.doesNotMatch(email.text, /Child-age fees/);
  });

  it("escapes guest-controlled names in HTML", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({ guestName: `<script>alert(1)</script>` }),
    );
    assert.match(email.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(email.html, /<script>alert\(1\)<\/script>/);
  });

  it("keeps park and site names that match section labels as data rows", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        parkName: "Park",
        siteName: "Site",
      }),
    );
    assert.match(email.text, /^Park: Park$/m);
    assert.match(email.text, /^Site: Site$/m);
    assert.match(email.text, /^Party$/m);
    assert.doesNotMatch(email.text, /^Park$/m);
    assert.doesNotMatch(email.text, /^Site$/m);
    assert.match(email.html, />Park<\/td><td[^>]*>Park</);
    assert.match(email.html, />Site<\/td><td[^>]*>Site</);
  });

  it("keeps French park and site names that match section labels as data rows", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        locale: "fr",
        parkName: "Camping",
        siteName: "Emplacement",
      }),
    );
    assert.match(email.text, /^Camping: Camping$/m);
    assert.match(email.text, /^Emplacement: Emplacement$/m);
    assert.match(email.text, /^Groupe$/m);
  });

  it("renders unavailable fee lines without inventing zeros", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        totalPrice: "n/a",
      }),
    );
    assert.match(email.text, /Base lodging: —/);
    assert.match(email.text, /Child-age fees: —/);
    assert.match(email.text, /Pet fees: —/);
    assert.match(email.text, /Total: n\/a/);
  });

  it("renders a seasonal stay with season dates in en, fr, and es", () => {
    const seasonal = {
      stayType: "seasonal" as const,
      seasonName: "Summer 2027",
      checkIn: "2027-05-01",
      lastNight: "2027-09-30",
      checkOut: "2027-10-01",
      nights: 153,
      totalPrice: 2600,
    };
    const english = buildBookingConfirmationEmail(baseInput(seasonal));
    assert.match(english.text, /Stay type: Seasonal stay/);
    assert.match(english.text, /Season: Summer 2027/);
    assert.match(english.text, /Season start: May 1, 2027/);
    assert.match(english.text, /Season end: September 30, 2027/);
    assert.doesNotMatch(english.text, /Season length:/);
    assert.match(english.text, /Total: \$2,600/);

    const french = buildBookingConfirmationEmail(
      baseInput({ ...seasonal, locale: "fr" }),
    );
    assert.match(french.text, /Type de séjour: Séjour saisonnier/);
    assert.match(french.text, /Saison: Summer 2027/);
    assert.match(french.text, /Début de la saison:/);
    assert.match(french.text, /Fin de la saison:/);

    const spanish = buildBookingConfirmationEmail(
      baseInput({ ...seasonal, locale: "es" }),
    );
    assert.match(spanish.text, /Tipo de estancia: Estancia de temporada/);
    assert.match(spanish.text, /Temporada: Summer 2027/);
    assert.match(spanish.text, /Inicio de la temporada:/);
    assert.match(spanish.text, /Fin de la temporada:/);
  });

  it("renders a one-year age band as a single age", () => {
    const email = buildBookingConfirmationEmail(
      baseInput({
        childAges: [5],
        guestCount: 3,
        totalPrice: 72,
        ageBandsSnapshot: [
          {
            code: "five",
            age_min: 5,
            age_max: 6,
            nightly_amount: 8,
            counts_toward_capacity: true,
            counts_toward_included: true,
          },
        ],
      }),
    );
    assert.match(email.text, /Children: 5 years \(age 5\)/);
    assert.doesNotMatch(email.text, /ages 5–5/);

    const french = buildBookingConfirmationEmail(
      baseInput({
        locale: "fr",
        childAges: [5],
        guestCount: 3,
        totalPrice: 72,
        ageBandsSnapshot: [
          {
            code: "five",
            age_min: 5,
            age_max: 6,
            nightly_amount: 8,
            counts_toward_capacity: true,
            counts_toward_included: true,
          },
        ],
      }),
    );
    assert.match(french.text, /Enfants: 5 ans \(âge 5\)/);
    assert.doesNotMatch(french.text, /âges 5–5/);
  });
});
