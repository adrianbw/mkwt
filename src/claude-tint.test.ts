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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStatusLineCommand, tintClaude } from "./claude-tint.js";

const PALETTE = ["#82e0aa"];
const PAYLOAD = JSON.stringify({ cost: { total_cost_usd: 1.5 } });

describe("claude tint status line", () => {
  let home: string;
  let worktree: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mkwt-home-"));
    worktree = mkdtempSync(join(tmpdir(), "mkwt-tint-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  });

  function setUserStatusLine(command: string): void {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ statusLine: { type: "command", command } }),
    );
  }

  function setUserSettingsText(text: string): void {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), text);
  }

  function render(command: string): string {
    return execFileSync("sh", ["-c", command], {
      input: PAYLOAD,
      encoding: "utf-8",
      env: { ...process.env, HOME: home },
    });
  }

  function localSettings(): Record<string, unknown> {
    return JSON.parse(
      readFileSync(join(worktree, ".claude", "settings.local.json"), "utf-8"),
    );
  }

  it("prints the tinted label", () => {
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "a-wt" }),
    );
    expect(out).toContain("\u001b[48;2;130;224;170m");
    expect(out).toContain("ma-wt\u001b[0m");
  });

  it("appends the user-level status line, fed the same stdin payload", () => {
    setUserStatusLine(`jq -r '"cost: \\(.cost.total_cost_usd)"'`);
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "a-wt" }),
    );
    expect(out).toContain("ma-wt\u001b[0m");
    expect(out).toContain("a-wt\u001b[0m cost: 1.5");
    expect(out.trimEnd().endsWith("cost: 1.5")).toBe(true);
  });

  it("prints the label alone when no user-level status line is set", () => {
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "a-wt" }),
    );
    expect(out.endsWith("\u001b[0m")).toBe(true);
  });

  it("keeps a label containing a single quote intact", () => {
    setUserStatusLine("printf END");
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "it's" }),
    );
    expect(out).toContain("mit's\u001b[0m");
    expect(out.endsWith("END")).toBe(true);
  });

  it("keeps the block when the user-level status line fails", () => {
    setUserStatusLine("exit 7");
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "a-wt" }),
    );
    expect(out).toContain("ma-wt\u001b[0m");
  });

  it("reads a settings file carrying comments and a trailing comma", () => {
    setUserSettingsText(
      [
        "{",
        "  // jq refuses this file",
        '  "statusLine": { "type": "command", "command": "printf END" },',
        "}",
      ].join("\n"),
    );
    const out = render(
      buildStatusLineCommand({ bg: "#82e0aa", fg: "#1a1a1a", label: "a-wt" }),
    );
    expect(out.endsWith("END")).toBe(true);
  });

  it("preserves unrelated keys already in settings.local.json", () => {
    const path = join(worktree, ".claude", "settings.local.json");
    mkdirSync(join(worktree, ".claude"), { recursive: true });
    writeFileSync(path, JSON.stringify({ permissions: { allow: ["Bash"] } }));
    tintClaude({
      worktreePath: worktree,
      worktreeDirName: "a-wt",
      palette: PALETTE,
    });
    expect(localSettings()).toHaveProperty("permissions");
    expect(localSettings()).toHaveProperty("statusLine");
  });
});
