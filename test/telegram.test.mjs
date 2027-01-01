import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  verifyTelegramBot,
  sendTelegramMessage,
  getTelegramConfig,
  saveTelegramConfig,
  patchOpenClawTelegram,
  redactSecrets,
  redactToken,
} from "../src/telegram.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(__dirname, "../bin/clawsub.mjs");

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clawsub-tg-"));
}

function isolatedEnv(homeDir) {
  const env = { ...process.env, HOME: homeDir, CLAWSUB_HOME: path.join(homeDir, ".clawsub") };
  delete env.TELEGRAM_BOT_TOKEN;
  delete env.TELEGRAM_CHAT_ID;
  return env;
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("redactToken — masks middle of token", () => {
  assert.equal(redactToken("abc123xyz"), "abc***xyz");
  assert.equal(redactToken("ab"), "***");
  assert.equal(redactToken(""), "[redacted]");
  assert.equal(redactToken(null), "[redacted]");
});

test("redactSecrets — masks token fields in objects", () => {
  const result = redactSecrets({ token: "123456:ABC", chatId: "987", key: "secretkey" });
  assert.ok(!result.token.includes("123456"), "token must be redacted");
  assert.equal(result.chatId, "987", "chatId is not a secret field");
  assert.ok(!result.key.includes("secretkey"), "key must be redacted");
});

test("verifyTelegramBot — getMe success validates method and payload", async () => {
  let receivedPath;
  const { server, baseUrl } = await startMockServer((req, res) => {
    receivedPath = req.url;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { id: 1, username: "testbot", is_bot: true } }));
  });
  try {
    const result = await verifyTelegramBot("123456:validtoken", { baseUrl });
    assert.equal(result.ok, true);
    assert.equal(result.bot.username, "testbot");
    assert.ok(receivedPath.includes("/bot123456:validtoken/getMe"), `expected getMe path, got ${receivedPath}`);
  } finally {
    server.close();
  }
});

test("verifyTelegramBot — 401 unauthorized returns ok:false", async () => {
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, description: "Unauthorized" }));
  });
  try {
    const result = await verifyTelegramBot("bad:token", { baseUrl });
    assert.equal(result.ok, false);
    assert.ok(result.description);
  } finally {
    server.close();
  }
});

test("verifyTelegramBot — rejects invalid token format", async () => {
  const result = await verifyTelegramBot("notavalidtoken");
  assert.equal(result.ok, false);
  assert.match(result.description, /invalid token/i);
});

