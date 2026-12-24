import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dailyCapReached,
  GUEST_ASSISTANT_DAILY_CAP_DEFAULT,
  GUEST_ASSISTANT_MODEL_DEFAULT,
  resolveGuestAssistantDailyCap,
  resolveGuestAssistantModel,
} from "./limits";

describe("guest assistant daily cap", () => {
  it("defaults to 30 messages per day", () => {
    assert.equal(GUEST_ASSISTANT_DAILY_CAP_DEFAULT, 30);
    assert.equal(resolveGuestAssistantDailyCap(undefined), 30);
    assert.equal(resolveGuestAssistantDailyCap(""), 30);
    assert.equal(resolveGuestAssistantDailyCap("nope"), 30);
    assert.equal(resolveGuestAssistantDailyCap("0"), 30);
  });

  it("accepts a positive integer override and clamps the max", () => {
    assert.equal(resolveGuestAssistantDailyCap("12"), 12);
    assert.equal(resolveGuestAssistantDailyCap("900"), 500);
  });

  it("treats used >= cap as reached", () => {
    assert.equal(dailyCapReached(29, 30), false);
    assert.equal(dailyCapReached(30, 30), true);
    assert.equal(dailyCapReached(31, 30), true);
  });

  it("defaults the guest model and accepts an env override", () => {
    assert.equal(
      resolveGuestAssistantModel(undefined),
      GUEST_ASSISTANT_MODEL_DEFAULT,
    );
    assert.equal(resolveGuestAssistantModel(" grok-4.7 "), "grok-4.7");
  });
});
