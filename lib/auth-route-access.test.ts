import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isProtectedAppPath,
  isPublicCampgroundDetailPath,
  isPublicPath,
} from "./auth-route-access";
import { isPublicLegalPath } from "./guest-public-paths";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const localeAppRoot = join(root, "app", "[locale]");
const SAMPLE_ID = "550e8400-e29b-41d4-a716-446655440000";
const SAMPLE_SITE_ID = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const SAMPLE_THREAD_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

function listPageFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...listPageFiles(full));
      continue;
    }
    if (entry.isFile() && entry.name === "page.tsx") {
      found.push(full);
    }
  }
  return found;
}

function samplePathFromPageFile(pageFile: string): string | "catchall" {
  const rel = relative(localeAppRoot, pageFile);
  const segments = rel.split(sep).filter((segment) => segment !== "page.tsx");
  if (segments.length === 1 && segments[0] === "[...rest]") {
    return "catchall";
  }

  const sampled = segments.map((segment) => {
    if (segment === "[id]") return SAMPLE_ID;
    if (segment === "[siteId]") return SAMPLE_SITE_ID;
    if (segment === "[threadId]") return SAMPLE_THREAD_ID;
    if (segment.startsWith("[") && segment.endsWith("]")) {
      throw new Error(`Unhandled dynamic segment ${segment} in ${rel}`);
    }
    return segment;
  });

  return sampled.length === 0 ? "/" : `/${sampled.join("/")}`;
}

function isKnownPublicAppRoute(pathnameWithoutLocale: string): boolean {
  if (pathnameWithoutLocale === "/") return true;
  if (
    pathnameWithoutLocale === "/auth" ||
    pathnameWithoutLocale.startsWith("/auth/")
  ) {
    return true;
  }
  if (isPublicLegalPath(pathnameWithoutLocale)) return true;
  return isPublicCampgroundDetailPath(pathnameWithoutLocale);
}

describe("protected app route coverage", () => {
  it("requires every non-public locale page to match isProtectedAppPath", () => {
    const pages = listPageFiles(localeAppRoot);
    assert.ok(pages.length > 0, "expected locale page.tsx files");

    for (const pageFile of pages) {
      const sampled = samplePathFromPageFile(pageFile);
      if (sampled === "catchall") continue;

      if (isKnownPublicAppRoute(sampled)) {
        assert.equal(
          isPublicPath(sampled),
          true,
          `${sampled} from ${relative(root, pageFile)} should stay public`,
        );
        assert.equal(
          isProtectedAppPath(sampled),
          false,
          `${sampled} from ${relative(root, pageFile)} should not be protected`,
        );
        continue;
      }

      assert.equal(
        isProtectedAppPath(sampled),
        true,
        `${sampled} from ${relative(root, pageFile)} must be covered by isProtectedAppPath`,
      );
      assert.equal(
        isPublicPath(sampled),
        false,
        `${sampled} from ${relative(root, pageFile)} must not be treated as public`,
      );
    }
  });

  it("keeps unknown URLs public so signed-out guests see the 404 page", () => {
    assert.equal(isPublicPath("/this-page-does-not-exist"), true);
    assert.equal(isProtectedAppPath("/this-page-does-not-exist"), false);
  });
});