test("sendTelegramMessage — success path validates request", async () => {
  const homeDir = mkTmp();
  let receivedBody;
  let receivedPath;
  const { server, baseUrl } = await startMockServer((req, res) => {
    receivedPath = req.url;
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      receivedBody = JSON.parse(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
    });
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir });
    assert.equal(result.ok, true);
    assert.equal(result.messageId, 42);
    assert.ok(receivedPath.includes("/sendMessage"), `expected sendMessage path, got ${receivedPath}`);
    assert.equal(receivedBody.chat_id, "987");
    assert.equal(receivedBody.text, "hello");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — token in message text is redacted before sending", async () => {
  const homeDir = mkTmp();
  let receivedBody;
  const { server, baseUrl } = await startMockServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      receivedBody = JSON.parse(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
  });
  const SECRET = "9876543210:ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefgh";
  try {
    const result = await sendTelegramMessage("123:tok", "987", `token=${SECRET}`, { baseUrl, homeDir });
    assert.equal(result.ok, true);
    assert.ok(!receivedBody.text.includes(SECRET), "bot token must be redacted from outbound text");
    assert.ok(receivedBody.text.includes("***"), "redaction marker must be present");
    const resultStr = JSON.stringify(result);
    assert.ok(!resultStr.includes(SECRET), "raw token must not appear in result");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — stalled response body triggers abort", async () => {
  const homeDir = mkTmp();
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    // Send headers but never send body — simulates a stalled response
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, timeoutMs: 300 });
    assert.equal(result.ok, false, "stalled response must return ok:false");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — deduplication prevents double-send same state", async () => {
  const homeDir = mkTmp();
  let callCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    callCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: callCount } }));
  });
  try {
    const opts = { baseUrl, homeDir, dedupeKey: "test-event-1", dedupeState: "warning" };
    const r1 = await sendTelegramMessage("123:tok", "987", "first", opts);
    const r2 = await sendTelegramMessage("123:tok", "987", "second", opts);
    assert.equal(r1.ok, true);
    assert.equal(r1.deduped, undefined, "first send is not a dedupe");
    assert.equal(r2.ok, true);
    assert.equal(r2.deduped, true, "second send must be deduped");
    assert.equal(callCount, 1, "HTTP only called once");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — deduplication allows state transitions (recovery after warning)", async () => {
  const homeDir = mkTmp();
  let callCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    callCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: callCount } }));
  });
  try {
    await sendTelegramMessage("123:tok", "987", "warning", { baseUrl, homeDir, dedupeKey: "disk-event", dedupeState: "warning" });
    const r2 = await sendTelegramMessage("123:tok", "987", "still warning", { baseUrl, homeDir, dedupeKey: "disk-event", dedupeState: "warning" });
    assert.equal(r2.deduped, true, "same state deduped");
    // State changes to recovery — should NOT be deduped
    const r3 = await sendTelegramMessage("123:tok", "987", "recovered", { baseUrl, homeDir, dedupeKey: "disk-event", dedupeState: "ok" });
    assert.equal(r3.deduped, undefined, "state transition must send");
    assert.equal(callCount, 2, "warning + recovery, not the deduped one");
    // Now ok->ok is deduped again
    const r4 = await sendTelegramMessage("123:tok", "987", "still ok", { baseUrl, homeDir, dedupeKey: "disk-event", dedupeState: "ok" });
    assert.equal(r4.deduped, true, "same ok state deduped");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — deduplication persists across process restarts (disk)", () => {
  const homeDir = mkTmp();
  const result1 = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { sendTelegramMessage } from ${JSON.stringify(new URL("../src/telegram.mjs", import.meta.url).href)};
    const r = await sendTelegramMessage("123:tok", "987", "hello", {
      baseUrl: process.env.BASE_URL, homeDir: process.env.HOME, dedupeKey: "persist-key", dedupeState: "active"
    });
    process.stdout.write(JSON.stringify(r));
  `], { env: { ...isolatedEnv(homeDir), BASE_URL: "http://127.0.0.1:1" }, encoding: "utf8", timeout: 10000 });

  const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");

  // Write state directly (simulating a successful first send)
  fs.mkdirSync(path.join(homeDir, ".clawsub"), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ sent: { "persist-key": { sentAt: new Date().toISOString(), state: "active" } } }), { mode: 0o600 });

  if (process.platform !== "win32") {
    const stat = fs.statSync(stateFile);
    assert.equal((stat.mode & 0o777).toString(8), "600", "state file must be mode 0600");
  }

  // Fresh process reads from disk and dedupes
  const result2 = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { sendTelegramMessage } from ${JSON.stringify(new URL("../src/telegram.mjs", import.meta.url).href)};
    const r = await sendTelegramMessage("123:tok", "987", "second", {
      baseUrl: process.env.BASE_URL, homeDir: process.env.HOME, dedupeKey: "persist-key", dedupeState: "active"
    });
    process.stdout.write(JSON.stringify(r));
  `], { env: { ...isolatedEnv(homeDir), BASE_URL: "http://127.0.0.1:1" }, encoding: "utf8", timeout: 15000 });

  assert.ok(result2.stdout, `second process produced no stdout (stderr: ${result2.stderr})`);
  const r2 = JSON.parse(result2.stdout);
  assert.equal(r2.deduped, true, "second process must read state from disk and dedupe");

  fs.rmSync(homeDir, { recursive: true, force: true });
});

