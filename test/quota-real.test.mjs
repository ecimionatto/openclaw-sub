import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isQuotaError, computeCooldownUntil } from "../src/quota.mjs";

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

  it("parses reset time from fixture 1 (3:20pm)", () => {
    const msg = loadFixture("claude-5h-limit-1.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = computeCooldownUntil(msg, now);
    assert.ok(result !== null, "computeCooldownUntil should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
    assert.ok(result > now, "cooldown should be in the future");
  });

  it("parses reset time from fixture 2 (2:20pm)", () => {
    const msg = loadFixture("claude-5h-limit-2.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = computeCooldownUntil(msg, now);
    assert.ok(result !== null, "computeCooldownUntil should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
  });

  it("two fixtures produce different reset times", () => {
    const msg1 = loadFixture("claude-5h-limit-1.txt");
    const msg2 = loadFixture("claude-5h-limit-2.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const r1 = computeCooldownUntil(msg1, now);
    const r2 = computeCooldownUntil(msg2, now);
    if (r1 !== null && r2 !== null) {
      assert.notEqual(r1.getTime(), r2.getTime(), "1h difference in reset times");
    }
  });
});
