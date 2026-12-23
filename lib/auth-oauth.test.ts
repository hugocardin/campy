import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTH_CALLBACK_FLOW_OAUTH,
  classifyOAuthProviderAvailability,
  isOAuthCallbackFlow,
  isSafeOAuthAuthorizeUrl,
  parseOAuthProvider,
} from "./auth-oauth";

const PROJECT = "https://example.supabase.co";

describe("parseOAuthProvider", () => {
  it("allows google and facebook only", () => {
    assert.equal(parseOAuthProvider("google"), "google");
    assert.equal(parseOAuthProvider("Facebook"), "facebook");
    assert.equal(parseOAuthProvider(" github "), null);
    assert.equal(parseOAuthProvider("apple"), null);
    assert.equal(parseOAuthProvider(""), null);
    assert.equal(parseOAuthProvider(null), null);
  });
});

describe("isOAuthCallbackFlow", () => {
  it("matches the oauth flow flag only", () => {
    assert.equal(isOAuthCallbackFlow(AUTH_CALLBACK_FLOW_OAUTH), true);
    assert.equal(isOAuthCallbackFlow("OAuth"), true);
    assert.equal(isOAuthCallbackFlow("email"), false);
    assert.equal(isOAuthCallbackFlow(null), false);
  });
});

describe("isSafeOAuthAuthorizeUrl", () => {
  it("requires this project's /auth/v1/authorize URL", () => {
    assert.equal(
      isSafeOAuthAuthorizeUrl(
        "https://example.supabase.co/auth/v1/authorize?provider=google",
        PROJECT,
      ),
      true,
    );
    assert.equal(
      isSafeOAuthAuthorizeUrl("https://evil.example/auth/v1/authorize", PROJECT),
      false,
    );
    assert.equal(
      isSafeOAuthAuthorizeUrl("https://example.supabase.co/auth/v1/token", PROJECT),
      false,
    );
    assert.equal(isSafeOAuthAuthorizeUrl("javascript:alert(1)", PROJECT), false);
    assert.equal(isSafeOAuthAuthorizeUrl("/auth", PROJECT), false);
    assert.equal(isSafeOAuthAuthorizeUrl("", PROJECT), false);
    assert.equal(
      isSafeOAuthAuthorizeUrl(
        "https://example.supabase.co/auth/v1/authorize?provider=google",
        "",
      ),
      false,
    );
  });
});

describe("classifyOAuthProviderAvailability", () => {
  it("reads external provider flags from GoTrue settings", () => {
    assert.equal(
      classifyOAuthProviderAvailability({
        ok: true,
        external: { google: true, facebook: false },
        provider: "google",
      }),
      "enabled",
    );
    assert.equal(
      classifyOAuthProviderAvailability({
        ok: true,
        external: { google: true, facebook: false },
        provider: "facebook",
      }),
      "disabled",
    );
    assert.equal(
      classifyOAuthProviderAvailability({
        ok: false,
        external: { google: true },
        provider: "google",
      }),
      "error",
    );
  });
});
