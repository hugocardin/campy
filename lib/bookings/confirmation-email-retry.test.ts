import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS,
  buildConfirmationEmailPersistPatch,
  confirmationEmailRetryDelayMs,
  isConfirmationEmailClaimFresh,
  isConfirmationEmailDue,
  isConfirmationEmailStayOpen,
  isWithinConfirmationEmailRecency,
  resolveConfirmationEmailOutcomeMode,
  selectConfirmationEmailRetryCandidates,
  type ConfirmationEmailRetryCandidate,
} from "./confirmation-email-retry";

function candidate(
  overrides: Partial<ConfirmationEmailRetryCandidate> = {},
): ConfirmationEmailRetryCandidate {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    updated_at: new Date().toISOString(),
    check_out: "2099-01-01",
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
    const patch = buildConfirmationEmailPersistPatch(
      {
        ok: false,
        error: "resend_not_configured",
        retryable: true,
      },
      "2026-12-02T05:00:00.000Z",
    );
    assert.equal(resolveConfirmationEmailOutcomeMode({
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    }), "soft");
    assert.deepEqual(patch, {
      confirmation_email_last_attempt_at: "2026-12-02T05:00:00.000Z",
      confirmation_email_last_error: "resend_not_configured",
    });
    assert.equal("confirmation_email_attempt_count" in patch, false);
  });

  it("marks counted failures for atomic SQL increment", () => {
    const patch = buildConfirmationEmailPersistPatch({
      ok: false,
      error: "resend_failed",
      retryable: true,
    }, "2026-12-02T05:00:00.000Z");
    assert.equal(resolveConfirmationEmailOutcomeMode({
      ok: false,
      error: "resend_failed",
      retryable: true,
    }), "counted");
    assert.equal(patch.atomicIncrement, true);
    assert.equal(patch.confirmation_email_last_error, "resend_failed");
  });

  it("caps attempts for terminal / non-retryable errors", () => {
    const noEmail = buildConfirmationEmailPersistPatch({
      ok: true,
      skipped: "no_email",
    });
    assert.equal(
      noEmail.confirmation_email_attempt_count,
      CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    );

    assert.equal(
      resolveConfirmationEmailOutcomeMode({
        ok: true,
        skipped: "email_pref_opt_out",
      }),
      "terminal",
    );
    const optedOut = buildConfirmationEmailPersistPatch({
      ok: true,
      skipped: "email_pref_opt_out",
    });
    assert.equal(
      optedOut.confirmation_email_attempt_count,
      CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    );

    const conflict = buildConfirmationEmailPersistPatch({
      ok: false,
      error: "resend_idempotency_conflict",
      retryable: false,
    });
    assert.equal(
      conflict.confirmation_email_attempt_count,
      CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    );
    assert.equal(
      resolveConfirmationEmailOutcomeMode({
        ok: false,
        error: "resend_idempotency_conflict",
        retryable: false,
      }),
      "terminal",
    );
  });

  it("treats retryable resend_idempotency_conflict as counted, not terminal", () => {
    assert.equal(
      resolveConfirmationEmailOutcomeMode({
        ok: false,
        error: "resend_idempotency_conflict",
        retryable: true,
      }),
      "counted",
    );
  });

  it("clears last_error on successful send / already_sent (allowWhenSent)", () => {
    const sent = buildConfirmationEmailPersistPatch({ ok: true });
    assert.equal(sent.confirmation_email_last_error, null);
    assert.equal(sent.allowWhenSent, true);

    const again = buildConfirmationEmailPersistPatch({
      ok: true,
      skipped: "already_sent",
    });
    assert.equal(again.confirmation_email_last_error, null);
    assert.equal(again.allowWhenSent, true);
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

  it("respects attempt cap, recency, and stay-open window", () => {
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
    assert.equal(isConfirmationEmailStayOpen("2026-12-01", now), false);
    assert.equal(isConfirmationEmailStayOpen("2026-12-02", now), true);
    assert.ok(confirmationEmailRetryDelayMs(0) > 0);
  });

  it("selects oldest-attempt due candidates up to limit (avoids starvation)", () => {
    const now = Date.parse("2026-12-02T05:00:00.000Z");
    const rows = [
      candidate({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updated_at: new Date(now - 1_000).toISOString(),
        confirmation_email_last_attempt_at: new Date(now - 60_000).toISOString(),
      }),
      candidate({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        updated_at: new Date(now - 3_000).toISOString(),
        confirmation_email_last_attempt_at: null,
      }),
      candidate({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        updated_at: new Date(now - 2_000).toISOString(),
        check_out: "2020-01-01",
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
