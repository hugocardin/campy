import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  campingSiteAttrsAllowed,
  formatGuestSiteTypesParam,
  guestSiteTypeOptionsFromCatalogAndSelection,
  normalizeGuestSiteTypes,
  parseGuestSiteTypes,
  siteTypesForStayKind,
} from "./guest-site-types";

const LODGING = new Set(["LODGING", "CABIN"]);

describe("parseGuestSiteTypes / format", () => {
  it("parses comma-separated codes case-insensitively", () => {
    assert.deepEqual(parseGuestSiteTypes("tent,RV,lodging"), [
      "LODGING",
      "RV",
      "TENT",
    ]);
    assert.deepEqual(parseGuestSiteTypes("rv_and_tent,bad code,1BAD"), [
      "RV_AND_TENT",
    ]);
    assert.deepEqual(parseGuestSiteTypes(""), []);
    assert.deepEqual(parseGuestSiteTypes(undefined), []);
  });

  it("stable-orders and dedupes", () => {
    assert.deepEqual(normalizeGuestSiteTypes(["LODGING", "TENT", "TENT", "RV"]), [
      "LODGING",
      "RV",
      "TENT",
    ]);
    assert.equal(formatGuestSiteTypesParam(["RV", "TENT"]), "rv,tent");
    assert.equal(formatGuestSiteTypesParam([]), undefined);
  });

  it("accepts custom well-formed codes", () => {
    assert.deepEqual(parseGuestSiteTypes("cabin,yurt"), ["CABIN", "YURT"]);
  });
});

describe("siteTypesForStayKind", () => {
  it("drops lodging types when stay=camping and camping when lodging", () => {
    assert.deepEqual(
      siteTypesForStayKind(["TENT", "LODGING", "RV"], "camping", LODGING),
      ["RV", "TENT"],
    );
    assert.deepEqual(
      siteTypesForStayKind(["TENT", "LODGING", "RV"], "lodging", LODGING),
      ["LODGING"],
    );
    assert.deepEqual(
      siteTypesForStayKind(["TENT", "LODGING"], undefined, LODGING),
      ["LODGING", "TENT"],
    );
  });

  it("leaves selection unchanged when lodging set unknown", () => {
    assert.deepEqual(
      siteTypesForStayKind(["TENT", "LODGING"], "camping"),
      ["LODGING", "TENT"],
    );
  });
});

describe("campingSiteAttrsAllowed", () => {
  it("hides rig/driveway for lodging stay or lodging-only fine types", () => {
    assert.equal(campingSiteAttrsAllowed(undefined, [], LODGING), true);
    assert.equal(campingSiteAttrsAllowed("camping", ["TENT"], LODGING), true);
    assert.equal(campingSiteAttrsAllowed("lodging", [], LODGING), false);
    assert.equal(
      campingSiteAttrsAllowed(undefined, ["LODGING"], LODGING),
      false,
    );
    assert.equal(
      campingSiteAttrsAllowed(undefined, ["TENT", "LODGING"], LODGING),
      true,
    );
    assert.equal(
      campingSiteAttrsAllowed(undefined, ["CABIN"], LODGING),
      false,
    );
  });
});

describe("guestSiteTypeOptionsFromCatalogAndSelection", () => {
  it("keeps guest_filterable catalog and merges stale URL codes", () => {
    const options = guestSiteTypeOptionsFromCatalogAndSelection(
      [
        {
          code: "TENT",
          is_lodging: false,
          label_en: "Tent",
          label_fr: "Tente",
          guest_filterable: true,
        },
        {
          code: "YURT",
          is_lodging: false,
          label_en: "Yurt",
          label_fr: "Yourte",
          guest_filterable: false,
        },
      ],
      ["YURT", "TENT"],
    );
    assert.deepEqual(
      options.map((o) => o.code),
      ["TENT", "YURT"],
    );
    assert.equal(options.find((o) => o.code === "TENT")?.guest_filterable, true);
    assert.equal(
      options.find((o) => o.code === "YURT")?.guest_filterable,
      false,
    );
  });

  it("preserves is_lodging from full catalog for non-filterable stale codes", () => {
    const options = guestSiteTypeOptionsFromCatalogAndSelection(
      [
        {
          code: "TENT",
          is_lodging: false,
          label_en: "Tent",
          label_fr: "Tente",
          guest_filterable: true,
        },
        {
          code: "CABIN",
          is_lodging: true,
          label_en: "Cabin",
          label_fr: "Chalet",
          guest_filterable: false,
        },
      ],
      ["CABIN"],
    );
    assert.equal(options.find((o) => o.code === "CABIN")?.is_lodging, true);
    assert.equal(options.find((o) => o.code === "CABIN")?.label_en, "Cabin");
  });
});

describe("normalizeGuestSiteTypes cap", () => {
  it("disables the filter when more than GUEST_SITE_TYPE_CODES_MAX codes", () => {
    const codes = Array.from({ length: 17 }, (_, i) => `TYPE${i}`);
    assert.deepEqual(normalizeGuestSiteTypes(codes), []);
  });
});
