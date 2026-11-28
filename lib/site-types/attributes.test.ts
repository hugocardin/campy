import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isLodgingSiteTypeAttrs,
  lodgingCodeSet,
  siteTypeAllowsDrivewayAttrs,
  siteTypeLabel,
  siteTypeRequiresMaxRigLengthAttrs,
} from "./attributes";

describe("siteTypeLabel", () => {
  it("picks fr vs en by locale prefix", () => {
    const labels = { label_en: "Tent", label_fr: "Tente" };
    assert.equal(siteTypeLabel(labels, "en-CA"), "Tent");
    assert.equal(siteTypeLabel(labels, "fr-CA"), "Tente");
    assert.equal(siteTypeLabel(labels, "fr"), "Tente");
  });

  it("falls back across locales when primary is blank", () => {
    assert.equal(
      siteTypeLabel({ label_en: "Tent", label_fr: "  " }, "fr-CA"),
      "Tent",
    );
  });
});

describe("attribute helpers", () => {
  it("reads flags from attrs objects", () => {
    assert.equal(isLodgingSiteTypeAttrs({ is_lodging: true }), true);
    assert.equal(isLodgingSiteTypeAttrs({ is_lodging: false }), false);
    assert.equal(isLodgingSiteTypeAttrs(null), false);
    assert.equal(
      siteTypeRequiresMaxRigLengthAttrs({ requires_max_rig: true }),
      true,
    );
    assert.equal(siteTypeAllowsDrivewayAttrs({ allows_driveway: false }), false);
    assert.equal(siteTypeAllowsDrivewayAttrs(null), true);
  });

  it("builds lodging code sets", () => {
    const set = lodgingCodeSet([
      { code: "TENT", is_lodging: false },
      { code: "cabin", is_lodging: true },
    ]);
    assert.equal(set.has("CABIN"), true);
    assert.equal(set.has("TENT"), false);
  });
});
