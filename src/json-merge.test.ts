import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deepMerge, mergeJsonFile, readJsonIfExists } from "./json-merge.js";

describe("deepMerge", () => {
  it("merges top-level keys", () => {
    expect(deepMerge({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
  });

  it("recurses into nested objects", () => {
    expect(deepMerge({ x: { a: 1 } }, { x: { b: 2 } })).toEqual({
      x: { a: 1, b: 2 },
    });
  });

  it("patch wins on scalar conflict", () => {
    expect(deepMerge({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
  });

  it("does not merge arrays — patch replaces", () => {
    expect(deepMerge({ xs: [1, 2] }, { xs: [3] })).toEqual({ xs: [3] });
  });
});

describe("readJsonIfExists", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mkwt-jm-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("returns {} when file is missing", () => {
    expect(readJsonIfExists(join(dir, "nope.json"))).toEqual({});
  });

  it("parses valid JSON", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, JSON.stringify({ k: 1 }));
    expect(readJsonIfExists(p)).toEqual({ k: 1 });
  });

  it("strips // line comments before parsing", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, '// comment\n{"k": 1}');
    expect(readJsonIfExists(p)).toEqual({ k: 1 });
  });

  it("parses inline // comments (JSONC)", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, '{"k": 1 // trailing\n}');
    expect(readJsonIfExists(p)).toEqual({ k: 1 });
  });

  it("parses /* block */ comments (JSONC)", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, '{/* hi */ "k": 1}');
    expect(readJsonIfExists(p)).toEqual({ k: 1 });
  });

  it("tolerates trailing commas (JSONC)", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, '{"k": 1,}');
    expect(readJsonIfExists(p)).toEqual({ k: 1 });
  });

  it("returns {} on garbage", () => {
    const p = join(dir, "f.json");
    writeFileSync(p, "not json at all");
    expect(readJsonIfExists(p)).toEqual({});
  });
});

describe("mergeJsonFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mkwt-mj-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("creates file when missing", () => {
    const p = join(dir, "out.json");
    mergeJsonFile(p, { a: 1 });
    expect(JSON.parse(readFileSync(p, "utf-8"))).toEqual({ a: 1 });
  });

  it("preserves existing unrelated keys", () => {
    const p = join(dir, "out.json");
    writeFileSync(p, JSON.stringify({ keep: true }));
    mergeJsonFile(p, { add: "yes" });
    expect(JSON.parse(readFileSync(p, "utf-8"))).toEqual({
      keep: true,
      add: "yes",
    });
  });

  it("deep-merges nested keys (like .claude/settings.local.json)", () => {
    const p = join(dir, "settings.local.json");
    writeFileSync(
      p,
      JSON.stringify({
        permissions: { allow: ["Bash(*)"] },
        hooks: { PreToolUse: [] },
      }),
    );
    mergeJsonFile(p, {
      statusLine: { type: "command", command: "printf x" },
    });
    expect(JSON.parse(readFileSync(p, "utf-8"))).toEqual({
      permissions: { allow: ["Bash(*)"] },
      hooks: { PreToolUse: [] },
      statusLine: { type: "command", command: "printf x" },
    });
  });

  it("creates parent directory if missing", () => {
    const p = join(dir, "nested", "deep", "out.json");
    mergeJsonFile(p, { a: 1 });
    expect(JSON.parse(readFileSync(p, "utf-8"))).toEqual({ a: 1 });
  });
});
