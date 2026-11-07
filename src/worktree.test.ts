import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chooseCreationMode,
  parseBranchAtWorktree,
  parseWorktreeForBranch,
  resolveBase,
  worktreeAddCommands,
} from "./worktree.js";

// A representative `git worktree list --porcelain` dump: the main clone
// (detached-ish bare entry omitted for brevity) plus three linked worktrees —
// one whose directory name does NOT match its branch, and one in detached HEAD.
const PORCELAIN = [
  "worktree /repos/app",
  "HEAD 1111111111111111111111111111111111111111",
  "branch refs/heads/develop",
  "",
  "worktree /repos/app-worktrees/old-dir-name",
  "HEAD 2222222222222222222222222222222222222222",
  "branch refs/heads/renamed-feature-branch",
  "",
  "worktree /repos/app-worktrees/feature_x",
  "HEAD 3333333333333333333333333333333333333333",
  "branch refs/heads/feature/x",
  "",
  "worktree /repos/app-worktrees/detached",
  "HEAD 4444444444444444444444444444444444444444",
  "detached",
].join("\n");

describe("parseWorktreeForBranch", () => {
  it("returns the worktree path for a checked-out branch", () => {
    expect(parseWorktreeForBranch(PORCELAIN, "develop")).toBe("/repos/app");
  });

  it("returns the actual path even when the dir name differs from the branch", () => {
    expect(parseWorktreeForBranch(PORCELAIN, "renamed-feature-branch")).toBe(
      "/repos/app-worktrees/old-dir-name",
    );
  });

  it("matches branches whose name contains a slash", () => {
    expect(parseWorktreeForBranch(PORCELAIN, "feature/x")).toBe(
      "/repos/app-worktrees/feature_x",
    );
  });

  it("returns null when no worktree owns the branch", () => {
    expect(parseWorktreeForBranch(PORCELAIN, "not-checked-out")).toBeNull();
  });

  it("does not match on a substring of another branch name", () => {
    // `feature` is a prefix of `feature/x` but is not itself checked out.
    expect(parseWorktreeForBranch(PORCELAIN, "feature")).toBeNull();
  });

  it("handles empty input", () => {
    expect(parseWorktreeForBranch("", "develop")).toBeNull();
  });
});

describe("parseBranchAtWorktree", () => {
  it("returns the branch checked out at a given path", () => {
    expect(parseBranchAtWorktree(PORCELAIN, "/repos/app")).toBe("develop");
  });

  it("returns the branch even when it differs from the dir name", () => {
    expect(
      parseBranchAtWorktree(PORCELAIN, "/repos/app-worktrees/old-dir-name"),
    ).toBe("renamed-feature-branch");
  });

  it("returns a slash-bearing branch verbatim", () => {
    expect(
      parseBranchAtWorktree(PORCELAIN, "/repos/app-worktrees/feature_x"),
    ).toBe("feature/x");
  });

  it("returns null for a detached-HEAD worktree", () => {
    expect(
      parseBranchAtWorktree(PORCELAIN, "/repos/app-worktrees/detached"),
    ).toBeNull();
  });

  it("returns null when no worktree matches the path", () => {
    expect(parseBranchAtWorktree(PORCELAIN, "/repos/nope")).toBeNull();
  });

  it("handles empty input", () => {
    expect(parseBranchAtWorktree("", "/repos/app")).toBeNull();
  });
});

describe("chooseCreationMode", () => {
  const base = {
    localExists: false,
    remoteExists: false,
    hasBase: false,
    fromCurrent: false,
  };

  it("falls back to the default branch when nothing is asked for", () => {
    expect(chooseCreationMode(base)).toBe("default");
  });

  it("uses a named base over the default", () => {
    expect(chooseCreationMode({ ...base, hasBase: true })).toBe("base");
  });

  it("prefers a named base to --current, since it says something specific", () => {
    expect(
      chooseCreationMode({ ...base, hasBase: true, fromCurrent: true }),
    ).toBe("base");
  });

  it("uses --current when no base is named", () => {
    expect(chooseCreationMode({ ...base, fromCurrent: true })).toBe("current");
  });

  // Resuming published work must not silently start again somewhere else.
  it("checks out a published branch rather than honouring a base", () => {
    expect(
      chooseCreationMode({ ...base, remoteExists: true, hasBase: true }),
    ).toBe("remote");
  });

  // A local branch may carry commits that were never pushed.
  it("keeps an existing local branch over everything else", () => {
    expect(
      chooseCreationMode({
        localExists: true,
        remoteExists: true,
        hasBase: true,
        fromCurrent: true,
      }),
    ).toBe("existing");
  });
});

