import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED_FILES = [
  "app/not-found.tsx",
  "app/global-error.tsx",
  "app/[locale]/not-found.tsx",
  "app/[locale]/[...rest]/page.tsx",
  "app/[locale]/loading.tsx",
  "app/[locale]/error.tsx",
  "app/[locale]/campgrounds/[id]/sites/[siteId]/book/loading.tsx",
  "app/[locale]/campgrounds/[id]/sites/[siteId]/book/error.tsx",
  "app/[locale]/profile/loading.tsx",
  "app/[locale]/profile/error.tsx",
  "app/[locale]/profile/bookings/loading.tsx",
  "app/[locale]/profile/bookings/error.tsx",
  "app/[locale]/profile/bookmarks/loading.tsx",
  "app/[locale]/profile/bookmarks/error.tsx",
  "app/[locale]/platformAdmin/loading.tsx",
  "app/[locale]/platformAdmin/error.tsx",
  "app/[locale]/auth/forgot-password/page.tsx",
  "app/[locale]/auth/reset-password/page.tsx",
];

describe("issue 199 slice 1 surfaces", () => {
  it("ships styled 404, loading, and error files on the named routes", () => {
    for (const relative of REQUIRED_FILES) {
      assert.equal(existsSync(join(root, relative)), true, relative);
    }
  });

  it("cleans AuthForm leftover layout, logging, and captcha copy stays localized", () => {
    const source = readFileSync(
      join(root, "app/[locale]/auth/AuthForm.tsx"),
      "utf8",
    );
    assert.doesNotMatch(source, /min-h-screen/);
    assert.doesNotMatch(source, /console\.log\("Auth error:"/);
    assert.doesNotMatch(source, /if \(AUTH_MODES\.SIGNUP\)/);
    assert.match(source, /mode === AUTH_MODES\.SIGNUP/);
    assert.match(source, /authForgotPassword/);
  });

  it("keeps one 404 home link and distinct auth error copy", () => {
    const panel = readFileSync(
      join(root, "components/status/NotFoundPanel.tsx"),
      "utf8",
    );
    const rootNotFound = readFileSync(join(root, "app/not-found.tsx"), "utf8");
    assert.equal(panel.includes("notFoundBackHome"), false);
    assert.equal(rootNotFound.includes("notFoundBackHome"), false);
    assert.match(panel, /notFoundBackSearch/);
    assert.match(rootNotFound, /notFoundBackSearch/);

    const authError = readFileSync(
      join(root, "app/[locale]/auth/error.tsx"),
      "utf8",
    );
    assert.match(authError, /authLoadErrorTitle/);
    assert.match(authError, /authLoadErrorDescription/);
    assert.doesNotMatch(
      authError,
      /title=\{t\("somethingWentWrong"\)\}[\s\S]*description=\{t\("somethingWentWrong"\)\}/,
    );
  });

  it("keeps forgot-password copy in en and fr", () => {
    const en = JSON.parse(
      readFileSync(join(root, "messages/en/auth.json"), "utf8"),
    ) as { forgotPassword: string; ForgotPasswordPage: { success: string } };
    const fr = JSON.parse(
      readFileSync(join(root, "messages/fr/auth.json"), "utf8"),
    ) as { forgotPassword: string; ForgotPasswordPage: { success: string } };
    assert.notEqual(en.forgotPassword, fr.forgotPassword);
    assert.notEqual(
      en.ForgotPasswordPage.success,
      fr.ForgotPasswordPage.success,
    );
  });
});
