import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isQuotaError, parseResetTime } from "../src/quota.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_DIR = join(__dirname, "fixtures/cli-errors/real");

function loadFixture(name) {
  return readFileSync(join(REAL_DIR, name), "utf8").trim();
}

describe("quota: real CLI error strings", () => {
  it("detects 5h limit with middle-dot separator (fixture 1)", () => {
    const msg = loadFixture("claude-5h-limit-1.txt");
    assert.ok(msg.includes("5-hour limit"), "fixture contains 5-hour limit");
    assert.ok(isQuotaError(msg), "isQuotaError should return true");
  });

  it("detects 5h limit with middle-dot separator (fixture 2)", () => {
    const msg = loadFixture("claude-5h-limit-2.txt");
    assert.ok(isQuotaError(msg), "isQuotaError should return true");
  });

  it("parses reset time from fixture 1 (3:20pm America/New_York)", { todo: "TODO(timezone-parser): parseResetTime does not yet convert timezone-qualified times to UTC" }, () => {
    const msg = loadFixture("claude-5h-limit-1.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = parseResetTime(msg, now);
    assert.ok(result !== null, "parseResetTime should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
    assert.equal(result.toISOString(), "2026-11-28T20:20:00.000Z", "3:20pm EST → 20:20 UTC");
  });

  it("parses reset time from fixture 2 (2:20pm America/New_York)", { todo: "TODO(timezone-parser): parseResetTime does not yet convert timezone-qualified times to UTC" }, () => {
    const msg = loadFixture("claude-5h-limit-2.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = parseResetTime(msg, now);
    assert.ok(result !== null, "parseResetTime should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
    assert.equal(result.toISOString(), "2026-11-28T19:20:00.000Z", "2:20pm EST → 19:20 UTC");
  });

  it("two fixtures produce different reset times", { todo: "TODO(timezone-parser): depends on timezone-aware parseResetTime" }, () => {
    const msg1 = loadFixture("claude-5h-limit-1.txt");
    const msg2 = loadFixture("claude-5h-limit-2.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const r1 = parseResetTime(msg1, now);
    const r2 = parseResetTime(msg2, now);
    assert.ok(r1 !== null, "fixture 1 parse should not be null");
    assert.ok(r2 !== null, "fixture 2 parse should not be null");
    assert.equal(r1.getTime() - r2.getTime(), 60 * 60 * 1000, "1h difference in reset times");
  });
});
