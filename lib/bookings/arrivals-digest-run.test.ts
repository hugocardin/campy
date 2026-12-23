import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeArrivalsDigestSweep } from "./arrivals-digest-run";
import { handleArrivalsDigestCron } from "./arrivals-digest-cron-handler";

describe("executeArrivalsDigestSweep", () => {
  it("reports parks, skips, and sends from the mailer", async () => {
    const result = await executeArrivalsDigestSweep({
      send: async () => ({
        ok: true,
        digestDate: "2026-12-23",
        parks: 2,
        sent: 1,
        skippedCount: 1,
        failed: 0,
        softFailed: 0,
      }),
    });
    assert.deepEqual(result, {
      kind: "success",
      digestDate: "2026-12-23",
      parks: 2,
      sent: 1,
      skipped: 1,
      failed: 0,
      softFailed: 0,
    });
  });

  it("soft-fails mail errors so the cron can stay green", async () => {
    const result = await executeArrivalsDigestSweep({
      send: async () => ({
        ok: false,
        error: "resend_not_configured",
        retryable: true,
      }),
    });
    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.softFailed, 1);
      assert.equal(result.sent, 0);
    }
  });

  it("does not mask auth, misconfiguration, or database load failures", async () => {
    for (const error of [
      "service_role_required",
      "misconfigured",
      "load_failed",
    ]) {
      const result = await executeArrivalsDigestSweep({
        send: async () => ({
          ok: false,
          error,
          retryable: true,
        }),
      });
      assert.equal(result.kind, "infra_error");
      if (result.kind === "infra_error") assert.equal(result.error, error);
    }
  });

  it("counts one partial-failure park once in softFailed", async () => {
    const result = await executeArrivalsDigestSweep({
      send: async () => ({
        ok: true,
        digestDate: "2026-12-23",
        parks: 1,
        sent: 0,
        skippedCount: 0,
        failed: 1,
        softFailed: 0,
      }),
    });
    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.parks, 1);
      assert.equal(result.failed, 1);
      assert.equal(result.softFailed, 1);
    }
  });
});

describe("handleArrivalsDigestCron", () => {
  function req(authorization?: string): Request {
    const headers = new Headers();
    if (authorization != null) headers.set("authorization", authorization);
    return new Request("https://example.test/api/cron/arrivals-digest", {
      method: "GET",
      headers,
    });
  }

  it("401 without calling sweep when unauthorized", async () => {
    let called = 0;
    const res = await handleArrivalsDigestCron(req(), {
      authorize: () => false,
      sweep: async () => {
        called += 1;
        return {
          kind: "success",
          digestDate: null,
          parks: 0,
          sent: 0,
          skipped: 0,
          failed: 0,
          softFailed: 0,
        };
      },
    });
    assert.equal(res.status, 401);
    assert.equal(called, 0);
  });

  it("500 when the sweep reports an infrastructure failure", async () => {
    const res = await handleArrivalsDigestCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({
        kind: "infra_error",
        error: "load_failed",
        status: 502,
      }),
    });
    assert.equal(res.status, 500);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, false);
    assert.equal(body.error, "load_failed");
  });

  it("200 even when mail soft-fails", async () => {
    const res = await handleArrivalsDigestCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({
        kind: "success",
        digestDate: "2026-12-23",
        parks: 1,
        sent: 0,
        skipped: 0,
        failed: 0,
        softFailed: 1,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.softFailed, 1);
  });
});
