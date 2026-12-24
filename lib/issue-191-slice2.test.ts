import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("issue 191 slice 2 surfaces", () => {
  it("adds email_on_new_message after the latest main migration", () => {
    const sql = readFileSync(
      join(root, "supabase/migrations/20261224060000_message_email_alerts.sql"),
      "utf8",
    );
    assert.match(sql, /email_on_new_message boolean/);
    assert.match(sql, /SET DEFAULT true/);
    assert.match(sql, /email_on_new_message/);
    assert.match(sql, /20261224050000_campground_timezone/);
    assert.match(
      sql,
      /'email_on_new_message'/,
    );
  });

  it("puts the toggle on profile edit and soft-fails mail after send", () => {
    const form = readFileSync(
      join(root, "components/profile/ProfileFormClient.tsx"),
      "utf8",
    );
    const actions = readFileSync(join(root, "app/actions/messages.ts"), "utf8");
    assert.match(form, /email_booking_updates/);
    const grid = readFileSync(
      join(root, "components/notifications/NotificationSettingsGrid.tsx"),
      "utf8",
    );
    assert.match(grid, /new_message|eventKey/);
    assert.match(actions, /notifyNewMessage/);
    assert.match(actions, /after\(async \(\) => \{/);
    assert.match(actions, /Mail errors never fail the stored message/);
    assert.match(actions, /senderUserId: user\.id/);
    assert.doesNotMatch(actions, /getLocale/);
    const notify = readFileSync(
      join(root, "lib/messaging/notify-new-message.ts"),
      "utf8",
    );
    assert.match(notify, /getSupabaseAdmin/);
    assert.match(notify, /sender_user_id/);
    assert.doesNotMatch(notify, /createClient/);
    const sql = readFileSync(
      join(root, "supabase/migrations/20261224060000_message_email_alerts.sql"),
      "utf8",
    );
    assert.match(sql, /skipped=no_recipients/);
    assert.doesNotMatch(sql, /email_pref_opt_out/);
  });

  it("keeps the preference copy in en and fr", () => {
    const en = JSON.parse(
      readFileSync(join(root, "messages/en/profile.json"), "utf8"),
    ) as {
      form: { emailOnNewMessageLabel: string; emailOnNewMessageHint: string };
    };
    const fr = JSON.parse(
      readFileSync(join(root, "messages/fr/profile.json"), "utf8"),
    ) as {
      form: { emailOnNewMessageLabel: string; emailOnNewMessageHint: string };
    };
    assert.notEqual(
      en.form.emailOnNewMessageLabel,
      fr.form.emailOnNewMessageLabel,
    );
    assert.notEqual(
      en.form.emailOnNewMessageHint,
      fr.form.emailOnNewMessageHint,
    );
    assert.match(en.form.emailOnNewMessageLabel, /new message/i);
    assert.match(fr.form.emailOnNewMessageLabel, /nouveau message/i);
  });
});
