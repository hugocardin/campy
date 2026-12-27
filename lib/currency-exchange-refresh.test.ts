import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SEED_EXCHANGE_RATES } from "./currency-exchange";
import {
  fetchFrankfurterRates,
  flattenExchangeRates,
} from "./currency-exchange-refresh";

describe("fetchFrankfurterRates", () => {
  it("builds CAD/USD/MXN cross rates from a USD feed", async () => {
    const fetched = await fetchFrankfurterRates(async () =>
      new Response(
        JSON.stringify({
          date: "2026-12-24",
          rates: { CAD: 1.4364, MXN: 19.9364 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    assert.ok(fetched);
    assert.equal(fetched.rateDate, "2026-12-24");
    assert.equal(fetched.rates.USD.CAD, 1.4364);
    assert.equal(fetched.rates.USD.MXN, 19.9364);
    assert.equal(fetched.rates.CAD.CAD, 1);
    assert.ok(Math.abs(fetched.rates.CAD.USD - 1 / 1.4364) < 1e-12);
    const rows = flattenExchangeRates(fetched.rates, fetched.rateDate, "frankfurter");
    assert.equal(rows.length, 9);
  });

  it("returns null when the feed fails so the cron can keep the last stored rate", async () => {
    const failed = await fetchFrankfurterRates(async () => {
      throw new Error("network down");
    });
    assert.equal(failed, null);
    const badStatus = await fetchFrankfurterRates(
      async () => new Response("nope", { status: 503 }),
    );
    assert.equal(badStatus, null);
    assert.equal(SEED_EXCHANGE_RATES.USD.CAD, 1.4364);
  });

  it("rejects non-finite rates and ignores a malformed feed date", async () => {
    const infinite = await fetchFrankfurterRates(async () =>
      ({
        ok: true,
        json: async () => ({
          date: "2026-12-24",
          rates: { CAD: Number.POSITIVE_INFINITY, MXN: 19.9364 },
        }),
      }) as Response,
    );
    assert.equal(infinite, null);

    const fetched = await fetchFrankfurterRates(async (_url, init) => {
      assert.ok(init?.signal);
      return new Response(
        JSON.stringify({
          date: "24-12-2026",
          rates: { CAD: 1.4364, MXN: 19.9364 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    assert.ok(fetched);
    assert.match(fetched.rateDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.notEqual(fetched.rateDate, "24-12-2026");
  });
});
