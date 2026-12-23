import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTH_CALLBACK_FLOW_OAUTH,
  classifyOAuthAuthorizeProbe,
  isOAuthCallbackFlow,
  isSafeOAuthAuthorizeUrl,
  parseOAuthProvider,
} from "./auth-oauth";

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
  it("allows http(s) authorize URLs only", () => {
    assert.equal(
      isSafeOAuthAuthorizeUrl(
        "https://example.supabase.co/auth/v1/authorize?provider=google",
      ),
      true,
    );
    assert.equal(isSafeOAuthAuthorizeUrl("javascript:alert(1)"), false);
    assert.equal(isSafeOAuthAuthorizeUrl("/auth"), false);
    assert.equal(isSafeOAuthAuthorizeUrl(""), false);
  });
});

describe("classifyOAuthAuthorizeProbe", () => {
  it("treats provider redirects as success and disabled providers as blocked", () => {
    assert.equal(classifyOAuthAuthorizeProbe({ status: 302 }), "redirect");
    assert.equal(
      classifyOAuthAuthorizeProbe({
        status: 400,
        errorCode: "validation_failed",
        message: "Unsupported provider: provider is not enabled",
      }),
      "provider-disabled",
    );
    assert.equal(classifyOAuthAuthorizeProbe({ status: 500 }), "failed");
  });
});
