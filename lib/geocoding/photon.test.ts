import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPhotonSearchUrl, PHOTON_OSM_TAGS } from "./photon-url";
import { photonLangFromLocale } from "./types";

describe("photonLangFromLocale", () => {
  it("maps fr-* to fr and every other UI locale, including es, to en", () => {
    assert.equal(photonLangFromLocale("fr-CA"), "fr");
    assert.equal(photonLangFromLocale("fr"), "fr");
    assert.equal(photonLangFromLocale("es-MX"), "en");
    assert.equal(photonLangFromLocale("es"), "en");
    assert.equal(photonLangFromLocale("en-GB"), "en");
    assert.equal(photonLangFromLocale("en"), "en");
  });
});

describe("buildPhotonSearchUrl", () => {
  it("includes place + administrative osm_tags so cities are not AND-filtered out", () => {
    const built = buildPhotonSearchUrl("Sherbrooke", { locale: "en" });
    assert.ok(built);
    const tags = built.url.searchParams.getAll("osm_tag");
    assert.ok(tags.includes("place"));
    assert.ok(tags.includes("boundary:administrative"));
    assert.ok(tags.includes("natural:water"));
    assert.deepEqual([...PHOTON_OSM_TAGS], tags);
  });

  it("requests Photon lang=en for a Spanish UI locale", () => {
    const built = buildPhotonSearchUrl("Vancouver", { locale: "es" });
    assert.ok(built);
    assert.equal(built.url.searchParams.get("lang"), "en");
  });
});
