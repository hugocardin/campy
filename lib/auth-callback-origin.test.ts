import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAuthCallbackRedirectOrigin } from "./auth-callback-origin";

describe("resolveAuthCallbackRedirectOrigin", () => {
  it("prefers forwarded host over request origin", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        forwardedProto: "https",
        forwardedHost: "campy.example",
        requestOrigin: "http://localhost:3000",
      }),
      "https://campy.example",
    );
  });

  it("falls back to request origin when forwarded headers are missing", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        requestOrigin: "https://preview.example",
      }),
      "https://preview.example",
    );
  });
});
