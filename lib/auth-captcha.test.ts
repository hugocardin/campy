import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  TURNSTILE_TEST_DUMMY_TOKEN,
  TURNSTILE_TEST_SECRET_ALWAYS_FAIL,
  TURNSTILE_TEST_SECRET_ALWAYS_PASS,
  TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL,
  TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
  authModeRequiresCaptcha,
  buildResetPasswordAuthOptions,
  buildSignInAuthOptions,
  buildSignUpAuthOptions,
  buildUpdatePasswordAuthBody,
  parseCaptchaToken,
  prepareAuthCaptcha,
  readTurnstileSiteKey,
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

  afterEach(() => {
    restoreEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", prevSiteKey);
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
  it("requires CAPTCHA on password sign-in, sign-up, and reset", () => {
    assert.equal(authModeRequiresCaptcha("signup"), true);
    assert.equal(authModeRequiresCaptcha("signin"), true);
    assert.equal(authModeRequiresCaptcha("reset"), true);
    assert.equal(authModeRequiresCaptcha("update-password"), true);
    assert.equal(authModeRequiresCaptcha("oauth"), false);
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

describe("buildSignInAuthOptions", () => {
  it("passes captchaToken to password sign-in", () => {
    assert.deepEqual(
      buildSignInAuthOptions({ captchaToken: TURNSTILE_TEST_DUMMY_TOKEN }),
      { captchaToken: TURNSTILE_TEST_DUMMY_TOKEN },
    );
  });
});

describe("buildResetPasswordAuthOptions", () => {
  it("passes captchaToken to resetPasswordForEmail and keeps redirectTo", () => {
    assert.deepEqual(
      buildResetPasswordAuthOptions({
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
        redirectTo: "https://example.test/auth/callback?flow=recovery",
      }),
      {
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
        redirectTo: "https://example.test/auth/callback?flow=recovery",
      },
    );
  });
});

describe("buildUpdatePasswordAuthBody", () => {
  it("sends the unused Turnstile token with the new password", () => {
    assert.deepEqual(
      buildUpdatePasswordAuthBody({
        password: "new-password-1",
        captchaToken: TURNSTILE_TEST_DUMMY_TOKEN,
      }),
      {
        password: "new-password-1",
        gotrue_meta_security: { captcha_token: TURNSTILE_TEST_DUMMY_TOKEN },
      },
    );
  });
});

describe("prepareAuthCaptcha", () => {
  const prevSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  afterEach(() => {
    restoreEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", prevSiteKey);
  });

  it("fails closed when the site key is unset", () => {
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    assert.deepEqual(
      prepareAuthCaptcha({ token: TURNSTILE_TEST_DUMMY_TOKEN }),
      { ok: false, reason: "not_configured" },
    );
    assert.deepEqual(
      prepareAuthCaptcha({
        token: TURNSTILE_TEST_DUMMY_TOKEN,
        siteKey: null,
      }),
      { ok: false, reason: "not_configured" },
    );
  });

  it("rejects a missing token", () => {
    assert.deepEqual(
      prepareAuthCaptcha({
        token: "  ",
        siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      }),
      { ok: false, reason: "missing" },
    );
  });

  it("returns the unused token for Supabase Auth", () => {
    assert.deepEqual(
      prepareAuthCaptcha({
        token: `  ${TURNSTILE_TEST_DUMMY_TOKEN}  `,
        siteKey: TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS,
      }),
      { ok: true, token: TURNSTILE_TEST_DUMMY_TOKEN },
    );
  });
});

describe("local / CI Turnstile test-key documentation", () => {
  it("documents the Cloudflare dummy keys in supabase/README.md", () => {
    const readme = readFileSync(join(root, "supabase", "README.md"), "utf8");
    assert.match(readme, /NEXT_PUBLIC_TURNSTILE_SITE_KEY/);
    assert.match(readme, /Supabase Auth/);
    assert.match(readme, /Attack Protection/);
    assert.match(readme, new RegExp(TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS));
    assert.match(readme, new RegExp(TURNSTILE_TEST_SECRET_ALWAYS_PASS));
    assert.match(readme, new RegExp(TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL));
    assert.match(readme, new RegExp(TURNSTILE_TEST_SECRET_ALWAYS_FAIL));
    assert.match(
      readme,
      new RegExp(
        `Always fails \\| \`${TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL}\` \\| \`${TURNSTILE_TEST_SECRET_ALWAYS_FAIL}\``,
      ),
    );
    assert.match(readme, /1x00000000000000000000AA/);
    assert.doesNotMatch(readme, /Leave CAPTCHA protection \*\*off\*\*/);
    assert.match(readme, /resetPasswordForEmail/);
    assert.match(readme, /gotrue_meta_security.captcha_token/);
    assert.doesNotMatch(readme, /no password-reset request form/i);
  });

  it("sets the always-pass dummy site key in CI so the challenge is not skipped", () => {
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
    assert.match(en.AUTH_CAPTCHA_NOT_CONFIGURED, /sign-in, sign-up, and password reset/);
    assert.match(
      fr.AUTH_CAPTCHA_NOT_CONFIGURED,
      /connexion, l'inscription et la réinitialisation du mot de passe/,
    );
  });

  it("renders Turnstile with the latest appearance after a fast sign-up switch", () => {
    const widget = readFileSync(
      join(root, "components", "auth", "TurnstileWidget.tsx"),
      "utf8",
    );
    assert.match(widget, /appearanceRef\.current = appearance/);
    assert.match(widget, /appearance: appearanceRef\.current/);
    assert.match(widget, /onLoad=\{\(\) => renderWidgetRef\.current\(\)\}/);
    assert.match(widget, /renderQueuedRef/);
    assert.doesNotMatch(widget, /onLoad=\{renderWidget\}/);
  });
});
