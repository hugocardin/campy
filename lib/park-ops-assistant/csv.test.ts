import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectCsvUpload,
  mapCsvRows,
  parseCsv,
  validateColumnMapping,
} from "./csv";
import { PARK_OPS_CSV_MAX_ROWS } from "./limits";

const sites = [
  { id: "11111111-1111-4111-8111-111111111111", name: "A1" },
  { id: "22222222-2222-4222-8222-222222222222", name: "B2" },
];

describe("owner assistant CSV", () => {
  it("parses quoted commas and rejects unbalanced quotes", () => {
    const table = parseCsv('site,note\nA1,"hold, west"\n');
    assert.deepEqual(table?.headers, ["site", "note"]);
    assert.deepEqual(table?.rows, [["A1", "hold, west"]]);
    assert.equal(parseCsv('site,note\nA1,"hold\n'), null);
    const inches = parseCsv('site,note\nA1,12" pad\n');
    assert.deepEqual(inches?.rows, [["A1", '12" pad']]);
  });

  it("rejects non-csv names, spreadsheets, and oversized row counts", () => {
    assert.equal(
      inspectCsvUpload({
        filename: "rates.xlsx",
        text: "site,price\nA1,40\n",
        byteLength: 20,
      }).ok,
      false,
    );
    const zip = inspectCsvUpload({
      filename: "rates.csv",
      text: "PK\u0003\u0004not csv",
      byteLength: 12,
    });
    assert.equal(zip.ok, false);
    const pkHeader = inspectCsvUpload({
      filename: "rates.csv",
      text: "PK,price\nA1,40\n",
      byteLength: 16,
    });
    assert.equal(pkHeader.ok, true);

    const lines = ["site_name,price"];
    for (let i = 0; i < PARK_OPS_CSV_MAX_ROWS + 1; i += 1) {
      lines.push(`A1,${40 + (i % 3)}`);
    }
    const tooMany = inspectCsvUpload({
      filename: "rates.csv",
      text: `${lines.join("\n")}\n`,
      byteLength: 1000,
    });
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.reason, "too_many_rows");
  });

  it("suggests a pricing mapping and requires confirmation fields", () => {
    const inspected = inspectCsvUpload({
      filename: "rates.csv",
      text: "Site Name,Price\nA1,45\nB2,50\n",
      byteLength: 40,
    });
    assert.equal(inspected.ok, true);
    if (!inspected.ok) return;
    assert.equal(inspected.suggestedKind, "pricing");
    assert.equal(inspected.suggestedMapping.site_name, "Site Name");
    assert.equal(inspected.suggestedMapping.price_per_night_base, "Price");
    assert.equal(
      validateColumnMapping("pricing", inspected.headers, {
        site_name: "Site Name",
      }),
      "missing_pricing_value",
    );
    assert.equal(
      validateColumnMapping("pricing", inspected.headers, inspected.suggestedMapping),
      null,
    );
  });

  it("maps confirmed pricing rows and refuses an unknown site name", () => {
    const table = parseCsv("Site Name,Price\nA1,45\n");
    assert.ok(table);
    const mapped = mapCsvRows({
      kind: "pricing",
      table: table!,
      mapping: { site_name: "Site Name", price_per_night_base: "Price" },
      sites,
    });
    assert.equal(mapped.ok, true);
    if (mapped.ok) {
      assert.deepEqual(mapped.rows, [
        {
          site_id: sites[0].id,
          price_per_night_base: 45,
        },
      ]);
    }

    const duplicate = inspectCsvUpload({
      filename: "rates.csv",
      text: "Site Name,Site Name\nA1,A1\n",
      byteLength: 24,
    });
    assert.equal(duplicate.ok, false);

    const missing = mapCsvRows({
      kind: "pricing",
      table: parseCsv("Site Name,Price\nNope,45\n")!,
      mapping: { site_name: "Site Name", price_per_night_base: "Price" },
      sites,
    });
    assert.equal(missing.ok, false);
  });

  it("refuses an availability row whose site name cannot be resolved", () => {
    const mapped = mapCsvRows({
      kind: "availability",
      table: parseCsv("op,site_name,starts_on,ends_on\ncreate,Nope,2027-07-01,2027-07-03\n")!,
      mapping: {
        op: "op",
        site_name: "site_name",
        starts_on: "starts_on",
        ends_on: "ends_on",
      },
      sites,
    });
    assert.equal(mapped.ok, false);
    if (!mapped.ok) assert.equal(mapped.reason, "unresolved_site");
  });
});
