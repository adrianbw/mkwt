import { execFileSync } from "node:child_process";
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
import { excludeLocally } from "./git-exclude.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
}

// `git init` seeds info/exclude with a block of template comments, so assert
// on the pattern lines only.
function excludePatterns(cwd: string): string[] {
  const path = join(cwd, ".git", "info", "exclude");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function status(cwd: string): string[] {
  return git(cwd, "status", "--porcelain")
    .split("\n")
    .filter((line) => line !== "");
}

describe("excludeLocally", () => {
  let root: string;
  let main: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mkwt-exclude-"));
    main = join(root, "main");
    mkdirSync(main);
    git(main, "init", "-q", "-b", "main", ".");
    git(main, "config", "user.email", "t@example.com");
    git(main, "config", "user.name", "t");
    writeFileSync(join(main, "README.md"), "hi\n");
    git(main, "add", "README.md");
    git(main, "commit", "-qm", "init");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeVscode(cwd: string, name: string): string {
    mkdirSync(join(cwd, ".vscode"), { recursive: true });
    writeFileSync(join(cwd, ".vscode", name), "{}\n");
    return `.vscode/${name}`;
  }

  it("excludes an untracked file so git stops reporting it", () => {
    const path = writeVscode(main, "user.settings.json");
    expect(status(main)).toContain("?? .vscode/");

    excludeLocally(main, [path]);

    expect(status(main)).toEqual([]);
    expect(excludePatterns(main)).toEqual(["/.vscode/user.settings.json"]);
  });

  it("is idempotent across runs", () => {
    const path = writeVscode(main, "user.settings.json");
    excludeLocally(main, [path]);
    excludeLocally(main, [path]);
    expect(excludePatterns(main)).toEqual(["/.vscode/user.settings.json"]);
  });

  it("leaves already-ignored paths out of the exclude file", () => {
    writeFileSync(join(main, ".gitignore"), ".vscode/\n");
    git(main, "add", ".gitignore");
    git(main, "commit", "-qm", "ignore vscode");
    const path = writeVscode(main, "user.settings.json");

    excludeLocally(main, [path]);

    expect(status(main)).toEqual([]);
    expect(excludePatterns(main)).toEqual([]);
  });

  it("leaves tracked paths out of the exclude file", () => {
    const path = writeVscode(main, "settings.json");
    git(main, "add", path);
    git(main, "commit", "-qm", "track settings");
    writeFileSync(join(main, path), '{"changed": true}\n');

    excludeLocally(main, [path]);

    expect(status(main)).toContain(" M .vscode/settings.json");
    expect(excludePatterns(main)).toEqual([]);
  });

  it("writes to the shared exclude file when called from a linked worktree", () => {
    const linked = join(root, "wt");
    git(main, "worktree", "add", "-q", linked, "-b", "feature");
    const path = writeVscode(linked, "user.settings.json");

    excludeLocally(linked, [path]);

    expect(status(linked)).toEqual([]);
    expect(excludePatterns(main)).toEqual(["/.vscode/user.settings.json"]);
  });

  it("appends to an existing exclude file without dropping its content", () => {
    const excludePath = join(main, ".git", "info", "exclude");
    writeFileSync(excludePath, "# local\n/scratch");
    const path = writeVscode(main, "user.settings.json");

    excludeLocally(main, [path]);

    expect(readFileSync(excludePath, "utf-8")).toBe(
      "# local\n/scratch\n/.vscode/user.settings.json\n",
    );
  });

  it("does nothing when given no paths", () => {
    excludeLocally(main, []);
    expect(excludePatterns(main)).toEqual([]);
  });
});
