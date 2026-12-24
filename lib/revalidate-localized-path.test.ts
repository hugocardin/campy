import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localizedPathname, stripLocalePrefix } from "./locale-path";
import { normalizeLocalizedPath } from "./revalidate-localized-path";

describe("normalizeLocalizedPath", () => {
  it("maps home variants to an empty suffix", () => {
    assert.equal(normalizeLocalizedPath("/"), "");
    assert.equal(normalizeLocalizedPath(""), "");
    assert.equal(normalizeLocalizedPath("/en"), "");
    assert.equal(normalizeLocalizedPath("/fr/"), "");
    assert.equal(normalizeLocalizedPath("/?x=1"), "");
    assert.equal(normalizeLocalizedPath("/#hash"), "");
  });

  it("adds a leading slash when missing", () => {
    assert.equal(normalizeLocalizedPath("x"), "/x");
    assert.equal(normalizeLocalizedPath("platformAdmin/amenities"), "/platformAdmin/amenities");
  });

  it("keeps bare app paths", () => {
    assert.equal(normalizeLocalizedPath("/x"), "/x");
    assert.equal(
      normalizeLocalizedPath("/platformAdmin/amenities"),
      "/platformAdmin/amenities",
    );
  });

  it("strips an already-localized prefix", () => {
    assert.equal(normalizeLocalizedPath("/en/x"), "/x");
    assert.equal(
      normalizeLocalizedPath("/fr/platformAdmin"),
      "/platformAdmin",
    );
  });

  it("strips query, hash, and trailing slashes", () => {
    assert.equal(normalizeLocalizedPath("/x/?a=1"), "/x");
    assert.equal(normalizeLocalizedPath("/x#y"), "/x");
    assert.equal(normalizeLocalizedPath("/platformAdmin/"), "/platformAdmin");
    assert.equal(
      normalizeLocalizedPath("/fr/platformAdmin/?tab=1#top"),
      "/platformAdmin",
    );
  });
});

describe("localizedPathname", () => {
  it("omits the default English prefix", () => {
    assert.equal(localizedPathname("en", "/"), "/");
    assert.equal(localizedPathname("en", "/campgrounds/alice"), "/campgrounds/alice");
    assert.equal(localizedPathname("en", "/auth"), "/auth");
  });

  it("prefixes French paths", () => {
    assert.equal(localizedPathname("fr", "/"), "/fr");
    assert.equal(
      localizedPathname("fr", "/campgrounds/alice"),
      "/fr/campgrounds/alice",
    );
  });
});

describe("stripLocalePrefix", () => {
  it("strips en and fr prefixes only", () => {
    assert.equal(stripLocalePrefix("/en/profile"), "/profile");
    assert.equal(stripLocalePrefix("/fr/profile"), "/profile");
    assert.equal(stripLocalePrefix("/es/profile"), "/profile");
    assert.equal(stripLocalePrefix("/profile"), "/profile");
    assert.equal(stripLocalePrefix("/fr"), "/");
    assert.equal(stripLocalePrefix("/es"), "/");
  });
});
