import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localizedPathname, stripLocalePrefix } from "./locale-path";

describe("as-needed locale paths", () => {
  it("builds public URLs for en, fr, and es", () => {
    assert.equal(localizedPathname("en", "/"), "/");
    assert.equal(localizedPathname("fr", "/"), "/fr");
    assert.equal(localizedPathname("es", "/"), "/es");
    assert.equal(
      stripLocalePrefix(localizedPathname("fr", "/campgrounds/x")),
      "/campgrounds/x",
    );
    assert.equal(
      localizedPathname("es", "/campgrounds/x"),
      "/es/campgrounds/x",
    );
  });

  it("strips an existing locale prefix before applying the target locale", () => {
    assert.equal(localizedPathname("fr", "/fr/profile"), "/fr/profile");
    assert.equal(localizedPathname("en", "/fr/profile"), "/profile");
    assert.equal(localizedPathname("fr", "/en/profile"), "/fr/profile");
  });
});
