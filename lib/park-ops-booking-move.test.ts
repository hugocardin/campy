import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isParkOpsBookingMovable,
  normalizeBookingMoveReason,
  parseBookingSiteMoveCandidate,
  parseBookingSiteMoveHistoryItem,
} from "./park-ops-booking-move";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migration = readFileSync(
  join(root, "supabase/migrations/20261224110000_park_ops_move_booking_site.sql"),
  "utf8",
);
const smoke = readFileSync(
  join(root, "supabase/tests/booking_site_move_smoke.sql"),
  "utf8",
);

describe("park-ops booking site move", () => {
  it("treats live holds and unfinished confirmed stays as movable", () => {
    assert.equal(
      isParkOpsBookingMovable(
        {
          status: "confirmed",
          holdExpiresAt: null,
          checkOut: "2026-12-26",
        },
        Date.parse("2026-12-24T12:00:00Z"),
        "2026-12-24",
      ),
      true,
    );
    assert.equal(
      isParkOpsBookingMovable(
        {
          status: "confirmed",
          holdExpiresAt: null,
          checkOut: "2026-12-24",
        },
        Date.parse("2026-12-24T12:00:00Z"),
        "2026-12-24",
      ),
      false,
    );
    assert.equal(
      isParkOpsBookingMovable(
        {
          status: "pending",
          holdExpiresAt: "2026-12-24T13:00:00Z",
          checkOut: "2026-12-26",
        },
        Date.parse("2026-12-24T12:00:00Z"),
        "2026-12-24",
      ),
      true,
    );
    assert.equal(
      isParkOpsBookingMovable(
        {
          status: "cancelled",
          holdExpiresAt: null,
          checkOut: "2026-12-26",
        },
        Date.parse("2026-12-24T12:00:00Z"),
        "2026-12-24",
      ),
      false,
    );
    assert.equal(
      isParkOpsBookingMovable(
        {
          status: "confirmed",
          stayType: "seasonal",
          holdExpiresAt: null,
          checkOut: "2026-12-26",
        },
        Date.parse("2026-12-24T12:00:00Z"),
        "2026-12-24",
      ),
      false,
    );
  });

  it("parses candidates, warnings, and audit rows", () => {
    const candidate = parseBookingSiteMoveCandidate({
      site_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      site_name: "A2",
      site_type_code: "TENT",
      max_rig_length: 25,
      electricity_amps: [15],
      max_guests: 2,
      quoted_price: "60.00",
      warnings: [
        { code: "rig_length", current_max: 40, target_max: 25 },
        { code: "amps", missing: [30, 50] },
        { code: "site_type", from_code: "RV", to_code: "TENT" },
        { code: "party_size", party: 4, max_guests: 2 },
      ],
    });
    assert.equal(candidate?.quotedPrice, 60);
    assert.equal(candidate?.warnings.length, 4);

    const futureWarning = parseBookingSiteMoveCandidate({
      site_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      site_name: "A2",
      site_type_code: "TENT",
      max_rig_length: 25,
      electricity_amps: [15],
      max_guests: 2,
      quoted_price: "60.00",
      warnings: [{ code: "future_rule" }],
    });
    assert.equal(futureWarning?.warnings[0]?.code, "unknown");

    const history = parseBookingSiteMoveHistoryItem({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      booking_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      from_site_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      from_site_name: "A1",
      to_site_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      to_site_name: "A2",
      actor_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      price_kept: true,
      old_total: 80,
      new_total: 80,
      reason: "shade",
      created_at: "2026-12-24T03:00:00Z",
    });
    assert.equal(history?.priceKept, true);
    assert.equal(history?.reason, "shade");
  });

  it("trims optional notes and rejects oversized notes", () => {
    assert.deepEqual(normalizeBookingMoveReason("  patio  "), {
      ok: true,
      reason: "patio",
    });
    assert.deepEqual(normalizeBookingMoveReason("   "), {
      ok: true,
      reason: null,
    });
    assert.equal(normalizeBookingMoveReason("x".repeat(501)).ok, false);
  });

  it("ships gated RPCs, warning override, and smoke coverage", () => {
    assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.booking_site_moves/);
    assert.match(migration, /list_booking_site_move_candidates/);
    assert.match(migration, /move_booking_site/);
    assert.match(migration, /can_manage_campground/);
    assert.match(migration, /_campy_lock_site_availability/);
    assert.doesNotMatch(migration, /send-booking-confirmation/);
    assert.match(smoke, /guest must not move a booking/);
    assert.match(smoke, /keep-price override move failed/);
    assert.match(smoke, /re-quote want 110/);
    assert.match(smoke, /audit row missing/);
    assert.match(smoke, /pending hold move did not keep status/);
    assert.match(smoke, /expired hold want not_movable/);
    assert.match(smoke, /ended stay want stay_ended/);
    assert.match(smoke, /expired overlapping hold was not cancelled/);
    assert.match(migration, /ON DELETE SET NULL/);
    assert.match(migration, /other_campground/);
  });
});
