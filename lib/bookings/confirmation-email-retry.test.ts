import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS,
  buildConfirmationEmailPersistPatch,
  confirmationEmailRetryDelayMs,
  isConfirmationEmailClaimFresh,
  isConfirmationEmailDue,
  isWithinConfirmationEmailRecency,
  selectConfirmationEmailRetryCandidates,
  type ConfirmationEmailRetryCandidate,
} from "./confirmation-email-retry";

function candidate(
  overrides: Partial<ConfirmationEmailRetryCandidate> = {},
): ConfirmationEmailRetryCandidate {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    updated_at: new Date().toISOString(),
    confirmation_email_attempt_count: 0,
    confirmation_email_last_error: null,
    confirmation_email_last_attempt_at: null,
    confirmation_email_claimed_at: null,
    confirmation_locale: "en-CA",
    ...overrides,
  };
}

describe("confirmation-email-retry policy", () => {
  it("does not burn attempts for resend_not_configured", () => {
    const patch = buildConfirmationEmailPersistPatch(2, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    }, "2026-12-02T05:00:00.000Z");
    assert.deepEqual(patch, {
      confirmation_email_last_attempt_at: "2026-12-02T05:00:00.000Z",
      confirmation_email_last_error: "resend_not_configured",
    });
    assert.ok(patch);
    assert.equal("confirmation_email_attempt_count" in patch, false);
  });

  it("increments attempt count for retryable Resend failures", () => {
    const patch = buildConfirmationEmailPersistPatch(1, {
      ok: false,
      error: "resend_failed",
      retryable: true,
    }, "2026-12-02T05:00:00.000Z");
    assert.equal(patch?.confirmation_email_attempt_count, 2);
    assert.equal(patch?.confirmation_email_last_error, "resend_failed");
  });

  it("caps attempts for terminal / non-retryable errors", () => {
    const noEmail = buildConfirmationEmailPersistPatch(0, {
      ok: true,
      skipped: "no_email",
    });
    assert.equal(
      noEmail?.confirmation_email_attempt_count,
      CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    );

    const conflict = buildConfirmationEmailPersistPatch(0, {
      ok: false,
      error: "resend_idempotency_conflict",
      retryable: false,
    });
    assert.equal(
      conflict?.confirmation_email_attempt_count,
      CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    );
  });

  it("clears last_error on successful send / already_sent", () => {
    const sent = buildConfirmationEmailPersistPatch(3, { ok: true });
    assert.equal(sent?.confirmation_email_last_error, null);
    assert.equal(sent?.confirmation_email_attempt_count, undefined);

    const again = buildConfirmationEmailPersistPatch(3, {
      ok: true,
      skipped: "already_sent",
    });
    assert.equal(again?.confirmation_email_last_error, null);
  });

  it("treats fresh claims as not due", () => {
    const now = Date.parse("2026-12-02T05:00:00.000Z");
    assert.equal(
      isConfirmationEmailClaimFresh(
        new Date(now - 60_000).toISOString(),
        now,
      ),
      true,
    );
    assert.equal(
      isConfirmationEmailDue(
        candidate({
          confirmation_email_claimed_at: new Date(now - 60_000).toISOString(),
        }),
        now,
      ),
      false,
    );
  });

  it("uses longer soft backoff while Resend is missing", () => {
    const now = Date.parse("2026-12-02T05:00:00.000Z");
    const recent = new Date(
      now - CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS + 60_000,
    ).toISOString();
    assert.equal(
      isConfirmationEmailDue(
        candidate({
          confirmation_email_last_error: "resend_not_configured",
          confirmation_email_last_attempt_at: recent,
        }),
        now,
      ),
      false,
    );
    const oldEnough = new Date(
      now - CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS - 1,
    ).toISOString();
    assert.equal(
      isConfirmationEmailDue(
        candidate({
          confirmation_email_last_error: "resend_not_configured",
          confirmation_email_last_attempt_at: oldEnough,
        }),
        now,
      ),
      true,
    );
  });

  it("respects attempt cap and recency window", () => {
    const now = Date.parse("2026-12-02T05:00:00.000Z");
    assert.equal(
      isConfirmationEmailDue(
        candidate({
          confirmation_email_attempt_count: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
        }),
        now,
      ),
      false,
    );
    assert.equal(
      isWithinConfirmationEmailRecency(
        new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString(),
        now,
        14,
      ),
      false,
    );
    assert.ok(confirmationEmailRetryDelayMs(0) > 0);
  });

  it("selects newest due candidates up to limit", () => {
    const now = Date.parse("2026-12-02T05:00:00.000Z");
    const rows = [
      candidate({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updated_at: new Date(now - 3_000).toISOString(),
      }),
      candidate({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        updated_at: new Date(now - 1_000).toISOString(),
      }),
      candidate({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        updated_at: new Date(now - 2_000).toISOString(),
        confirmation_email_attempt_count: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
      }),
    ];
    const selected = selectConfirmationEmailRetryCandidates(rows, {
      nowMs: now,
      limit: 1,
    });
    assert.equal(selected.length, 1);
    assert.equal(selected[0]?.id, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });
});
