import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-docs.mjs", import.meta.url));

function run(root, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, root], {
    env: { ...process.env, CLAWSUB_REGISTRY_STATUS: "published", ...env },
    encoding: "utf8",
  });
}

function makeTree(files) {
  const dir = mkdtempSync(join(tmpdir(), "check-docs-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test("passes on a valid doc with H1 and no issues", () => {
  const dir = makeTree({ "README.md": "# Hello\n\nThis is a valid doc.\n" });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("fails when README.md has no H1", () => {
  const dir = makeTree({ "README.md": "## No H1 here\n\nBody text.\n" });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("fails when doc has a broken relative link", () => {
  const dir = makeTree({ "docs/guide.md": "# Guide\n\nSee [missing](./nonexistent.md).\n" });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken relative link"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("passes when relative link target exists", () => {
  const dir = makeTree({
    "docs/guide.md": "# Guide\n\nSee [other](./other.md).\n",
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("fails on bare npx openclaw-sub when package is 404", () => {
  const dir = makeTree({
    "docs/install.md":
      "# Install\n\nRun `npx openclaw-sub` to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("bare"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("passes bare npx openclaw-sub when package is published", () => {
  const dir = makeTree({
    "docs/install.md":
      "# Install\n\nRun `npx openclaw-sub` to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "published" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("fails on banned hype phrase", () => {
  const dir = makeTree({
    "docs/pitch.md": "# About\n\nThis is a revolutionary tool.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("banned phrase"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("fails on multiple violations in one file", () => {
  const dir = makeTree({
    "docs/bad.md": "## Missing H1\n\nThis seamlessly integrates.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
    assert.ok(r.stderr.includes("banned phrase"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("external links are not checked for existence", () => {
  const dir = makeTree({
    "docs/links.md":
      "# Links\n\nSee [external](https://example.com/does-not-exist).\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("link with valid fragment passes", () => {
  const dir = makeTree({
    "docs/main.md": "# Main\n\nSee [section](./other.md#my-section).\n",
    "docs/other.md": "# Other\n\n## My Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("link with broken fragment fails", () => {
  const dir = makeTree({
    "docs/main.md": "# Main\n\nSee [section](./other.md#nonexistent).\n",
    "docs/other.md": "# Other\n\n## My Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken fragment"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("no markdown files exits 0 with info message", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-docs-empty-"));
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("nothing to check"), r.stdout);
  } finally {
    cleanup(dir);
  }
});

test("ci.yml wires check-docs via check-docs.mjs script", () => {
  const ci = readFileSync(
    fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)),
    "utf8"
  );
  assert.ok(ci.includes("check-docs.mjs"), "ci.yml must call check-docs.mjs");
});

test("H1 inside a fenced code block does not satisfy H1 requirement", () => {
  const dir = makeTree({
    "docs/no-h1.md": "## Not an H1\n\n```sh\n# This is a shell comment\n```\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("Setext H1 satisfies H1 requirement", () => {
  const dir = makeTree({
    "docs/setext.md": "My Title\n========\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("titled link with existing target passes", () => {
  const dir = makeTree({
    "docs/guide.md": '# Guide\n\nSee [other](./other.md "The Other Doc").\n',
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("reference-style link with existing target passes", () => {
  const dir = makeTree({
    "docs/ref.md": "# Ref\n\nSee [guide][g].\n\n[g]: ./other.md\n",
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase inside tilde-fenced code block is not flagged", () => {
  const dir = makeTree({
    "docs/example.md":
      "# Example\n\n~~~sh\necho 'seamlessly integrated'\n~~~\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase in link URL is not flagged", () => {
  const dir = makeTree({
    "docs/links.md":
      "# Links\n\nSee [example](https://seamlessly.example.com/page).\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("npx openclaw-sub-helper is not flagged as bare npx", () => {
  const dir = makeTree({
    "docs/install.md": "# Install\n\nRun `npx openclaw-sub-helper` to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("npx with quoted openclaw-sub is flagged when package is 404", () => {
  const dir = makeTree({
    "docs/install.md": '# Install\n\nRun `npx "openclaw-sub"` to get started.\n',
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("bare"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("npx with single-quoted openclaw-sub@latest is flagged when package is 404", () => {
  const dir = makeTree({
    "docs/install.md": "# Install\n\nRun npx 'openclaw-sub@latest' to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("bare"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("npx openclaw-sub.js is not flagged as bare npx", () => {
  const dir = makeTree({
    "docs/install.md": "# Install\n\nRun npx openclaw-sub.js to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("H1 inside HTML comment does not satisfy H1 requirement", () => {
  const dir = makeTree({
    "docs/no-h1.md": "<!--\n# Hidden H1\n-->\n\n## Visible H2\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("ATX H1 with up to three leading spaces is accepted", () => {
  const dir = makeTree({
    "docs/indented.md": "   # Hello World\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("H1 inside indented fence does not satisfy H1 requirement", () => {
  const dir = makeTree({
    "docs/no-h1.md": "## Not an H1\n\n  ```sh\n  # shell comment\n  ```\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("titled link with broken target fails", () => {
  const dir = makeTree({
    "docs/guide.md": '# Guide\n\nSee [missing](./nonexistent.md "Title").\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken relative link"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("link with single-quoted title and broken target fails", () => {
  const dir = makeTree({
    "docs/guide.md": "# Guide\n\nSee [missing](./nonexistent.md 'Title').\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken relative link"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("reference-style link with broken target fails", () => {
  const dir = makeTree({
    "docs/ref.md": "# Ref\n\nSee [guide][g].\n\n[g]: ./missing.md\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken relative link"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("shortcut reference with broken target fails", () => {
  const dir = makeTree({
    "docs/shortcut.md": "# Guide\n\nSee [Guide].\n\n[Guide]: ./missing.md\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken relative link"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("shortcut reference with existing target passes", () => {
  const dir = makeTree({
    "docs/shortcut.md": "# Guide\n\nSee [Guide].\n\n[Guide]: ./other.md\n",
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("link-shaped text inside inline code is not checked", () => {
  const dir = makeTree({
    "docs/guide.md": "# Guide\n\nUse `[text](./missing.md)` for links.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("same-document fragment that exists passes", () => {
  const dir = makeTree({
    "docs/guide.md":
      "# Guide\n\nSee [section](#my-section).\n\n## My Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("same-document fragment that is missing fails", () => {
  const dir = makeTree({
    "docs/guide.md":
      "# Guide\n\nSee [section](#nonexistent-section).\n\n## My Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken fragment"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("cross-document fragment to Setext H2 passes", () => {
  const dir = makeTree({
    "docs/main.md": "# Main\n\nSee [section](./other.md#my-section).\n",
    "docs/other.md": "# Other\n\nMy Section\n----------\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("cross-document fragment to duplicate heading passes", () => {
  const dir = makeTree({
    "docs/main.md": "# Main\n\nSee [second](./other.md#my-section-1).\n",
    "docs/other.md":
      "# Other\n\n## My Section\n\nFirst.\n\n## My Section\n\nSecond.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("heading inside HTML comment does not create an anchor", () => {
  const dir = makeTree({
    "docs/main.md": "# Main\n\nSee [section](./other.md#hidden).\n",
    "docs/other.md": "# Other\n\n<!--\n## Hidden\n-->\n\n## Visible\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("broken fragment"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase in HTML comment is not flagged", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\n<!-- This is revolutionary -->\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase in indented code block is not flagged", () => {
  const dir = makeTree({
    "docs/example.md":
      "# Example\n\nSome content.\n\n    echo 'seamlessly integrated'\n\nMore content.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase in reference-definition URL is not flagged", () => {
  const dir = makeTree({
    "docs/links.md":
      "# Links\n\n[Example][ex].\n\n[ex]: https://seamlessly.example.com/page\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- cs35-registry.mjs negative fixtures ---

test("npx openclaw-sub/path is not flagged as bare npx", () => {
  const dir = makeTree({
    "docs/install.md": "# Install\n\nRun npx openclaw-sub/path to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("npx 'openclaw-sub/path' is not flagged as bare npx", () => {
  const dir = makeTree({
    "docs/install.md": "# Install\n\nRun npx 'openclaw-sub/path' to get started.\n",
  });
  try {
    const r = run(dir, { CLAWSUB_REGISTRY_STATUS: "404" });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- stripFencedCode: empty / EOF / over-long closing fences ---

test("empty fenced code block does not expose content", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\n```\n```\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("EOF-unclosed fence blanks content (content in unclosed fence not checked)", () => {
  const dir = makeTree({
    // The H1 is before the unclosed fence; the fence content is not an H1
    "docs/example.md": "# Example\n\n```sh\n# shell comment\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("closing fence with more backticks than opening closes the block", () => {
  const dir = makeTree({
    // 3-backtick open, 4-backtick close — should be treated as closed
    "docs/example.md": "# Example\n\n```\ncode\n````\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("closing fence with trailing text does not close the block", () => {
  const dir = makeTree({
    // The trailing word after ``` means it is NOT a closing fence per CommonMark;
    // the fence extends to EOF — the content inside should be blanked, not checked.
    // No banned phrase or broken link should leak from inside the fence.
    "docs/example.md": "# Example\n\n```\nseamlessly integrated\n``` end\nContent.\n",
  });
  try {
    const r = run(dir);
    // "seamlessly" in the fence content should NOT be flagged
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- H1 check: 4-space indented code, tab ATX separator ---

test("4-space indented code followed by === does not satisfy Setext H1", () => {
  const dir = makeTree({
    "docs/no-h1.md": "## Not an H1\n\n    some code\n====\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing top-level H1"), r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("ATX H1 with tab separator is accepted", () => {
  const dir = makeTree({
    "docs/tab-heading.md": "#\tHello World\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- Link parsing: exclude comments and code spans ---

test("broken link inside HTML comment is not flagged", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\n<!--\nSee [missing](./nonexistent.md).\n-->\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("link-shaped text inside multi-backtick code span is not checked", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\nUse `` [text](./missing.md) `` as an example.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("ref def inside HTML comment does not resolve shortcut links", () => {
  const dir = makeTree({
    // [ex] is defined only inside a comment; [ex] shortcut in prose should not resolve
    "docs/example.md":
      "# Example\n\nSee [ex].\n\n<!--\n[ex]: ./missing.md\n-->\n\nContent.\n",
  });
  try {
    const r = run(dir);
    // [ex] shortcut has no live definition, so it's ignored — not flagged as broken
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- Object.create(null): [constructor] shortcut does not crash ---

test("[constructor] shortcut reference does not crash", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\nSee [constructor].\n\nContent.\n",
  });
  try {
    const r = run(dir);
    // No ref def for [constructor] — it is simply not resolved, no crash
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- Full ref link does not double-resolve the second bracket as shortcut ---

test("[Guide][good] full ref link does not also check [good] as shortcut", () => {
  const dir = makeTree({
    "docs/example.md":
      "# Example\n\nSee [Guide][good].\n\n[good]: ./other.md\n",
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- headingToAnchor: underscore and slug collision ---

test("heading with underscore generates anchor with underscore", () => {
  const dir = makeTree({
    "docs/main.md":
      "# Main\n\nSee [section](./other.md#my_section).\n",
    "docs/other.md": "# Other\n\n## My_Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("explicit suffixed heading and duplicate heading do not collide", () => {
  // "My Section 1" slug = "my-section-1"
  // "My Section" (first) slug = "my-section"
  // "My Section" (second) slug = "my-section-1" — but already taken, so gets "my-section-2"
  const dir = makeTree({
    "docs/main.md":
      "# Main\n\nSee [dup](./other.md#my-section-2).\n",
    "docs/other.md":
      "# Other\n\n## My Section 1\n\n## My Section\n\nFirst.\n\n## My Section\n\nSecond.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("percent-encoded fragment in link is decoded before lookup", () => {
  // %2D is a percent-encoded hyphen; decoded it becomes "my-section" which matches the anchor
  const dir = makeTree({
    "docs/main.md":
      "# Main\n\nSee [section](./other.md#my%2Dsection).\n",
    "docs/other.md": "# Other\n\n## My Section\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

// --- Prose check: multi-backtick code, indented ref defs, whitespace normalization ---

test("banned phrase inside multi-backtick code span is not flagged", () => {
  const dir = makeTree({
    "docs/example.md": "# Example\n\nUse `` seamlessly `` as a placeholder.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase in indented ref-def URL is not flagged", () => {
  const dir = makeTree({
    "docs/links.md":
      "# Links\n\n[Example][ex].\n\n  [ex]: https://seamlessly.example.com/page\n",
    "docs/other.md": "# Other\n\nContent.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    cleanup(dir);
  }
});

test("banned phrase spanning two lines is caught", () => {
  const dir = makeTree({
    "docs/pitch.md": "# About\n\nThis is game\nchanger technology.\n",
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("banned phrase"), r.stderr);
  } finally {
    cleanup(dir);
  }
});
