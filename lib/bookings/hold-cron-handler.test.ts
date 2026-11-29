import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PostgrestError } from "@supabase/supabase-js";
import {
  handleBookingHoldCron,
  type HoldCronSweepFn,
} from "./hold-cron-handler";

function req(authorization?: string, method = "GET"): Request {
  const headers = new Headers();
  if (authorization != null) headers.set("authorization", authorization);
  return new Request("https://example.test/api/cron/booking-hold-sweep", {
    method,
    headers,
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("handleBookingHoldCron", () => {
  const prevSecret = process.env.CRON_SECRET;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  });

  it("401 without calling sweep when unauthorized", async () => {
    let called = 0;
    const sweep: HoldCronSweepFn = async () => {
      called += 1;
      return { kind: "success", cancelled: 0, limit: 500 };
    };

    const res = await handleBookingHoldCron(req(), {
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

  it("200 with cancelled count when sweep succeeds", async () => {
    const res = await handleBookingHoldCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({ kind: "success", cancelled: 4, limit: 500 }),
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await readJson(res), {
      ok: true,
      cancelled: 4,
      limit: 500,
    });
  });

  it("502 on rpc_error", async () => {
    const res = await handleBookingHoldCron(req("Bearer x"), {
      authorize: () => true,
      sweep: async () => ({
        kind: "rpc_error",
        error: new PostgrestError({
          message: "boom",
          details: "",
          hint: "",
          code: "57014",
        }),
      }),
      mapRpcError: () => ({ errorCode: "DB_UNHANDLED_DATABASE_ERROR" }),
    });

    assert.equal(res.status, 502);
    const body = await readJson(res);
    assert.equal(body.ok, false);
    assert.equal(body.errorCode, "DB_UNHANDLED_DATABASE_ERROR");
  });

  it("uses real authorizeCronRequest when authorize is omitted", async () => {
    let called = 0;
    const sweep: HoldCronSweepFn = async () => {
      called += 1;
      return { kind: "success", cancelled: 1, limit: 500 };
    };

    delete process.env.CRON_SECRET;
    const unset = await handleBookingHoldCron(req("Bearer anything"), {
      sweep,
    });
    assert.equal(unset.status, 401);
    assert.equal(called, 0);

    process.env.CRON_SECRET = "hold-cron-secret";
    const ok = await handleBookingHoldCron(req("Bearer hold-cron-secret"), {
      sweep,
    });
    assert.equal(ok.status, 200);
    assert.equal(called, 1);
  });
});
