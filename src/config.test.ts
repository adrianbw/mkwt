import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, __defaultsForTests } from "./config.js";

describe("loadConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mkwt-config-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the default palette when no file exists", () => {
    const cfg = loadConfig(join(dir, "missing.json"));
    expect(cfg.palette).toEqual(__defaultsForTests.DEFAULT_PALETTE);
  });

  it("returns the default palette when the file has no palette key", () => {
    const path = join(dir, "rc.json");
    writeFileSync(path, JSON.stringify({ somethingElse: true }));
    const cfg = loadConfig(path);
    expect(cfg.palette).toEqual(__defaultsForTests.DEFAULT_PALETTE);
  });

  it("loads a custom palette of valid hex strings", () => {
    const path = join(dir, "rc.json");
    writeFileSync(path, JSON.stringify({ palette: ["#aabbcc", "#112233"] }));
    const cfg = loadConfig(path);
    expect(cfg.palette).toEqual(["#aabbcc", "#112233"]);
  });

  it("accepts shorthand and alpha hex notations", () => {
    const path = join(dir, "rc.json");
    writeFileSync(
      path,
      JSON.stringify({ palette: ["#abc", "#abcd", "#aabbccdd"] }),
    );
    const cfg = loadConfig(path);
    expect(cfg.palette).toEqual(["#abc", "#abcd", "#aabbccdd"]);
  });

  it("throws on invalid hex entries", () => {
    const path = join(dir, "rc.json");
    writeFileSync(path, JSON.stringify({ palette: ["#aabbcc", "not-hex"] }));
    expect(() => loadConfig(path)).toThrow(/Invalid palette entry/);
  });

  it("throws on unparseable JSON", () => {
    const path = join(dir, "rc.json");
    writeFileSync(path, "{ not json");
    expect(() => loadConfig(path)).toThrow(/Failed to parse/);
  });

  it("falls back to defaults on empty palette array", () => {
    const path = join(dir, "rc.json");
    writeFileSync(path, JSON.stringify({ palette: [] }));
    const cfg = loadConfig(path);
    expect(cfg.palette).toEqual(__defaultsForTests.DEFAULT_PALETTE);
  });

  it("has no postCreate commands by default", () => {
    expect(loadConfig(join(dir, "missing.json")).postCreate).toEqual([]);
    const path = join(dir, "rc.json");
    writeFileSync(path, JSON.stringify({ palette: ["#aabbcc"] }));
    expect(loadConfig(path).postCreate).toEqual([]);
  });

  it("loads postCreate commands in order", () => {
    const path = join(dir, "rc.json");
    writeFileSync(
      path,
      JSON.stringify({ postCreate: ["echo one", "test -f x && echo two"] }),
    );
    expect(loadConfig(path).postCreate).toEqual([
      "echo one",
      "test -f x && echo two",
    ]);
  });

  it("throws when postCreate is not an array of command strings", () => {
    const path = join(dir, "rc.json");
    for (const bad of ["echo hi", [1], [""], { a: "b" }]) {
      writeFileSync(path, JSON.stringify({ postCreate: bad }));
      expect(() => loadConfig(path)).toThrow(/Invalid postCreate/);
    }
  });
});