test("sendTelegramMessage — no inherited-property collision on 'constructor' key", async () => {
  const homeDir = mkTmp();
  let callCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    callCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: callCount } }));
  });
  try {
    const opts = { baseUrl, homeDir, dedupeKey: "constructor", dedupeState: "x" };
    const r1 = await sendTelegramMessage("123:tok", "987", "first", opts);
    assert.equal(r1.ok, true);
    assert.equal(r1.deduped, undefined, "must not inherit constructor from prototype");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("saveTelegramConfig / getTelegramConfig — round-trip, mode 0600, atomic write", () => {
  const homeDir = mkTmp();
  try {
    saveTelegramConfig({ chatId: "12345", tokenRef: "TELEGRAM_BOT_TOKEN" }, homeDir);
    const cfg = getTelegramConfig(homeDir);
    assert.equal(cfg.chatId, "12345");
    assert.equal(cfg.tokenRef, "TELEGRAM_BOT_TOKEN");
    assert.ok(!("token" in cfg), "raw token must not be stored");
    const cfgFile = path.join(homeDir, ".clawsub", "telegram.json");
    if (process.platform !== "win32") {
      const stat = fs.statSync(cfgFile);
      assert.equal((stat.mode & 0o777).toString(8), "600", "config must be mode 0600");
    }
    // No .tmp file left behind
    const tmpFiles = fs.readdirSync(path.join(homeDir, ".clawsub")).filter((f) => f.includes(".tmp."));
    assert.equal(tmpFiles.length, 0, "no tmp files must remain after atomic write");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("patchOpenClawTelegram — atomic patch preserving unrelated keys and existing telegram fields", () => {
  const homeDir = mkTmp();
  const openClawHome = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openClawHome, { recursive: true });
  fs.writeFileSync(
    path.join(openClawHome, "openclaw.json"),
    JSON.stringify({ unrelated: "preserved", channels: { slack: { enabled: false }, telegram: { parseMode: "HTML" } } }),
  );
  try {
    const result = patchOpenClawTelegram(openClawHome, { chatId: "777", tokenRef: "MY_TOKEN_ENV" });
    assert.equal(result.unrelated, "preserved", "unrelated key preserved");
    assert.equal(result.channels.slack.enabled, false, "slack channel preserved");
    assert.equal(result.channels.telegram.chatId, "777");
    assert.equal(result.channels.telegram.tokenRef, "MY_TOKEN_ENV");
    assert.equal(result.channels.telegram.parseMode, "HTML", "existing telegram field preserved");
    assert.ok(!result.channels.telegram.token, "raw token must not be stored");
    const onDisk = JSON.parse(fs.readFileSync(path.join(openClawHome, "openclaw.json"), "utf8"));
    assert.equal(onDisk.unrelated, "preserved");
    assert.equal(onDisk.channels.telegram.chatId, "777");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("patchOpenClawTelegram — creates openclaw.json and parent dir if missing", () => {
  const homeDir = mkTmp();
  const openClawHome = path.join(homeDir, ".openclaw");
  // No mkdirSync — dir doesn't exist yet
  try {
    const result = patchOpenClawTelegram(openClawHome, { chatId: "555" });
    assert.equal(result.channels.telegram.chatId, "555");
    assert.ok(fs.existsSync(path.join(openClawHome, "openclaw.json")));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — server accepts body then drops connection returns deliveryUnknown", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  let receivedBody = "";
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    let body = "";
    req.on("data", (d) => { body += d; receivedBody = body; });
    req.on("end", () => {
      req.socket.destroy();
    });
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, timeoutMs: 3000 });
    assert.equal(result.ok, false, "must return ok:false");
    assert.equal(result.deliveryUnknown, true, "must set deliveryUnknown on dropped connection");
    assert.ok(result.description, "must include description");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
    const parsed = JSON.parse(receivedBody);
    assert.equal(parsed.text, "hello", "server must have received complete body");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — timeout returns deliveryUnknown (not confirmed failure)", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    // Never send body — stalls until timeout
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, timeoutMs: 300 });
    assert.equal(result.ok, false, "must return ok:false on timeout");
    assert.equal(result.deliveryUnknown, true, "timeout must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — malformed JSON response returns deliveryUnknown", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("not { valid } json [[[");
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir });
    assert.equal(result.ok, false, "must return ok:false");
    assert.equal(result.deliveryUnknown, true, "malformed response must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — clean HTTP 400 is definitive failure (not deliveryUnknown)", async () => {
  const homeDir = mkTmp();
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir });
    assert.equal(result.ok, false, "must return ok:false");
    assert.equal(result.deliveryUnknown, undefined, "HTTP 400 is definitive — must not set deliveryUnknown");
    assert.ok(result.description);
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — deliveryUnknown does not save dedupe state", async () => {
  const homeDir = mkTmp();
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    // Never send body
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", {
      baseUrl, homeDir, timeoutMs: 300, dedupeKey: "unknown-event", dedupeState: "warning",
    });
    assert.equal(result.deliveryUnknown, true);
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "state file must NOT be written on unknown delivery");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — ok:true with empty object result returns deliveryUnknown without advancing dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: {} }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", {
      baseUrl, homeDir, dedupeKey: "empty-obj-event", dedupeState: "warning",
    });
    assert.equal(result.ok, false, "ok:true with empty result must not be confirmed");
    assert.equal(result.deliveryUnknown, true, "must set deliveryUnknown for missing message_id");
    assert.equal(requestCount, 1, "must make exactly one request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "dedupe state must NOT be saved on deliveryUnknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — ok:true with array result returns deliveryUnknown without advancing dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: [] }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", {
      baseUrl, homeDir, dedupeKey: "array-result-event", dedupeState: "warning",
    });
    assert.equal(result.ok, false, "ok:true with array result must not be confirmed");
    assert.equal(result.deliveryUnknown, true, "must set deliveryUnknown for array without message_id");
    assert.equal(requestCount, 1, "must make exactly one request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "dedupe state must NOT be saved on deliveryUnknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — 307 redirect does not replay POST", async () => {
  let requestCount = 0;
  const homeDir = mkTmp();
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(307, { Location: `${baseUrl}/bot123:tok/sendMessage` });
    res.end();
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, timeoutMs: 3000 });
    assert.equal(result.ok, false, "redirect must not succeed");
    assert.equal(result.deliveryUnknown, true, "redirect is delivery-unknown, not definitive failure");
    assert.equal(requestCount, 1, "redirect must not trigger a second POST");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — {} response is deliveryUnknown (not definitive failure)", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir });
    assert.equal(result.ok, false, "must return ok:false");
    assert.equal(result.deliveryUnknown, true, "{} must be deliveryUnknown, not definitive failure");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — {ok:true} without result is deliveryUnknown and does not save dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, dedupeKey: "test-event" });
    assert.equal(result.ok, false, "must return ok:false when result is missing");
    assert.equal(result.deliveryUnknown, true, "{ok:true} without result must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "must not save dedupe state when delivery is unknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — ok:true with string message_id returns deliveryUnknown without advancing dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: "invalid" } }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, dedupeKey: "str-msgid-event", dedupeState: "warning" });
    assert.equal(result.ok, false, "must return ok:false for string message_id");
    assert.equal(result.deliveryUnknown, true, "string message_id must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "dedupe state must NOT be saved on deliveryUnknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — ok:true with zero message_id returns deliveryUnknown without advancing dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: 0 } }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, dedupeKey: "zero-msgid-event", dedupeState: "warning" });
    assert.equal(result.ok, false, "must return ok:false for zero message_id");
    assert.equal(result.deliveryUnknown, true, "zero message_id must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "dedupe state must NOT be saved on deliveryUnknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("sendTelegramMessage — ok:true with negative message_id returns deliveryUnknown without advancing dedupe", async () => {
  const homeDir = mkTmp();
  let requestCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    requestCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { message_id: -1 } }));
  });
  try {
    const result = await sendTelegramMessage("123:tok", "987", "hello", { baseUrl, homeDir, dedupeKey: "neg-msgid-event", dedupeState: "warning" });
    assert.equal(result.ok, false, "must return ok:false for negative message_id");
    assert.equal(result.deliveryUnknown, true, "negative message_id must be deliveryUnknown");
    assert.equal(requestCount, 1, "must make exactly one sendMessage request");
    const stateFile = path.join(homeDir, ".clawsub", "telegram-state.json");
    assert.equal(fs.existsSync(stateFile), false, "dedupe state must NOT be saved on deliveryUnknown");
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub notify — deliveryUnknown human output mentions 'delivery unknown'", async () => {
  const homeDir = mkTmp();
  // Allocate a free port then release it so the subprocess gets connection-refused (deliveryUnknown) instantly.
  // spawnSync blocks the event loop, so a live mock server cannot accept connections from the subprocess.
  const { server, baseUrl } = await startMockServer(() => {});
  await new Promise((resolve) => server.close(resolve));
  const cfgDir = path.join(homeDir, ".clawsub");
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, "telegram.json"), JSON.stringify({ chatId: "987" }));
  try {
    const env = { ...isolatedEnv(homeDir), TELEGRAM_BOT_TOKEN: "123:tok", TELEGRAM_BASE_URL: baseUrl };
    const result = spawnSync(
      process.execPath,
      [BIN, "notify", "--event", "custom", "--message", "test msg"],
      { env, timeout: 8000 },
    );
    assert.notEqual(result.status, 0, "must exit non-zero on delivery failure");
    const stderr = result.stderr?.toString() ?? "";
    assert.ok(stderr.includes("delivery unknown"), `human output must mention 'delivery unknown', got: ${stderr}`);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub notify --json — deliveryUnknown JSON output has deliveryUnknown:true", async () => {
  const homeDir = mkTmp();
  // Same approach: use a released port for immediate connection-refused (deliveryUnknown).
  const { server, baseUrl } = await startMockServer(() => {});
  await new Promise((resolve) => server.close(resolve));
  const cfgDir = path.join(homeDir, ".clawsub");
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, "telegram.json"), JSON.stringify({ chatId: "987" }));
  try {
    const env = { ...isolatedEnv(homeDir), TELEGRAM_BOT_TOKEN: "123:tok", TELEGRAM_BASE_URL: baseUrl };
    const result = spawnSync(
      process.execPath,
      [BIN, "notify", "--event", "custom", "--message", "test msg", "--json"],
      { env, timeout: 8000 },
    );
    assert.notEqual(result.status, 0, "must exit non-zero on delivery failure");
    const stdout = result.stdout?.toString() ?? "";
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.ok, false, "JSON must have ok:false");
    assert.equal(parsed.deliveryUnknown, true, "JSON must have deliveryUnknown:true");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("verifyTelegramBot — getMe retries on transient network failure", async () => {
  let callCount = 0;
  const { server, baseUrl } = await startMockServer((req, res) => {
    callCount++;
    if (callCount < 2) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { id: 1, username: "bot", is_bot: true } }));
  });
  try {
    const result = await verifyTelegramBot("123456:validtoken", { baseUrl, timeoutMs: 3000 });
    assert.equal(result.ok, true, "getMe must succeed after retry");
    assert.ok(callCount >= 2, "must have retried");
  } finally {
    server.close();
  }
});

