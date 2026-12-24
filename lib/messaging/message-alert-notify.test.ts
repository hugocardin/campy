import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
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
      localeFallback: "en",
    });
    assert.deepEqual(
      recipients.map((row) => row.id).sort(),
      ["admin-1", "owner-1"],
    );
    assert.equal(recipients[0]?.inbox, "park");
  });

  it("emails the guest when a park manager sends", () => {
    const recipients = selectMessageAlertRecipients({
      senderUserId: owner.id,
      senderIsGuest: false,
      guest,
      owner,
      admins: [admin],
      localeFallback: "fr",
    });
    assert.deepEqual(
      recipients.map((row) => row.id),
      ["guest-1"],
    );
    assert.equal(recipients[0]?.inbox, "guest");
    assert.equal(recipients[0]?.locale, "fr");
  });

  it("skips opted-out, deleted, sender, and unsendable rows", () => {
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
      localeFallback: "en",
    });
    assert.deepEqual(recipients, []);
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
