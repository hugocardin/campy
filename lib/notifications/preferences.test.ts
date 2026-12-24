import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNotificationSettingsGrid,
  resolveDeliveryChannels,
} from "./preferences";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEventDefinition,
} from "./registry";
import { renderNotificationCopy } from "./render";

describe("notification delivery channels", () => {
  it("covers in-app only, email only, both, and off", () => {
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_booking",
        preference: { inApp: true, email: false },
      }),
      { inApp: true, email: false },
    );
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_booking",
        preference: { inApp: false, email: true },
      }),
      { inApp: false, email: true },
    );
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_booking",
        preference: { inApp: true, email: true },
      }),
      { inApp: true, email: true },
    );
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_booking",
        preference: { inApp: false, email: false },
      }),
      { inApp: false, email: false },
    );
  });

  it("defaults every channel on when the user has no saved choice", () => {
    assert.deepEqual(resolveDeliveryChannels({ eventKey: "new_message" }), {
      inApp: true,
      email: true,
    });
  });

  it("lets a new_message email default of off win unless the legacy flag is false", () => {
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_message",
        settings: { defaultEmail: false },
        legacyEmailOnNewMessage: true,
      }),
      { inApp: true, email: false },
    );
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "new_message",
        settings: { defaultEmail: true },
        legacyEmailOnNewMessage: false,
      }),
      { inApp: true, email: false },
    );
  });

  it("always sends both channels for critical events", () => {
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "park_cancelled_booking",
        preference: { inApp: false, email: false },
      }),
      { inApp: true, email: true },
    );
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "booking_moved_site",
        preference: { inApp: false, email: false },
      }),
      { inApp: true, email: true },
    );
  });

  it("sends nothing when the event is disabled", () => {
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "park_cancelled_booking",
        settings: { enabled: false, critical: true },
      }),
      { inApp: false, email: false },
    );
  });

  it("follows user preferences after critical is turned off", () => {
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "booking_moved_site",
        settings: { critical: false },
        preference: { inApp: false, email: true },
      }),
      { inApp: false, email: true },
    );
  });
});

describe("notification settings grid", () => {
  it("shows guest events for a guest and owner events for an owner", () => {
    const guest = buildNotificationSettingsGrid({ role: "user" }).map(
      (row) => row.key,
    );
    assert.deepEqual(guest, [
      "park_cancelled_booking",
      "booking_moved_site",
      "new_message",
    ]);
    const owner = buildNotificationSettingsGrid({ role: "owner" }).map(
      (row) => row.key,
    );
    assert.ok(owner.includes("new_booking"));
    assert.ok(owner.includes("guest_cancelled_booking"));
    assert.ok(owner.includes("park_cancelled_booking"));
  });

  it("locks critical toggles on", () => {
    const rows = buildNotificationSettingsGrid({
      role: "user",
      preferences: {
        park_cancelled_booking: { inApp: false, email: false },
      },
    });
    const cancelled = rows.find((row) => row.key === "park_cancelled_booking");
    assert.equal(cancelled?.locked, true);
    assert.equal(cancelled?.inApp, true);
    assert.equal(cancelled?.email, true);
  });

  it("adds a sample event type with no other changes", () => {
    const sample: NotificationEventDefinition = {
      key: "sample_review_reply",
      roles: ["user", "owner", "admin", "platform_admin"],
      critical: false,
      defaultInApp: true,
      defaultEmail: true,
      copyKey: "sampleReviewReply",
    };
    const registry = [...NOTIFICATION_EVENT_TYPES, sample];
    const optional = buildNotificationSettingsGrid({
      role: "user",
      registry,
      preferences: {
        sample_review_reply: { inApp: false, email: true },
      },
    });
    const row = optional.find((item) => item.key === "sample_review_reply");
    assert.ok(row);
    assert.equal(row?.locked, false);
    assert.equal(row?.inApp, false);
    assert.equal(row?.email, true);
    assert.deepEqual(
      resolveDeliveryChannels({
        eventKey: "sample_review_reply",
        registry,
        preference: { inApp: false, email: true },
      }),
      { inApp: false, email: true },
    );

    const criticalSample = { ...sample, critical: true };
    const locked = buildNotificationSettingsGrid({
      role: "user",
      registry: [...NOTIFICATION_EVENT_TYPES, criticalSample],
      preferences: {
        sample_review_reply: { inApp: false, email: false },
      },
    }).find((item) => item.key === "sample_review_reply");
    assert.equal(locked?.locked, true);
    assert.equal(locked?.inApp, true);
    assert.equal(locked?.email, true);
  });
});

describe("notification copy", () => {
  it("renders park cancellation with the reason in en, fr, and es", () => {
    const payload = { parkName: "Cedar Lake", reason: "Flooded site" };
    const en = renderNotificationCopy({
      eventKey: "park_cancelled_booking",
      locale: "en",
      payload,
    });
    const fr = renderNotificationCopy({
      eventKey: "park_cancelled_booking",
      locale: "fr",
      payload,
    });
    const es = renderNotificationCopy({
      eventKey: "park_cancelled_booking",
      locale: "es",
      payload,
    });
    assert.match(en.body, /Flooded site/);
    assert.match(fr.body, /Flooded site/);
    assert.match(es.body, /Flooded site/);
    assert.notEqual(en.title, fr.title);
    assert.notEqual(en.title, es.title);
  });
});
