import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tintVscode } from "./vscode-tint.js";

const PALETTE = ["#82e0aa"];

describe("tintVscode", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mkwt-tint-"));
    execFileSync("git", ["init", "-q", dir]);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const settingsPath = () => join(dir, ".vscode", "settings.json");
  const settingsText = () => readFileSync(settingsPath(), "utf-8");
  const colors = () =>
    (parseJsonc(settingsText()) as Record<string, Record<string, string>>)[
      "workbench.colorCustomizations"
    ];

  function tint(palette = PALETTE) {
    return tintVscode({
      worktreePath: dir,
      worktreeDirName: "some-branch",
      palette,
    });
  }

  it("creates settings.json with the tint when there is none", () => {
    expect(tint()).toEqual({ status: "tinted" });
    expect(colors()["activityBar.background"]).toBe("#82e0aa");
    expect(colors()["statusBar.background"]).toBe("#82e0aa");
  });

  it("keeps comments, other settings and other colors in an existing file", () => {
    mkdirSync(join(dir, ".vscode"));
    writeFileSync(
      settingsPath(),
      `{
  // keep me
  "editor.tabSize": 4,
  "workbench.colorCustomizations": { "titleBar.activeBackground": "#000000" },
}
`,
    );
    tint();
    expect(settingsText()).toContain("// keep me");
    expect(settingsText()).toContain(`"editor.tabSize": 4`);
    expect(colors()["titleBar.activeBackground"]).toBe("#000000");
    expect(colors()["activityBar.background"]).toBe("#82e0aa");
  });

  it("re-tints in place rather than duplicating keys", () => {
    tint();
    tint(["#ff0000"]);
    expect(colors()["activityBar.background"]).toBe("#ff0000");
    expect(settingsText().match(/activityBar\.background/g)).toHaveLength(1);
  });

  it("leaves a tracked settings.json alone", () => {
    mkdirSync(join(dir, ".vscode"));
    writeFileSync(settingsPath(), "{}\n");
    execFileSync("git", ["-C", dir, "add", ".vscode/settings.json"]);
    expect(tint()).toMatchObject({ status: "skipped" });
    expect(settingsText()).toBe("{}\n");
  });

  it("leaves a settings.json that does not parse alone", () => {
    mkdirSync(join(dir, ".vscode"));
    writeFileSync(settingsPath(), "{ not json");
    expect(tint()).toMatchObject({ status: "skipped" });
    expect(settingsText()).toBe("{ not json");
  });
});
