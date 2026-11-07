import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyVscodeDir, ensureEnvrcExport } from "./post-create.js";

describe("ensureEnvrcExport", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mkwt-envrc-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("appends an export when the var is not already exported", () => {
    writeFileSync(join(dir, ".envrc"), "export FOO=bar\n");
    ensureEnvrcExport(dir, "TURBO_CACHE_DIR", "/some/path");
    expect(readFileSync(join(dir, ".envrc"), "utf-8")).toBe(
      `export FOO=bar\nexport TURBO_CACHE_DIR="/some/path"\n`,
    );
  });

  it("is idempotent: leaves the file alone if the var is already exported", () => {
    const original = `export TURBO_CACHE_DIR="/other"\nexport FOO=bar\n`;
    writeFileSync(join(dir, ".envrc"), original);
    ensureEnvrcExport(dir, "TURBO_CACHE_DIR", "/some/path");
    expect(readFileSync(join(dir, ".envrc"), "utf-8")).toBe(original);
  });

  it("adds a leading newline when the file doesn't end in one", () => {
    writeFileSync(join(dir, ".envrc"), "export FOO=bar");
    ensureEnvrcExport(dir, "TURBO_CACHE_DIR", "/some/path");
    expect(readFileSync(join(dir, ".envrc"), "utf-8")).toBe(
      `export FOO=bar\nexport TURBO_CACHE_DIR="/some/path"\n`,
    );
  });

  it("does nothing if .envrc doesn't exist", () => {
    ensureEnvrcExport(dir, "TURBO_CACHE_DIR", "/some/path");
    // no throw, no file created
  });
});

describe("copyVscodeDir", () => {
  let from: string;
  let to: string;
  beforeEach(() => {
    from = mkdtempSync(join(tmpdir(), "mkwt-vscode-src-"));
    to = mkdtempSync(join(tmpdir(), "mkwt-vscode-dst-"));
    mkdirSync(join(from, ".vscode"), { recursive: true });
  });
  afterEach(() => {
    rmSync(from, { recursive: true, force: true });
    rmSync(to, { recursive: true, force: true });
  });

  it("copies .vscode files across", () => {
    writeFileSync(join(from, ".vscode", "extensions.json"), "{}\n");
    copyVscodeDir(from, to);
    expect(existsSync(join(to, ".vscode", "extensions.json"))).toBe(true);
  });

  it("reports the paths it created, and only those", () => {
    writeFileSync(join(from, ".vscode", "extensions.json"), "{}\n");
    writeFileSync(join(from, ".vscode", "settings.json"), `{"a":1}\n`);
    mkdirSync(join(to, ".vscode"), { recursive: true });
    writeFileSync(join(to, ".vscode", "settings.json"), `{"b":2}\n`);
    expect(copyVscodeDir(from, to)).toEqual([".vscode/extensions.json"]);
  });

  it("does not clobber a file that already exists", () => {
    writeFileSync(join(from, ".vscode", "settings.json"), `{"a":1}\n`);
    mkdirSync(join(to, ".vscode"), { recursive: true });
    writeFileSync(join(to, ".vscode", "settings.json"), `{"b":2}\n`);
    copyVscodeDir(from, to);
    expect(readFileSync(join(to, ".vscode", "settings.json"), "utf-8")).toBe(
      `{"b":2}\n`,
    );
  });

  it("does nothing if the source has no .vscode dir", () => {
    const bare = mkdtempSync(join(tmpdir(), "mkwt-vscode-bare-"));
    expect(copyVscodeDir(bare, to)).toEqual([]);
    expect(existsSync(join(to, ".vscode"))).toBe(false);
    rmSync(bare, { recursive: true, force: true });
  });
});
