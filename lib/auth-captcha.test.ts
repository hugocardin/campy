import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  TURNSTILE_SITEVERIFY_URL,
  TURNSTILE_TEST_DUMMY_TOKEN,
  TURNSTILE_TEST_SECRET_ALWAYS_FAIL,
  TURNSTILE_TEST_SECRET_ALWAYS_PASS,
  TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL,
  TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
  authModeRequiresCaptcha,
  buildSignUpAuthOptions,
  parseCaptchaToken,
  readTurnstileSecretKey,
  readTurnstileSiteKey,
  verifySignUpCaptcha,
} from "./auth-captcha";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function restoreEnv(name: string, previous: string | undefined) {
  if (previous === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = previous;
  }
}

describe("Turnstile env readers", () => {
  const prevSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;

  afterEach(() => {
    restoreEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", prevSiteKey);
    restoreEnv("TURNSTILE_SECRET_KEY", prevSecret);
  });

  it("returns null when the site key is unset or blank", () => {
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    assert.equal(readTurnstileSiteKey(), null);
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "";
    assert.equal(readTurnstileSiteKey(), null);
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "   ";
    assert.equal(readTurnstileSiteKey(), null);
    assert.equal(readTurnstileSiteKey(""), null);
    assert.equal(readTurnstileSiteKey("   "), null);
  });

  it("returns the trimmed site key when set", () => {
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = `  ${TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS}  `;
    assert.equal(readTurnstileSiteKey(), TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS);
    assert.equal(
      readTurnstileSiteKey(`  ${TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS}  `),
      TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
    );
  });

  it("returns null when the secret is unset or blank", () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    assert.equal(readTurnstileSecretKey(), null);
    process.env.TURNSTILE_SECRET_KEY = "";
    assert.equal(readTurnstileSecretKey(), null);
    process.env.TURNSTILE_SECRET_KEY = "\n";
    assert.equal(readTurnstileSecretKey(), null);
    assert.equal(readTurnstileSecretKey(""), null);
    assert.equal(readTurnstileSecretKey("\n"), null);
  });
});

describe("parseCaptchaToken", () => {
  it("rejects missing or blank tokens", () => {
    assert.equal(parseCaptchaToken(undefined), null);
    assert.equal(parseCaptchaToken(null), null);
    assert.equal(parseCaptchaToken(""), null);
    assert.equal(parseCaptchaToken("   "), null);
    assert.equal(parseCaptchaToken(1), null);
  });

  it("returns a trimmed token", () => {
    assert.equal(
      parseCaptchaToken(`  ${TURNSTILE_TEST_DUMMY_TOKEN}  `),
      TURNSTILE_TEST_DUMMY_TOKEN,
    );
  });
});

describe("authModeRequiresCaptcha", () => {
  it("requires CAPTCHA on sign-up only", () => {
    assert.equal(authModeRequiresCaptcha("signup"), true);
    assert.equal(authModeRequiresCaptcha("signin"), false);
  });
});

describe("buildSignUpAuthOptions", () => {
  it("always passes captchaToken to signUp and keeps emailRedirectTo", () => {
    assert.deepEqual(
      buildSignUpAuthOptions({
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
        emailRedirectTo: "https://example.test/auth/callback?redirect=%2Fprofile",
      }),
      {
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
        emailRedirectTo: "https://example.test/auth/callback?redirect=%2Fprofile",
      },
    );
  });

  it("omits emailRedirectTo when the public origin is missing", () => {
    assert.deepEqual(
      buildSignUpAuthOptions({
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
        emailRedirectTo: null,
      }),
      { captchaToken: TURNSTILE_TEST_DUMMY_TOKEN },
    );
  });
});

