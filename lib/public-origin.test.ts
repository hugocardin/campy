import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { configuredSiteOrigin, resolvePublicOrigin } from "./public-origin";

describe("resolvePublicOrigin", () => {
  it("returns the first usable http(s) origin", () => {
    assert.equal(
      resolvePublicOrigin([
        "  ",
        "not a url",
        "campy.example",
        "https://ignored.example",
      ]),
      "https://campy.example",
    );
    assert.equal(
      resolvePublicOrigin(["http://localhost:3000/"]),
      "http://localhost:3000",
    );
  });

  it("returns null when nothing parses", () => {
    assert.equal(resolvePublicOrigin([null, undefined, "", "://"]), null);
  });
});

describe("configuredSiteOrigin", () => {
  it("reads only the env candidate (no localhost constant)", () => {
    assert.equal(configuredSiteOrigin(undefined), null);
    assert.equal(configuredSiteOrigin(""), null);
    assert.equal(
      configuredSiteOrigin("https://campy.example/"),
      "https://campy.example",
    );
  });
});
