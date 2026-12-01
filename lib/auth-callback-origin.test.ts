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

  it("uses request proto when only the host is forwarded", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        forwardedHost: "campy.example",
        requestOrigin: "http://internal:3000",
      }),
      "http://campy.example",
    );
  });

  it("defaults to https when host is forwarded without a usable request proto", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        forwardedHost: "campy.example",
        requestOrigin: "not-a-url",
      }),
      "https://campy.example",
    );
  });

  it("ignores non-http(s) forwarded proto and falls back to request proto", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        forwardedProto: "foo",
        forwardedHost: "campy.example",
        requestOrigin: "https://internal.example",
      }),
      "https://campy.example",
    );
  });

  it("uses the rightmost hop for comma-separated forwarded headers", () => {
    assert.equal(
      resolveAuthCallbackRedirectOrigin({
        forwardedProto: "http, https",
        forwardedHost: "evil.example, campy.example",
        requestOrigin: "http://localhost:3000",
      }),
      "https://campy.example",
    );
  });
});