describe("verifySignUpCaptcha", () => {
  const prevSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;

  afterEach(() => {
    restoreEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", prevSiteKey);
    restoreEnv("TURNSTILE_SECRET_KEY", prevSecret);
  });

  it("fails closed when the site key or secret is unset", async () => {
    const missingSite = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
      siteKey: null,
      secretKey: TURNSTILE_TEST_SECRET_ALWAYS_PASS,
    });
    assert.deepEqual(missingSite, { ok: false, reason: "not_configured" });

    const missingSecret = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
      siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      secretKey: null,
    });
    assert.deepEqual(missingSecret, { ok: false, reason: "not_configured" });

    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    process.env.TURNSTILE_SECRET_KEY = TURNSTILE_TEST_SECRET_ALWAYS_PASS;
    const unsetSiteEnv = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
    });
    assert.deepEqual(unsetSiteEnv, { ok: false, reason: "not_configured" });

    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY =
      TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS;
    delete process.env.TURNSTILE_SECRET_KEY;
    const unsetSecretEnv = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
    });
    assert.deepEqual(unsetSecretEnv, { ok: false, reason: "not_configured" });
  });

  it("rejects a missing token before calling Cloudflare", async () => {
    let called = false;
    const result = await verifySignUpCaptcha({
      token: "  ",
      siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      secretKey: TURNSTILE_TEST_SECRET_ALWAYS_PASS,
      fetchImpl: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    });
    assert.deepEqual(result, { ok: false, reason: "missing" });
    assert.equal(called, false);
  });

  it("accepts a token Cloudflare reports as successful", async () => {
    const result = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
      siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      secretKey: TURNSTILE_TEST_SECRET_ALWAYS_PASS,
      fetchImpl: async (url, init) => {
        assert.equal(url, TURNSTILE_SITEVERIFY_URL);
        assert.equal(init?.method, "POST");
        const body = String(init?.body ?? "");
        assert.match(body, /secret=/);
        assert.match(body, /response=/);
        return Response.json({ success: true });
      },
    });
    assert.deepEqual(result, {
      ok: true,
      token: TURNSTILE_TEST_DUMMY_TOKEN,
    });
  });

  it("rejects a token Cloudflare reports as failed", async () => {
    const result = await verifySignUpCaptcha({
      token: "not-a-real-token",
      siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL,
      secretKey: TURNSTILE_TEST_SECRET_ALWAYS_FAIL,
      fetchImpl: async () =>
        Response.json({ success: false, "error-codes": ["invalid-input-response"] }),
    });
    assert.deepEqual(result, { ok: false, reason: "failed" });
  });

  it("maps a siteverify transport failure to network", async () => {
    const result = await verifySignUpCaptcha({
      token: TURNSTILE_TEST_DUMMY_TOKEN,
      siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      secretKey: TURNSTILE_TEST_SECRET_ALWAYS_PASS,
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    assert.deepEqual(result, { ok: false, reason: "network" });
  });
});

describe("local / CI Turnstile test-key documentation", () => {
  it("documents the Cloudflare dummy keys in supabase/README.md", () => {
    const readme = readFileSync(join(root, "supabase", "README.md"), "utf8");
    assert.match(readme, /NEXT_PUBLIC_TURNSTILE_SITE_KEY/);
    assert.match(readme, /TURNSTILE_SECRET_KEY/);
    assert.match(readme, new RegExp(TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS));
    assert.match(readme, new RegExp(TURNSTILE_TEST_SECRET_ALWAYS_PASS));
    assert.match(readme, /1x00000000000000000000AA/);
  });

  it("sets the always-pass dummy keys in CI so the challenge is not skipped", () => {
    const workflow = readFileSync(
      join(root, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    assert.match(
      workflow,
      new RegExp(
        `NEXT_PUBLIC_TURNSTILE_SITE_KEY:\\s*${TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS}`,
      ),
    );
    assert.match(
      workflow,
      new RegExp(
        `TURNSTILE_SECRET_KEY:\\s*${TURNSTILE_TEST_SECRET_ALWAYS_PASS}`,
      ),
    );
  });

  it("keeps localized CAPTCHA errors in en and fr", () => {
    const en = JSON.parse(
      readFileSync(join(root, "messages", "en", "errors.json"), "utf8"),
    ) as Record<string, string>;
    const fr = JSON.parse(
      readFileSync(join(root, "messages", "fr", "errors.json"), "utf8"),
    ) as Record<string, string>;
    for (const code of [
      "AUTH_CAPTCHA_REQUIRED",
      "AUTH_CAPTCHA_FAILED",
      "AUTH_CAPTCHA_NOT_CONFIGURED",
    ]) {
      assert.equal(typeof en[code], "string");
      assert.ok(en[code].trim().length > 0);
      assert.equal(typeof fr[code], "string");
      assert.ok(fr[code].trim().length > 0);
      assert.notEqual(en[code], fr[code]);
    }
  });
});
