import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { headerDisplayName } from "./header-display-name";

describe("headerDisplayName", () => {
  it("uses the first word of the profile name", () => {
    assert.equal(headerDisplayName("Hugo Cardin", "hugo@example.com"), "Hugo");
  });

  it("falls back to the email local-part", () => {
    assert.equal(headerDisplayName("  ", "guest@example.com"), "guest");
    assert.equal(headerDisplayName(null, "guest@example.com"), "guest");
  });

  it("returns empty when name and email are missing", () => {
    assert.equal(headerDisplayName(null, null), "");
    assert.equal(headerDisplayName("", ""), "");
  });
});
