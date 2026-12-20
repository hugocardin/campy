import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localizedPathname, stripLocalePrefix } from "./locale-path";

describe("as-needed locale paths", () => {
  it("builds public URLs for en and fr", () => {
    assert.equal(localizedPathname("en", "/"), "/");
    assert.equal(localizedPathname("fr", "/"), "/fr");
    assert.equal(
      stripLocalePrefix(localizedPathname("fr", "/campgrounds/x")),
      "/campgrounds/x",
    );
  });

  it("strips an existing locale prefix before applying the target locale", () => {
    assert.equal(localizedPathname("fr", "/fr/profile"), "/fr/profile");
    assert.equal(localizedPathname("en", "/fr/profile"), "/profile");
    assert.equal(localizedPathname("fr", "/en/profile"), "/fr/profile");
  });
});
