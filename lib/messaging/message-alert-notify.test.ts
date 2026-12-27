import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isMissingEmailPrefColumn,
  resolveMessageAlertLocale,
  retryableResendStatus,
  selectMessageAlertRecipients,
  truncateMessagePreview,
  wantsMessageAlert,
  type MessageAlertRecipientSource,
} from "../../supabase/functions/send-message-alert/notify";

function source(
  overrides: Partial<MessageAlertRecipientSource> & { id: string },
): MessageAlertRecipientSource {
  return {
    email: `${overrides.id}@example.test`,
    fullName: "Pat",
    deletedAt: null,
    notificationPreferences: {},
    emailOnNewMessage: true,
    roleCode: "user",
    ...overrides,
  };
}

describe("wantsMessageAlert", () => {
  it("defaults missing to send and honors exact false", () => {
    assert.equal(wantsMessageAlert(null), true);
    assert.equal(wantsMessageAlert(undefined), true);
    assert.equal(wantsMessageAlert(true), true);
    assert.equal(wantsMessageAlert(false), false);
  });
});

describe("resolveMessageAlertLocale", () => {
  it("uses the recipient stored locale and otherwise defaults to en", () => {
    assert.equal(resolveMessageAlertLocale({ locale: "fr" }), "fr");
    assert.equal(resolveMessageAlertLocale({ email_locale: "fr-CA" }), "fr");
    assert.equal(resolveMessageAlertLocale({ locale: "es" }), "es");
    assert.equal(resolveMessageAlertLocale({ email_locale: "es-MX" }), "es");
    assert.equal(resolveMessageAlertLocale({}), "en");
    assert.equal(resolveMessageAlertLocale(null), "en");
    assert.equal(resolveMessageAlertLocale({ locale: "en" }, "fr"), "fr");
    assert.equal(resolveMessageAlertLocale(null, "es"), "es");
  });
});

describe("isMissingEmailPrefColumn", () => {
  it("requires a missing-column signal for email_on_new_message", () => {
    assert.equal(
      isMissingEmailPrefColumn({
        code: "PGRST204",
        message:
          "Could not find the 'email_on_new_message' column of 'profiles' in the schema cache",
      }),
      true,
    );
    assert.equal(
      isMissingEmailPrefColumn({
        code: "42703",
        message: "column profiles.email_on_new_message does not exist",
      }),
      true,
    );
  });

  it("does not fail open on unrelated errors that mention the column", () => {
    assert.equal(
      isMissingEmailPrefColumn({
        code: "42501",
        message: "permission denied for column email_on_new_message",
      }),
      false,
    );
    assert.equal(
      isMissingEmailPrefColumn({
        code: "PGRST204",
        message: "Could not find the 'email_booking_updates' column",
      }),
      false,
    );
  });
});

describe("retryableResendStatus", () => {
  it("retries 429 and 5xx, not other 4xx", () => {
    assert.equal(retryableResendStatus(429), true);
    assert.equal(retryableResendStatus(500), true);
    assert.equal(retryableResendStatus(400), false);
    assert.equal(retryableResendStatus(422), false);
    assert.equal(retryableResendStatus(403), false);
  });

  it("retries concurrent 409 conflicts only", () => {
    assert.equal(
      retryableResendStatus(409, "concurrent_idempotent_requests"),
      true,
    );
    assert.equal(retryableResendStatus(409, "invalid_idempotent_request"), false);
  });
});

describe("selectMessageAlertRecipients", () => {
  const guest = source({ id: "guest-1", roleCode: "user" });
  const owner = source({ id: "owner-1", roleCode: "owner" });
  const admin = source({ id: "admin-1", roleCode: "admin" });

  it("emails park managers when the guest sends", () => {
    const recipients = selectMessageAlertRecipients({
      senderUserId: guest.id,
      senderIsGuest: true,
      guest,
      owner,
      admins: [admin],
    });
    assert.deepEqual(
      recipients.map((row) => row.id).sort(),
      ["admin-1", "owner-1"],
    );
    assert.equal(recipients[0]?.inbox, "park");
    assert.equal(recipients[0]?.locale, "en");
  });

  it("emails the guest when a park manager sends", () => {
    const recipients = selectMessageAlertRecipients({
      senderUserId: owner.id,
      senderIsGuest: false,
      guest: source({
        id: "guest-1",
        notificationPreferences: { locale: "fr" },
      }),
      owner,
      admins: [admin],
    });
    assert.deepEqual(
      recipients.map((row) => row.id),
      ["guest-1"],
    );
    assert.equal(recipients[0]?.inbox, "guest");
    assert.equal(recipients[0]?.locale, "fr");
  });

  it("keeps legacy opt-outs for the channel check and skips deleted, sender, and unsendable rows", () => {
    const recipients = selectMessageAlertRecipients({
      senderUserId: guest.id,
      senderIsGuest: true,
      guest,
      owner: source({ id: "owner-1", emailOnNewMessage: false }),
      admins: [
        source({ id: "admin-1", deletedAt: "2026-12-01T00:00:00Z" }),
        source({ id: "admin-2", email: "gone@no-email.invalid" }),
        source({ id: guest.id, email: "guest-1@example.test" }),
      ],
    });
    assert.deepEqual(
      recipients.map((row) => row.id),
      ["owner-1"],
    );
    assert.equal(recipients[0]?.emailOnNewMessage, false);
  });
});

describe("truncateMessagePreview", () => {
  it("collapses whitespace and caps length", () => {
    assert.equal(truncateMessagePreview("  Hello   park  "), "Hello park");
    const long = "x".repeat(160);
    const preview = truncateMessagePreview(long);
    assert.equal(preview.endsWith("…"), true);
    assert.equal(preview.length <= 140, true);
  });
});
