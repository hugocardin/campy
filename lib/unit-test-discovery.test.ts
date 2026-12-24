import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function collectTestFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".next" ||
      entry.name === ".git"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      acc.push(path.relative(root, full));
    }
  }
  return acc;
}

describe("unit test discovery", () => {
  it("runs npm test through automatic *.test.ts discovery", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts?: { test?: string };
    };
    const testScript = pkg.scripts?.test ?? "";
    assert.equal(
      testScript,
      "scripts/run-unit-tests.sh",
      "package.json test script must discover *.test.ts files instead of listing them",
    );
    assert.doesNotMatch(
      testScript,
      /\.test\.ts/,
      "package.json test script must not hardcode test file paths",
    );
  });

  it("finds the repository TypeScript tests the runner is meant to execute", () => {
    const files = collectTestFiles(root).sort();
    assert.ok(files.length > 0, "expected at least one *.test.ts file");
    assert.ok(
      files.includes("lib/unit-test-discovery.test.ts"),
      "discovery test itself must be visible to the glob",
    );
    assert.ok(
      files.includes("lib/search-rpc-sort-smoke-sync.test.ts"),
      "search smoke sync test must stay discoverable",
    );
  });

  it("keeps SQL smoke files named *_smoke.sql so the sequential runner finds them", () => {
    const sqlDir = path.join(root, "supabase/tests");
    const smokes = readdirSync(sqlDir)
      .filter((name) => name.endsWith("_smoke.sql"))
      .sort();
    assert.ok(smokes.includes("search_rpc_sort_smoke.sql"));
    assert.ok(smokes.includes("occupancy_rpc_smoke.sql"));
    assert.ok(smokes.includes("age_bands_smoke.sql"));
    assert.ok(smokes.includes("bookings_and_holds_smoke.sql"));
    assert.ok(smokes.includes("search_rpc_filters_smoke.sql"));
    assert.ok(smokes.includes("pet_fees_smoke.sql"));
    assert.ok(smokes.includes("security_advisor_smoke.sql"));
    assert.ok(smokes.includes("country_config_smoke.sql"));
    assert.ok(smokes.includes("messaging_smoke.sql"));
    assert.ok(smokes.includes("message_email_alerts_smoke.sql"));
    assert.ok(smokes.includes("guest_assistant_smoke.sql"));
    const runner = readFileSync(path.join(root, "scripts/sql-smoke.sh"), "utf8");
    assert.match(runner, /\*_smoke\.sql/);
    const ci = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /scripts\/sql-smoke\.sh --local/);
  });
});
