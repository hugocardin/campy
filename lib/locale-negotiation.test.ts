import assert from "node:assert/strict";
import { describe, it } from "node:test";
import createMiddleware from "next-intl/middleware";
import { NextRequest } from "next/server";
import { routing } from "@/i18n/routing";

/**
 * Exercises the same Accept-Language path as next-intl middleware
 * (`Negotiator` → `@formatjs/intl-localematcher` → `routing` locales).
 * Covers the four cases hand-checked on #133 so a future matcher bump
 * cannot silently change first-visit redirects.
 */
const handleI18nRouting = createMiddleware(routing);

function localeFromAcceptLanguage(acceptLanguage: string): string {
  const request = new NextRequest("http://localhost/", {
    headers: { "accept-language": acceptLanguage },
  });
  const response = handleI18nRouting(request);
  const location = response.headers.get("location");
  assert.ok(
    location,
    `expected a locale redirect for Accept-Language: ${JSON.stringify(acceptLanguage)}`,
  );
  assert.equal(
    response.status,
    307,
    `expected 307 for Accept-Language: ${JSON.stringify(acceptLanguage)}`,
  );

  const prefix = new URL(location).pathname.replace(/^\//, "").split("/")[0]!;
  assert.ok(
    (routing.locales as readonly string[]).includes(prefix),
    `redirect Location ${JSON.stringify(location)} is not a configured locale prefix`,
  );
  return prefix;
}

describe("Accept-Language → locale negotiation", () => {
  it("resolves the #133 Accept-Language cases to en-CA / fr-CA", () => {
    assert.equal(localeFromAcceptLanguage("fr-CA,fr;q=0.9"), "fr-CA");
    assert.equal(localeFromAcceptLanguage("fr-FR"), "fr-CA");
    assert.equal(localeFromAcceptLanguage("en-GB"), "en-CA");
    assert.equal(localeFromAcceptLanguage("xx-YY"), "en-CA");
  });
});
