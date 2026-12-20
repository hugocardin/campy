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
});
