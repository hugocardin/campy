import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PostgrestError } from "@supabase/supabase-js";
import {
  handleConfirmationEmailRetryCron,
  type ConfirmationEmailRetryCronSweepFn,
} from "./confirmation-email-retry-cron-handler";

function req(authorization?: string, method = "GET"): Request {
  const headers = new Headers();
  if (authorization != null) headers.set("authorization", authorization);
  return new Request(
    "https://example.test/api/cron/booking-confirmation-email-sweep",
    {
      method,
      headers,
    },
  );
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("handleConfirmationEmailRetryCron", () => {
  const prevSecret = process.env.CRON_SECRET;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  });

  it("401 without calling sweep when unauthorized", async () => {
    let called = 0;
    const sweep: ConfirmationEmailRetryCronSweepFn = async () => {
      called += 1;
      return {
        kind: "success",
        scanned: 0,
        selected: 0,
        sent: 0,
        skipped: 0,
        softFailed: 0,
        failed: 0,
        capped: 0,
        limit: 40,
        recencyDays: 14,
        maxAttempts: 8,
        results: [],
      };
    };

    const res = await handleConfirmationEmailRetryCron(req(), {
      authorize: () => false,
      sweep,
    });

    assert.equal(res.status, 401);
    assert.equal(called, 0);
    assert.deepEqual(await readJson(res), {
      ok: false,
      error: "unauthorized",
    });
  });

  it("200 even when softFailed (Resend missing)", async () => {
    const res = await handleConfirmationEmailRetryCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({
        kind: "success",
        scanned: 2,
        selected: 2,
        sent: 0,
        skipped: 0,
        softFailed: 2,
        failed: 0,
        capped: 0,
        limit: 40,
        recencyDays: 14,
        maxAttempts: 8,
        results: [],
      }),
    });

    assert.equal(res.status, 200);
    const body = await readJson(res);
    assert.equal(body.ok, true);
    assert.equal(body.softFailed, 2);
    assert.equal(body.sent, 0);
  });

  it("502 on query_error", async () => {
    const res = await handleConfirmationEmailRetryCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({
        kind: "query_error",
        error: new PostgrestError({
          message: "boom",
          details: "",
          hint: "",
          code: "57014",
        }),
      }),
      mapQueryError: () => ({ errorCode: "DB_UNHANDLED_DATABASE_ERROR" }),
    });

    assert.equal(res.status, 502);
    const body = await readJson(res);
    assert.equal(body.ok, false);
    assert.equal(body.errorCode, "DB_UNHANDLED_DATABASE_ERROR");
  });

  it("uses real authorizeCronRequest when authorize is omitted", async () => {
    let called = 0;
    const sweep: ConfirmationEmailRetryCronSweepFn = async () => {
      called += 1;
      return {
        kind: "success",
        scanned: 0,
        selected: 0,
        sent: 0,
        skipped: 0,
        softFailed: 0,
        failed: 0,
        capped: 0,
        limit: 40,
        recencyDays: 14,
        maxAttempts: 8,
        results: [],
      };
    };

    delete process.env.CRON_SECRET;
    const unset = await handleConfirmationEmailRetryCron(
      req("Bearer anything"),
      { sweep },
    );
    assert.equal(unset.status, 401);
    assert.equal(called, 0);

    process.env.CRON_SECRET = "email-cron-secret";
    const ok = await handleConfirmationEmailRetryCron(
      req("Bearer email-cron-secret"),
      { sweep },
    );
    assert.equal(ok.status, 200);
    assert.equal(called, 1);
  });
});
