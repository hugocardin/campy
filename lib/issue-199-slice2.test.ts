import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PARK_OPS_TABS } from "./park-ops-nav";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("issue 199 slice 2 surfaces", () => {
  it("ships the dedicated pet fees page and live park-ops tabs", () => {
    assert.equal(
      existsSync(
        join(
          root,
          "app/[locale]/platformAdmin/campgrounds/[id]/pet-fees/page.tsx",
        ),
      ),
      true,
    );
    assert.equal(
      existsSync(
        join(
          root,
          "app/[locale]/platformAdmin/campgrounds/[id]/pet-fees/PetFeesClient.tsx",
        ),
      ),
      true,
    );

    const nav = readFileSync(
      join(root, "components/park-ops/ParkOpsNav.tsx"),
      "utf8",
    );
    assert.doesNotMatch(nav, /age-bands-tab/);
    assert.doesNotMatch(nav, /pet-fees-tab/);
    assert.match(nav, /campgroundAgeBands/);
    assert.match(nav, /campgroundPetFees/);
    assert.equal(PARK_OPS_TABS.includes("ageBands"), true);
    assert.equal(PARK_OPS_TABS.includes("petFees"), true);
  });

  it("moves pet fee fields off the generic campground form", () => {
    const form = readFileSync(
      join(root, "components/campground/CampgroundFormClient.tsx"),
      "utf8",
    );
    assert.doesNotMatch(form, /pet_fee_amount/);
    assert.doesNotMatch(form, /pet_fee_mode/);
    assert.match(form, /timezone/);
  });

  it("uses campgrounds.timezone on occupancy and drops TODO(#143)", () => {
    const occupancy = readFileSync(
      join(
        root,
        "app/[locale]/platformAdmin/campgrounds/[id]/occupancy/page.tsx",
      ),
      "utf8",
    );
    const helper = readFileSync(join(root, "lib/park-timezone.ts"), "utf8");
    assert.match(occupancy, /resolveParkTimeZone\(campground\.timezone\)/);
    assert.doesNotMatch(occupancy, /TODO\(#143\)/);
    assert.doesNotMatch(helper, /TODO\(#143\)/);
  });

  it("adds campgrounds.timezone after the latest main migrations", () => {
    const sql = readFileSync(
      join(root, "supabase/migrations/20261224050000_campground_timezone.sql"),
      "utf8",
    );
    assert.match(sql, /ADD COLUMN IF NOT EXISTS timezone text/);
    assert.match(sql, /America\/Toronto/);
    assert.match(sql, /campgrounds_timezone_chk/);
    assert.match(sql, /is_iana_timezone/);
    assert.match(sql, /c\.timezone/);
    assert.doesNotMatch(sql, /GRANT SELECT \(timezone\).*anon/);
  });

  it("keeps pet fees and timezone copy in en and fr", () => {
    const en = JSON.parse(
      readFileSync(join(root, "messages/en/campgrounds.json"), "utf8"),
    ) as {
      parkOps: { petFees: string };
      petFees: { saved: string };
      form: { timezoneLabel: string };
    };
    const fr = JSON.parse(
      readFileSync(join(root, "messages/fr/campgrounds.json"), "utf8"),
    ) as {
      parkOps: { petFees: string };
      petFees: { saved: string };
      form: { timezoneLabel: string };
    };
    assert.notEqual(en.parkOps.petFees, fr.parkOps.petFees);
    assert.notEqual(en.petFees.saved, fr.petFees.saved);
    assert.notEqual(en.form.timezoneLabel, fr.form.timezoneLabel);

    const enProfile = JSON.parse(
      readFileSync(join(root, "messages/en/profile.json"), "utf8"),
    ) as { ProfilePage: { navLink: string } };
    const frProfile = JSON.parse(
      readFileSync(join(root, "messages/fr/profile.json"), "utf8"),
    ) as { ProfilePage: { navLink: string } };
    assert.notEqual(enProfile.ProfilePage.navLink, frProfile.ProfilePage.navLink);
  });

  it("polishes profile, bookmarks, and bookings with the shared account shell", () => {
    for (const relative of [
      "app/[locale]/profile/page.tsx",
      "app/[locale]/profile/bookmarks/page.tsx",
      "app/[locale]/profile/bookings/page.tsx",
    ]) {
      const source = readFileSync(join(root, relative), "utf8");
      assert.match(source, /AccountPageShell/);
    }
    const bookings = readFileSync(
      join(root, "app/[locale]/profile/bookings/page.tsx"),
      "utf8",
    );
    assert.match(bookings, /MyBookingCard/);
  });
});
