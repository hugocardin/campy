import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("guest assistant chat route contract", () => {
  const source = readFileSync(
    join(root, "app/api/guest-assistant/chat/route.ts"),
    "utf8",
  );
  const session = readFileSync(
    join(root, "lib/guest-assistant/session.ts"),
    "utf8",
  );
  const execute = readFileSync(
    join(root, "lib/guest-assistant/execute.ts"),
    "utf8",
  );

  it("gates on the signed-in session and the daily cap", () => {
    assert.match(source, /requireGuestAssistant/);
    assert.match(source, /claim_guest_assistant_message/);
    assert.match(source, /record_guest_assistant_usage/);
    assert.match(source, /XAI_API_KEY/);
    assert.match(source, /xai_unconfigured/);
    assert.match(session, /createClient/);
    assert.match(session, /auth\.getUser/);
    assert.doesNotMatch(session, /admin_server|getSupabaseAdmin|service.role/i);
    assert.doesNotMatch(source, /admin_server|getSupabaseAdmin/);
  });

  it("wraps session-scoped search, quote, availability, and pending-hold RPCs", () => {
    assert.match(execute, /search_campgrounds/);
    assert.match(execute, /search_seasonal_campgrounds/);
    assert.match(execute, /quote_nightly_site/);
    assert.match(execute, /seasonal_site_is_available/);
    assert.match(execute, /list_guest_campground_seasonal/);
    assert.match(execute, /create_booking/);
    assert.match(execute, /create_seasonal_booking/);
    assert.doesNotMatch(execute, /simulate_booking_payment/);
    assert.doesNotMatch(source, /simulate_booking_payment/);
    assert.doesNotMatch(execute, /p_user_id/);
  });

  it("does not return raw cap-check errors to the guest", () => {
    assert.match(source, /cap_check_failed/);
    assert.doesNotMatch(source, /details:\s*claim\.error\.message/);
  });
});
