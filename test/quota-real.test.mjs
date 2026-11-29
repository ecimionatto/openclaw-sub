import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, test } from "node:test";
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

  it("parses reset time from fixture 1 (3:20pm America/New_York)", () => {
    const msg = loadFixture("claude-5h-limit-1.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = parseResetTime(msg, now);
    assert.ok(result !== null, "parseResetTime should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
    assert.equal(result.toISOString(), "2026-11-28T20:20:00.000Z", "3:20pm EST → 20:20 UTC");
  });

  it("parses reset time from fixture 2 (2:20pm America/New_York)", () => {
    const msg = loadFixture("claude-5h-limit-2.txt");
    const now = new Date("2026-11-28T12:00:00Z");
    const result = parseResetTime(msg, now);
    assert.ok(result !== null, "parseResetTime should return a Date, got null");
    assert.ok(result instanceof Date, "result should be a Date");
    assert.equal(result.toISOString(), "2026-11-28T19:20:00.000Z", "2:20pm EST → 19:20 UTC");
  });

  it("two fixtures produce different reset times", () => {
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

// All `now` values are fixed UTC instants so tests are deterministic regardless of local TZ.

test("parseResetTime timezone: same-day reset before cutoff (America/New_York EST)", () => {
  // Nov 25 2026 10:00 UTC = 05:00 EST, before 3:20pm EST
  const now = new Date("2026-11-25T10:00:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 3:20pm (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // 3:20pm EST (UTC-5) = 20:20 UTC
  assert.equal(result.toISOString(), "2026-11-25T20:20:00.000Z");
  assert.ok(result.getTime() > now.getTime(), "result must be after now");
});

test("parseResetTime timezone: same-day reset after cutoff rolls to next day (America/New_York EST)", () => {
  // Nov 25 2026 22:00 UTC = 17:00 EST, after 3:20pm EST
  const now = new Date("2026-11-25T22:00:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 3:20pm (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // next day 3:20pm EST = 2026-11-26T20:20Z
  assert.equal(result.toISOString(), "2026-11-26T20:20:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: weekly reset finds next Monday (America/New_York EST)", () => {
  // Nov 29 2026 10:00 UTC = 05:00 EST Sunday
  const now = new Date("2026-11-29T10:00:00Z");
  const result = parseResetTime(
    "You've hit your weekly limit. resets Mon 3:20am (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // Monday Nov 30 3:20am EST (UTC-5) = 08:20 UTC
  assert.equal(result.toISOString(), "2026-11-30T08:20:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: weekly reset – same Monday, reset still ahead (America/New_York EST)", () => {
  // Nov 30 2026 06:00 UTC = 01:00 EST Monday, before 3:20am reset
  const now = new Date("2026-11-30T06:00:00Z");
  const result = parseResetTime(
    "You've hit your weekly limit. resets Mon 3:20am (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // Same Monday Nov 30 3:20am EST = 08:20 UTC
  assert.equal(result.toISOString(), "2026-11-30T08:20:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: weekly reset – same Monday but past reset time → next Monday (America/New_York EST)", () => {
  // Nov 30 2026 09:00 UTC = 04:00 EST Monday, after 3:20am reset
  const now = new Date("2026-11-30T09:00:00Z");
  const result = parseResetTime(
    "You've hit your weekly limit. resets Mon 3:20am (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // Next Monday Dec 7 3:20am EST = 08:20 UTC
  assert.equal(result.toISOString(), "2026-12-07T08:20:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: DST spring-forward – 3:00am on March 8 2026 (America/New_York)", () => {
  // March 8 2026 06:30 UTC = 01:30 EST, before the 02:00→03:00 spring-forward at 07:00Z
  const now = new Date("2026-03-08T06:30:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 3:00am (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // 3:00am EDT (UTC-4) = 07:00 UTC (first valid instant after the gap)
  assert.equal(result.toISOString(), "2026-03-08T07:00:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime: unrecognised parenthesised suffix falls back to local-time (time-of-day)", () => {
  // "in 2 hours" is not a valid IANA timezone; should not throw, falls back to local time
  const now = new Date(2026, 10, 25, 10, 0, 0); // 10:00 local
  const result = parseResetTime("resets 3pm (in 2 hours)", now);
  assert.ok(result, "should return a date without throwing");
  assert.equal(result.getHours(), 15, "should use local 3pm");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime: unrecognised parenthesised suffix falls back to local-time (weekday)", () => {
  // "UTC+2" is not a valid IANA timezone; should not throw, falls back to local weekday logic
  const now = new Date(2026, 10, 25, 10, 0, 0); // Nov 25 2026 local (Wednesday)
  const result = parseResetTime("resets Mon 12:00am (UTC+2)", now);
  assert.ok(result, "should return a date without throwing");
  assert.equal(result.getDay(), 1, "should be Monday");
  assert.equal(result.getHours(), 0);
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: DST fall-back – second occurrence is after now (America/New_York)", () => {
  // Nov 1 2026 06:00Z = 01:00 EST (after the 02:00EDT→01:00EST fall-back at 06:00Z)
  // 1:30am EDT (05:30Z) already passed; 1:30am EST (06:30Z) is still ahead
  const now = new Date("2026-11-01T06:00:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 1:30am (America/New_York)",
    now
  );
  assert.ok(result, "should return a date");
  // Should pick 06:30Z (the EST occurrence on the same day), not next-day 06:30Z
  assert.equal(result.toISOString(), "2026-11-01T06:30:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: DST fall-back – first occurrence chosen for eastern zone (Europe/London)", () => {
  // Oct 25 2026: Europe/London fall-back at 01:00 BST (00:00Z); clocks go back to 00:00 GMT
  // 01:30 BST = 2026-10-25T00:30:00Z (first), 01:30 GMT = 2026-10-25T01:30:00Z (second)
  // now = 2026-10-25T00:00:00Z — before both occurrences; must pick the earlier one
  const now = new Date("2026-10-25T00:00:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 1:30am (Europe/London)",
    now
  );
  assert.ok(result, "should return a date");
  assert.equal(result.toISOString(), "2026-10-25T00:30:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: DST fall-back – first occurrence chosen for eastern zone (Europe/Berlin)", () => {
  // Oct 25 2026: Europe/Berlin fall-back at 03:00 CEST (01:00Z); clocks go back to 02:00 CET
  // 02:30 CEST = 2026-10-25T00:30:00Z (first), 02:30 CET = 2026-10-25T01:30:00Z (second)
  // now = 2026-10-25T00:00:00Z — before both occurrences; must pick the earlier one
  const now = new Date("2026-10-25T00:00:00Z");
  const result = parseResetTime(
    "You've hit your 5-hour limit · resets 2:30am (Europe/Berlin)",
    now
  );
  assert.ok(result, "should return a date");
  assert.equal(result.toISOString(), "2026-10-25T00:30:00.000Z");
  assert.ok(result.getTime() > now.getTime());
});

test("parseResetTime timezone: no-zone fallback preserves local-time behavior", () => {
  // Regression guard: without a timezone, existing logic is unchanged
  // now = Nov 25 2026 16:00 local – same as existing clawsub.test weekday test
  const now = new Date(2026, 10, 25, 16, 0);
  const result = parseResetTime(
    "You've hit your weekly limit. Resets Mon 12:00am.",
    now
  );
  assert.ok(result, "should return a date");
  assert.equal(result.getDay(), 1, "should be a Monday");
  assert.equal(result.getHours(), 0);
  assert.equal(result.getMinutes(), 0);
  assert.ok(result > now);
});
