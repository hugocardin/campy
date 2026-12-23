import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CAMPGROUND_SORT_KEYS } from "./campground-search";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const smokeSqlPath = path.join(
  root,
  "supabase/tests/search_rpc_sort_smoke.sql",
);
const fixtureDir = path.join(
  root,
  "supabase/tests/fixtures/search-rpc-smoke",
);
const watermarkPath = path.join(fixtureDir, "MIGRATION_WATERMARK");
const migrationsDir = path.join(root, "supabase/migrations");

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

  it("keeps MIGRATION_WATERMARK so --local can apply newer branch migrations", () => {
    const raw = readFileSync(watermarkPath, "utf8").trim();
    assert.match(
      raw,
      /^\d{14}$/,
      "MIGRATION_WATERMARK must be a 14-digit migration version",
    );
    const versions = readdirSync(migrationsDir)
      .map((name) => {
        const m = /^(\d{14})_/.exec(name);
        return m ? m[1] : null;
      })
      .filter((v): v is string => v !== null);
    assert.ok(versions.length > 0, "supabase/migrations must contain SQL files");
    // Refresh writes live schema_migrations max that has a matching file.
    assert.ok(
      versions.includes(raw),
      `MIGRATION_WATERMARK ${raw} missing from supabase/migrations — re-run refresh-search-rpc-smoke-fixture.sh`,
    );
  });

  it("exercises defaulted p_adults / p_child_ages on both search RPCs", () => {
    const sql = readFileSync(smokeSqlPath, "utf8");
    assert.match(
      sql,
      /p_adults\s*:=\s*2/,
      "search smoke must pass p_adults so the #162 party signature is called",
    );
    assert.match(
      sql,
      /p_child_ages\s*:=\s*ARRAY\[4,\s*9\]::smallint\[\]/,
      "search smoke must pass p_child_ages so the #162 party signature is called",
    );
    assert.match(
      sql,
      /search_campgrounds\(text,text\[\],smallint\[\],boolean,boolean,boolean,text,numeric,text,text\[\],numeric,text\[\],text,text,integer,date,date,integer,integer,smallint\[\],integer,text\)/,
      "search smoke service_role check must use the single search_campgrounds signature",
    );
    assert.match(
      sql,
      /search_campgrounds_near\(double precision,double precision,double precision,text,text\[\],smallint\[\],boolean,boolean,boolean,text,numeric,text,text\[\],numeric,text\[\],text,text,integer,date,date,integer,integer,smallint\[\],integer,text\)/,
      "search smoke service_role check must use the single search_campgrounds_near signature",
    );
  });

  it("exercises defaulted p_pets on both search RPCs", () => {
    const sql = readFileSync(smokeSqlPath, "utf8");
    assert.match(
      sql,
      /p_pets\s*:=\s*1/,
      "search smoke must pass p_pets so the #165 pet signature is called",
    );
    assert.match(
      sql,
      /p_pets omitted or zero must keep the prior min price/,
      "search smoke must assert omitted and zero pets keep prior card prices",
    );
  });

  it("keeps extensions.* in the public dump (prod layout; no rewrite to public)", () => {
    const sql = readFileSync(path.join(fixtureDir, "03_public.sql"), "utf8");
    assert.match(
      sql,
      /\bextensions\.(unaccent|gin_trgm_ops|word_similarity)/,
      "public dump should retain extensions.* qualifiers for raw migration apply",
    );
    assert.doesNotMatch(
      sql,
      /\bpublic\.gin_trgm_ops\b/,
      "do not rewrite gin_trgm_ops into public — bootstrap installs it in extensions",
    );
  });
});
