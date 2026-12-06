import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CAMPGROUND_SORT_KEYS } from "./campground-search";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const smokeSqlPath = path.join(
  root,
  "supabase/tests/search_rpc_sort_smoke.sql",
);

describe("search RPC sort-key smoke sync", () => {
  it("keeps SQL sort_keys aligned with CAMPGROUND_SORT_KEYS", () => {
    const sql = readFileSync(smokeSqlPath, "utf8");
    // [\s\S] instead of /s — tsconfig target is ES2017.
    const match = sql.match(/sort_keys\s+text\[\]\s*:=\s*ARRAY\[([\s\S]*?)\]/);
    assert.ok(match, "sort_keys ARRAY literal missing from smoke SQL");
    const sqlKeys = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(
      sqlKeys.length > 0,
      "SQL sort_keys parsed empty — check ARRAY literal in smoke SQL",
    );
    assert.ok(
      CAMPGROUND_SORT_KEYS.length > 0,
      "CAMPGROUND_SORT_KEYS must be non-empty",
    );
    assert.deepEqual(
      [...sqlKeys].sort(),
      [...CAMPGROUND_SORT_KEYS].sort(),
      "Update supabase/tests/search_rpc_sort_smoke.sql when CAMPGROUND_SORT_KEYS changes",
    );
  });
});