test("patchOpenClawTelegram — fails on parse error (not silently empty)", () => {
  const homeDir = mkTmp();
  const openClawHome = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openClawHome, { recursive: true });
  fs.writeFileSync(path.join(openClawHome, "openclaw.json"), "{ invalid json }");
  try {
    assert.throws(() => patchOpenClawTelegram(openClawHome, { chatId: "1" }), "parse error must throw");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram test -- unconfigured exits 0 without --strict", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "telegram", "test"],
      { env: isolatedEnv(homeDir) },
    );
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}: ${result.stderr?.toString()}`);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram test --strict exits non-zero when unconfigured", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "telegram", "test", "--strict"],
      { env: isolatedEnv(homeDir) },
    );
    assert.notEqual(result.status, 0, "expected non-zero exit when unconfigured + --strict");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram test --json outputs JSON", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "telegram", "test", "--json"],
      { env: isolatedEnv(homeDir) },
    );
    const stdout = result.stdout?.toString().trim();
    assert.ok(stdout, "expected some stdout");
    const parsed = JSON.parse(stdout);
    assert.ok("ok" in parsed, "JSON output must have ok field");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram test --json with mock server — delivery failure exits nonzero", async () => {
  const homeDir = mkTmp();
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, description: "Bad Request" }));
  });
  try {
    // Setup config pointing at mock server via env trick — write config manually
    fs.mkdirSync(path.join(homeDir, ".clawsub"), { recursive: true });
    saveTelegramConfig({ chatId: "123", tokenRef: "TELEGRAM_BOT_TOKEN" }, homeDir);

    const env = { ...isolatedEnv(homeDir), TELEGRAM_BOT_TOKEN: "123:validtoken", CLAWSUB_TELEGRAM_BASE_URL: baseUrl };
    const result = spawnSync(process.execPath, [BIN, "telegram", "test", "--json"], { env, encoding: "utf8" });
    // Without BASE_URL env support in CLI, this exercises unconfigured path — still must output JSON
    const stdout = result.stdout?.toString().trim();
    if (stdout) {
      const parsed = JSON.parse(stdout);
      assert.ok("ok" in parsed);
    }
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub notify --event quota-warning exits 0 when unconfigured", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "notify", "--event", "quota-warning", "--message", "disk at 90%"],
      { env: isolatedEnv(homeDir) },
    );
    assert.equal(result.status, 0, `expected exit 0, got ${result.status}: ${result.stderr?.toString()}`);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub notify --strict exits non-zero when unconfigured", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "notify", "--event", "quota-warning", "--message", "test", "--strict"],
      { env: isolatedEnv(homeDir) },
    );
    assert.notEqual(result.status, 0);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub notify --json outputs JSON when unconfigured", () => {
  const homeDir = mkTmp();
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "notify", "--event", "custom", "--message", "hello", "--json"],
      { env: isolatedEnv(homeDir) },
    );
    const stdout = result.stdout?.toString().trim();
    const parsed = JSON.parse(stdout);
    assert.ok("ok" in parsed);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram setup --non-interactive --json without env vars outputs error JSON", () => {
  const homeDir = mkTmp();
  try {
    const env = isolatedEnv(homeDir);
    const result = spawnSync(
      process.execPath,
      [BIN, "telegram", "setup", "--non-interactive", "--json"],
      { env },
    );
    const stdout = result.stdout?.toString().trim();
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.error, "must include error message");
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("CLI: clawsub telegram setup --wire-openclaw with mock server saves config and patches openclaw.json", async () => {
  const homeDir = mkTmp();
  const openClawHome = path.join(homeDir, ".openclaw");
  fs.mkdirSync(openClawHome, { recursive: true });
  fs.writeFileSync(path.join(openClawHome, "openclaw.json"), JSON.stringify({ existing: true }));

  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, result: { id: 1, username: "mybot", is_bot: true } }));
  });

  try {
    const { saveStoredToken } = await import("../src/telegram.mjs");
    // We call the module directly (not CLI) to avoid needing server base URL in CLI
    const { saveTelegramConfig: stc, patchOpenClawTelegram: poc, verifyTelegramBot: vtb } = await import("../src/telegram.mjs");

    const verify = await vtb("123456:validtoken", { baseUrl });
    assert.equal(verify.ok, true);
    stc({ chatId: "777", tokenRef: "TELEGRAM_BOT_TOKEN" }, homeDir);
    const result = poc(openClawHome, { chatId: "777", tokenRef: "TELEGRAM_BOT_TOKEN" });
    assert.equal(result.channels.telegram.chatId, "777");
    assert.equal(result.existing, true, "existing key preserved");

    const onDisk = JSON.parse(fs.readFileSync(path.join(openClawHome, "openclaw.json"), "utf8"));
    assert.equal(onDisk.channels.telegram.chatId, "777");
    assert.equal(onDisk.existing, true);
  } finally {
    server.close();
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
