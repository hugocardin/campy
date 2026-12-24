import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localeFromAcceptLanguage } from "./locale-from-accept-language";

describe("localeFromAcceptLanguage", () => {
  it("strips q-values and keeps the first supported locale", () => {
    assert.equal(localeFromAcceptLanguage("es;q=0.9,en;q=0.8"), "es");
    assert.equal(localeFromAcceptLanguage("fr;q=0.9,en;q=0.8"), "fr");
    assert.equal(localeFromAcceptLanguage("fr-CA,fr;q=0.9"), "fr");
    assert.equal(localeFromAcceptLanguage("es-MX,es;q=0.9"), "es");
  });

  it("skips unsupported tags and uses a later supported preference", () => {
    assert.equal(
      localeFromAcceptLanguage("pt-BR,es-MX;q=0.9,en;q=0.8"),
      "es",
    );
    assert.equal(localeFromAcceptLanguage("de-DE,fr-FR;q=0.7"), "fr");
  });

  it("returns null when no supported locale is present", () => {
    assert.equal(localeFromAcceptLanguage(null), null);
    assert.equal(localeFromAcceptLanguage(""), null);
    assert.equal(localeFromAcceptLanguage("de-DE,pt-BR;q=0.8"), null);
  });
});
