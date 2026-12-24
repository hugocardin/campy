import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildMessageAlertInvokeBody,
  normalizeMessageAlertLocale,
} from "./message-alert-email";

describe("normalizeMessageAlertLocale", () => {
  it("keeps en / fr / es", () => {
    assert.equal(normalizeMessageAlertLocale("en"), "en");
    assert.equal(normalizeMessageAlertLocale("fr"), "fr");
    assert.equal(normalizeMessageAlertLocale("es"), "es");
  });

  it("defaults unknown to en", () => {
    assert.equal(normalizeMessageAlertLocale(undefined), "en");
    assert.equal(normalizeMessageAlertLocale("de"), "en");
  });
});

describe("buildMessageAlertInvokeBody", () => {
  it("shapes message_id + locale for the Edge Function", () => {
    assert.deepEqual(
      buildMessageAlertInvokeBody({
        messageId: "11111111-1111-4111-8111-111111111111",
        locale: "fr",
      }),
      {
        message_id: "11111111-1111-4111-8111-111111111111",
        locale: "fr",
      },
    );
  });

  it("omits locale when unknown", () => {
    assert.deepEqual(
      buildMessageAlertInvokeBody({
        messageId: "11111111-1111-4111-8111-111111111111",
        locale: null,
      }),
      { message_id: "11111111-1111-4111-8111-111111111111" },
    );
  });
});
