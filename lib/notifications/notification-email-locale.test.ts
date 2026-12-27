import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localeForNotificationRecipient } from "../../supabase/functions/send-notification-email/email";

describe("localeForNotificationRecipient", () => {
  it("uses confirmation_locale for the booking guest when preferred_locale is unset", () => {
    assert.equal(
      localeForNotificationRecipient({
        preferredLocale: null,
        confirmationLocale: "es",
        notificationPreferences: { locale: "fr" },
      }),
      "es",
    );
  });

  it("keeps a staff recipient on their own prefs when confirmation_locale is omitted", () => {
    assert.equal(
      localeForNotificationRecipient({
        preferredLocale: null,
        confirmationLocale: null,
        notificationPreferences: { locale: "fr" },
      }),
      "fr",
    );
  });
});
