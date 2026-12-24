import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyBlockedReason,
  applyWrote,
  csvMappingConfirmed,
  previewCanApply,
} from "./apply-gate";
import {
  dailyCapReached,
  resolveOwnerAssistantDailyCap,
} from "./limits";

describe("owner assistant preview and cap", () => {
  it("requires an explicit mapping confirmation before CSV preview", () => {
    assert.equal(csvMappingConfirmed(true), true);
    assert.equal(csvMappingConfirmed(false), false);
    assert.equal(csvMappingConfirmed("true"), false);
  });

  it("allows Apply only after a clean preview", () => {
    assert.equal(previewCanApply({ ok: true, conflicts: [], invalid: [] }), true);
    assert.equal(
      previewCanApply({
        ok: false,
        conflicts: [{ kind: "booking", status: "confirmed" }],
      }),
      false,
    );
    assert.equal(applyBlockedReason({ ok: false, conflicts: [{ kind: "booking" }] }), "conflicts");
    assert.equal(applyBlockedReason({ ok: false, invalid: [{ reason: "invalid_price" }] }), "invalid");
    assert.equal(applyBlockedReason(null), "missing_preview");
    assert.equal(applyWrote({ ok: false, conflicts: [{ kind: "booking" }] }), false);
    assert.equal(applyWrote({ ok: true, applied: true }), true);
  });

  it("enforces the owner daily message cap", () => {
    assert.equal(resolveOwnerAssistantDailyCap(undefined), 100);
    assert.equal(resolveOwnerAssistantDailyCap("25"), 25);
    assert.equal(resolveOwnerAssistantDailyCap("0"), 100);
    assert.equal(resolveOwnerAssistantDailyCap("900"), 500);
    assert.equal(dailyCapReached(99, 100), false);
    assert.equal(dailyCapReached(100, 100), true);
  });
});