describe("worktreeAddCommands", () => {
  const common = {
    branch: "feature/x",
    worktreePath: "/repos/app-worktrees/feature_x",
    defaultBranch: "develop",
  };

  it("branches from the ref a base names, tracking nothing", () => {
    const { commands, needsPush } = worktreeAddCommands({
      ...common,
      mode: "base",
      base: "run/task-1",
    });
    expect(commands).toEqual([
      "git -c checkout.workers=0 worktree add '/repos/app-worktrees/feature_x' -b 'feature/x' --no-track 'run/task-1'",
    ]);
    expect(needsPush).toBe(true);
  });

  it("quotes a base that would otherwise reach the shell", () => {
    const { commands } = worktreeAddCommands({
      ...common,
      mode: "base",
      base: "origin/it's; rm -rf /",
    });
    expect(commands[0]).toContain(String.raw`'origin/it'\''s; rm -rf /'`);
  });

  it("refuses base mode with no base, rather than inventing one", () => {
    expect(() => worktreeAddCommands({ ...common, mode: "base" })).toThrow(
      /needs a base ref/,
    );
  });

  it("branches from origin/<default> by default", () => {
    const { commands, needsPush } = worktreeAddCommands({
      ...common,
      mode: "default",
    });
    expect(commands).toEqual([
      "git -c checkout.workers=0 worktree add '/repos/app-worktrees/feature_x' -b 'feature/x' --no-track origin/'develop'",
    ]);
    expect(needsPush).toBe(true);
  });

  it("branches from HEAD for --current", () => {
    const { commands, needsPush } = worktreeAddCommands({
      ...common,
      mode: "current",
    });
    expect(commands).toEqual([
      "git -c checkout.workers=0 worktree add '/repos/app-worktrees/feature_x' -b 'feature/x' --no-track",
    ]);
    expect(needsPush).toBe(true);
  });

  it("tracks origin for a published branch, and pushes nothing", () => {
    const { commands, needsPush } = worktreeAddCommands({
      ...common,
      mode: "remote",
    });
    expect(commands).toEqual([
      "git -c checkout.workers=0 worktree add -b 'feature/x' '/repos/app-worktrees/feature_x' origin/'feature/x'",
      "git -C '/repos/app-worktrees/feature_x' branch --set-upstream-to=origin/'feature/x' 'feature/x'",
    ]);
    expect(needsPush).toBe(false);
  });

  it("checks an existing branch out as-is, pushing only if origin lacks it", () => {
    expect(
      worktreeAddCommands({ ...common, mode: "existing", remoteExists: false })
        .needsPush,
    ).toBe(true);
    expect(
      worktreeAddCommands({ ...common, mode: "existing", remoteExists: true })
        .needsPush,
    ).toBe(false);
    expect(
      worktreeAddCommands({ ...common, mode: "existing", remoteExists: false })
        .commands,
    ).toEqual([
      "git -c checkout.workers=0 worktree add '/repos/app-worktrees/feature_x' 'feature/x'",
    ]);
  });
});

describe("resolveBase", () => {
  let dir: string;
  let cwd: string;

  beforeEach(() => {
    cwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), "mkwt-base-"));
    const origin = join(dir, "origin.git");
    const clone = join(dir, "app");
    execFileSync("git", ["init", "-q", "--bare", origin]);
    execFileSync("git", ["clone", "-q", origin, clone]);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", clone, ...args], { encoding: "utf-8" });
    writeFileSync(join(clone, "a.txt"), "a\n");
    git("add", "-A");
    git(
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "-m",
      "base",
    );
    git("branch", "-M", "main");
    git("push", "-q", "-u", "origin", "main");
    // A branch that exists on origin and nowhere locally: pushed, then both the
    // local branch and its remote-tracking ref removed.
    git("checkout", "-q", "-b", "only/remote");
    writeFileSync(join(clone, "b.txt"), "b\n");
    git("add", "-A");
    git(
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "-m",
      "remote only",
    );
    git("push", "-q", "origin", "only/remote");
    git("checkout", "-q", "main");
    git("branch", "-D", "only/remote");
    git("update-ref", "-d", "refs/remotes/origin/only/remote");
    process.chdir(clone);
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns a ref that already resolves locally", async () => {
    await expect(resolveBase("main")).resolves.toBe("main");
  });

  // `git fetch origin <name>` never creates a local `<name>`; it updates
  // FETCH_HEAD and, opportunistically, refs/remotes/origin/<name>. So the only
  // spelling that resolves afterwards is the prefixed one.
  it("reaches a branch that exists only on origin, as origin/<name>", async () => {
    await expect(resolveBase("only/remote")).resolves.toBe(
      "origin/only/remote",
    );
  });

  it("returns null for a ref that exists nowhere", async () => {
    await expect(resolveBase("no/such/ref")).resolves.toBeNull();
  });

  // `git fetch origin --upload-pack=<cmd>` reads a leading dash as an option
  // however the argument is quoted, and against a filesystem remote git will
  // run it. Returning null is not enough to prove that did not happen: an
  // unresolvable ref returns null too. The probe file is the evidence.
  it("refuses a value that git would read as an option, without running it", async () => {
    const probe = join(dir, "probe");
    await expect(
      resolveBase(`--upload-pack=touch ${probe}`),
    ).resolves.toBeNull();
    expect(existsSync(probe)).toBe(false);
  });
});

describe("worktreeAddCommands, existing mode", () => {
  // needsPush is decided by whether origin already has the branch, so an
  // absent answer is not a `false` — it is a caller that forgot to ask.
  it("refuses to guess whether origin has the branch", () => {
    expect(() =>
      worktreeAddCommands({
        branch: "feature/x",
        worktreePath: "/repos/app-worktrees/feature_x",
        defaultBranch: "develop",
        mode: "existing",
      }),
    ).toThrow(/whether origin has the branch/);
  });
});
