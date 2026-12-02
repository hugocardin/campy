import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PostgrestError } from "@supabase/supabase-js";
import { executeConfirmationEmailRetrySweep } from "./confirmation-email-retry-run";

describe("executeConfirmationEmailRetrySweep", () => {
  it("returns query_error without invoking send", async () => {
    let sent = 0;
    const result = await executeConfirmationEmailRetrySweep({
      listCandidates: async () => ({
        kind: "query_error",
        error: new PostgrestError({
          message: "db down",
          details: "",
          hint: "",
          code: "57P01",
        }),
      }),
      send: async () => {
        sent += 1;
        return { ok: true, bookingId: "x" };
      },
    });
    assert.equal(result.kind, "query_error");
    assert.equal(sent, 0);
  });

  it("counts softFailed for resend_not_configured without failing the run", async () => {
    const bookingId = "33333333-3333-4333-8333-333333333333";
    const result = await executeConfirmationEmailRetrySweep({
      nowMs: Date.parse("2026-12-02T05:00:00.000Z"),
      listCandidates: async () => ({
        kind: "ok",
        scanned: 1,
        capped: 0,
        rows: [
          {
            id: bookingId,
            updated_at: "2026-12-02T04:00:00.000Z",
            check_out: "2099-01-01",
            confirmation_email_attempt_count: 0,
            confirmation_email_last_error: null,
            confirmation_email_last_attempt_at: null,
            confirmation_email_claimed_at: null,
            confirmation_locale: "fr-CA",
          },
        ],
      }),
      send: async (input) => {
        assert.equal(input.bookingId, bookingId);
        assert.equal(input.locale, "fr-CA");
        return {
          ok: false,
          error: "resend_not_configured",
          bookingId,
          retryable: true,
          status: 503,
        };
      },
    });

    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.selected, 1);
      assert.equal(result.sent, 0);
      assert.equal(result.softFailed, 1);
      assert.equal(result.failed, 0);
      assert.equal(result.deferred, 0);
    }
  });

  it("defers remaining rows when the wall-clock deadline is hit", async () => {
    const result = await executeConfirmationEmailRetrySweep({
      nowMs: Date.parse("2026-12-02T05:00:00.000Z"),
      deadlineMs: 0,
      listCandidates: async () => ({
        kind: "ok",
        scanned: 2,
        capped: 3,
        rows: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            updated_at: "2026-12-02T04:30:00.000Z",
            check_out: "2099-01-01",
            confirmation_email_attempt_count: 0,
            confirmation_email_last_error: null,
            confirmation_email_last_attempt_at: null,
            confirmation_email_claimed_at: null,
            confirmation_locale: null,
          },
          {
            id: "55555555-5555-4555-8555-555555555555",
            updated_at: "2026-12-02T04:20:00.000Z",
            check_out: "2099-01-01",
            confirmation_email_attempt_count: 1,
            confirmation_email_last_error: "resend_failed",
            confirmation_email_last_attempt_at: "2026-12-01T01:00:00.000Z",
            confirmation_email_claimed_at: null,
            confirmation_locale: "en-CA",
          },
        ],
      }),
      send: async () => {
        throw new Error("should not send when already past deadline");
      },
    });

    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.deferred, 2);
      assert.equal(result.sent, 0);
      assert.equal(result.capped, 3);
    }
  });

  it("counts sent and skipped", async () => {
    const result = await executeConfirmationEmailRetrySweep({
      nowMs: Date.parse("2026-12-02T05:00:00.000Z"),
      listCandidates: async () => ({
        kind: "ok",
        scanned: 2,
        capped: 0,
        rows: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            updated_at: "2026-12-02T04:30:00.000Z",
            check_out: "2099-01-01",
            confirmation_email_attempt_count: 0,
            confirmation_email_last_error: null,
            confirmation_email_last_attempt_at: null,
            confirmation_email_claimed_at: null,
            confirmation_locale: null,
          },
          {
            id: "55555555-5555-4555-8555-555555555555",
            updated_at: "2026-12-02T04:20:00.000Z",
            check_out: "2099-01-01",
            confirmation_email_attempt_count: 1,
            confirmation_email_last_error: "resend_failed",
            confirmation_email_last_attempt_at: "2026-12-01T01:00:00.000Z",
            confirmation_email_claimed_at: null,
            confirmation_locale: "en-CA",
          },
        ],
      }),
      send: async (input) => {
        if (input.bookingId.startsWith("4444")) {
          return { ok: true, bookingId: input.bookingId };
        }
        return {
          ok: true,
          bookingId: input.bookingId,
          skipped: "already_sent",
        };
      },
    });

    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.sent, 1);
      assert.equal(result.skipped, 1);
      assert.equal(result.softFailed, 0);
    }
  });
});
