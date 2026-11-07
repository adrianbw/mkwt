import { execSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { CreationMode, ResolvedPaths } from "./types.js";

export function isInsideGitRepo(): boolean {
  try {
    execSync("git rev-parse --git-dir", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function resolvePaths(branchName: string): ResolvedPaths {
  const porcelain = execSync("git worktree list --porcelain", {
    encoding: "utf-8",
  });
  const firstBlock = porcelain.trim().split("\n\n")[0];
  const mainWorktreePath = firstBlock
    .split("\n")
    .find((l) => l.startsWith("worktree "))!
    .slice("worktree ".length);

  const repoName = basename(mainWorktreePath);
  const parent = dirname(mainWorktreePath);
  const worktreeDirName = branchName.replace(/\//g, "_");
  const worktreePath = join(parent, `${repoName}-worktrees`, worktreeDirName);

  return { mainWorktreePath, worktreePath, worktreeDirName };
}

export function isWorktree(path: string): boolean {
  try {
    const list = execSync("git worktree list", { encoding: "utf-8" });
    return list.split("\n").some((line) => line.startsWith(path + " "));
  } catch {
    return false;
  }
}

export function localBranchExists(branch: string): boolean {
  try {
    execSync(`git show-ref --verify --quiet refs/heads/${shellQuote(branch)}`, {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

export function remoteBranchExists(branch: string): boolean {
  try {
    execSync(
      `git show-ref --verify --quiet refs/remotes/origin/${shellQuote(branch)}`,
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

// Returns the path of the worktree that currently has `branch` checked out,
// or null if no worktree owns it. The directory name is whatever the worktree
// was created/moved to — it need not match `branch` (e.g. the branch was
// renamed after the worktree was created), so callers must cd into the path
// this returns rather than a path recomputed from the branch name.
export function worktreeForBranch(branch: string): string | null {
  try {
    const porcelain = execSync("git worktree list --porcelain", {
      encoding: "utf-8",
    });
    return parseWorktreeForBranch(porcelain, branch);
  } catch {
    return null;
  }
}

// Pure parser for `git worktree list --porcelain` output. Matches the full
// `branch refs/heads/<branch>` line rather than a substring, so a branch
// whose name is a prefix/suffix of another won't produce a false positive.
export function parseWorktreeForBranch(
  porcelain: string,
  branch: string,
): string | null {
  for (const block of porcelain.trim().split("\n\n")) {
    const lines = block.split("\n");
    if (lines.includes(`branch refs/heads/${branch}`)) {
      const wtLine = lines.find((l) => l.startsWith("worktree "));
      if (wtLine) return wtLine.slice("worktree ".length);
    }
  }
  return null;
}

// Returns the branch checked out at `path`, or null if that worktree is in
// detached HEAD (or `path` isn't a worktree). Used to explain a directory-name
// collision: the path we'd create is occupied by a worktree on another branch.
export function branchAtWorktree(path: string): string | null {
  try {
    const porcelain = execSync("git worktree list --porcelain", {
      encoding: "utf-8",
    });
    return parseBranchAtWorktree(porcelain, path);
  } catch {
    return null;
  }
}

// Pure parser: given the porcelain dump, return the branch at `path`. Matches
// the worktree block by its exact `worktree <path>` line, then reads that
// block's `branch refs/heads/<branch>` line (absent when detached → null).
export function parseBranchAtWorktree(
  porcelain: string,
  path: string,
): string | null {
  for (const block of porcelain.trim().split("\n\n")) {
    const lines = block.split("\n");
    const wtLine = lines.find((l) => l.startsWith("worktree "));
    if (wtLine && wtLine.slice("worktree ".length) === path) {
      const branchLine = lines.find((l) => l.startsWith("branch refs/heads/"));
      return branchLine ? branchLine.slice("branch refs/heads/".length) : null;
    }
  }
  return null;
}

// Fetches a single ref from origin without failing: the ref may not exist
// remotely (caller checks remoteBranchExists after), or the network may be
// down (the stale local ref is still usable). Async so independent fetches
// can overlap into a single round-trip of latency.
export function fetchRef(ref: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("git", ["fetch", "origin", ref], { stdio: "ignore" });
    child.on("error", () => resolve());
    child.on("exit", () => resolve());
  });
}

export function detectDefaultBranch(): string {
  // Try the local ref first — no network round-trip, set when the repo
  // was cloned. Falls back to `git remote show origin` only if the local
  // ref is missing (e.g., clone never resolved HEAD).
  try {
    const out = execSync("git symbolic-ref --short refs/remotes/origin/HEAD", {
      encoding: "utf-8",
    });
    const match = out.trim().match(/^origin\/(.+)$/);
    if (match) return match[1];
  } catch {
    // fall through to network query
  }
  try {
    const out = execSync("git remote show origin", { encoding: "utf-8" });
    const match = out.match(/^\s*HEAD branch:\s*(.+)$/m);
    if (match) return match[1].trim();
  } catch {
    // fall through
  }
  return "main";
}

/**
 * Which base a new worktree's branch comes from, given what already exists.
 *
 * Pure, because the precedence is the interesting part and the four git calls
 * that answer these questions are not:
 *
 * - An **existing local branch** wins over everything. It may carry commits
 *   that were never pushed, so it is checked out as-is and never recreated
 *   (`git worktree add -b` would refuse anyway).
 * - A **published branch** wins over any requested base. Resuming work that
 *   exists on origin must not silently start again from somewhere else; a
 *   caller that asked for a base is told its request was not used.
 * - `--base` then beats `--current`, which beats the default branch. A caller
 *   that names a ref has said something specific, and is not guessing.
 */
export function chooseCreationMode(opts: {
  localExists: boolean;
  remoteExists: boolean;
  hasBase: boolean;
  fromCurrent: boolean;
}): CreationMode {
  if (opts.localExists) return "existing";
  if (opts.remoteExists) return "remote";
  if (opts.hasBase) return "base";
  if (opts.fromCurrent) return "current";
  return "default";
}

export async function determineCreationMode(opts: {
  branch: string;
  fromCurrent: boolean;
  base?: string;
}): Promise<{ mode: CreationMode; defaultBranch: string }> {
  const defaultBranch = detectDefaultBranch();
  // Both existence checks are local ref lookups, so asking for the real answer
  // costs nothing and keeps the precedence rules honest — a fabricated
  // `remoteExists: false` reads as a fact and is not one.
  if (localBranchExists(opts.branch))
    return {
      mode: chooseCreationMode({
        localExists: true,
        remoteExists: remoteBranchExists(opts.branch),
        hasBase: opts.base !== undefined,
        fromCurrent: opts.fromCurrent,
      }),
      defaultBranch,
    };
  // Fetch the target branch (it may exist on origin) and the default branch
  // (the likely base) concurrently: one round-trip of latency, not two. The
  // default fetch is wasted in "remote"/"current"/"base" mode but costs no
  // extra wall-clock since it overlaps the branch fetch.
  await Promise.all([fetchRef(opts.branch), fetchRef(defaultBranch)]);
  return {
    mode: chooseCreationMode({
      localExists: false,
      remoteExists: remoteBranchExists(opts.branch),
      hasBase: opts.base !== undefined,
      fromCurrent: opts.fromCurrent,
    }),
    defaultBranch,
  };
}

/**
 * The ref a `--base` value actually names, or `null`.
 *
 * Returns what resolved rather than a boolean, because `develop` and
 * `origin/develop` are different refs and the caller has to branch from the one
 * that exists. A fresh clone has the second and not the first.
 *
 * `git fetch origin <name>` writes FETCH_HEAD and opportunistically updates
 * `refs/remotes/origin/<name>`, but never creates a local `<name>` — so a
 * branch that lives only on origin is reachable as `origin/<name>` after the
 * fetch and by no shorter spelling. This tries that spelling on the caller's
 * behalf.
 *
 * A base that resolves to nothing is refused rather than fallen back from: the
 * base decides what the eventual PR is diffed against, and a quiet retreat to
 * the default branch would produce a PR against the wrong thing.
 */
export async function resolveBase(base: string): Promise<string | null> {
  // Before any git call. `git fetch origin --upload-pack=<cmd>` reads a leading
  // dash as an option no matter how the argument is quoted, and git refuses to
  // create such a refname anyway, so nothing legitimate is turned away.
  if (base.startsWith("-")) return null;

  if (revisionExists(base)) return base;
  await fetchRef(base);
  if (revisionExists(base)) return base;
  const onOrigin = `origin/${base}`;
  return revisionExists(onOrigin) ? onOrigin : null;
}

function revisionExists(rev: string): boolean {
  try {
    execSync(`git rev-parse --verify --quiet ${shellQuote(rev)}^{commit}`, {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The git commands that realise a creation mode, and whether a follow-up
 * `git push -u origin <branch>` is needed.
 *
 * Pure, so the exact ref each mode branches from is provable without a
 * repository. That matters most for `base`: the wrong ref here is a PR opened
 * against the wrong branch, which reviewers see and nothing else catches.
 */
export function worktreeAddCommands(opts: {
  branch: string;
  worktreePath: string;
  mode: CreationMode;
  defaultBranch: string;
  base?: string;
  /** Only consulted for `existing`, where the branch may or may not be published. */
  remoteExists?: boolean;
}): { commands: string[]; needsPush: boolean } {
  const { branch, worktreePath, mode, defaultBranch, base } = opts;
  const qb = shellQuote(branch);
  const qp = shellQuote(worktreePath);
  // checkout.workers=0 checks files out on all cores (default: one).
  const add = "git -c checkout.workers=0 worktree add";

  if (mode === "existing") {
    if (opts.remoteExists === undefined)
      throw new Error(
        "existing mode needs to know whether origin has the branch",
      );
    // Branch already exists locally and isn't checked out anywhere — check it
    // out into the new worktree as-is (no -b). Push only if origin doesn't have
    // it yet; if it does, leave the remote alone (the branch may be
    // intentionally ahead/behind).
    return {
      commands: [`${add} ${qp} ${qb}`],
      needsPush: !opts.remoteExists,
    };
  }

  if (mode === "remote") {
    return {
      commands: [
        `${add} -b ${qb} ${qp} origin/${qb}`,
        `git -C ${qp} branch --set-upstream-to=origin/${qb} ${qb}`,
      ],
      needsPush: false,
    };
  }

  if (mode === "current") {
    return {
      commands: [`${add} ${qp} -b ${qb} --no-track`],
      needsPush: true,
    };
  }

  if (mode === "base") {
    // A caller that named a ref meant that ref. No fallback: see resolveBase.
    if (base === undefined) throw new Error("base mode needs a base ref");
    return {
      commands: [`${add} ${qp} -b ${qb} --no-track ${shellQuote(base)}`],
      needsPush: true,
    };
  }

  if (mode === "default") {
    return {
      commands: [
        `${add} ${qp} -b ${qb} --no-track origin/${shellQuote(defaultBranch)}`,
      ],
      needsPush: true,
    };
  }

  // Adding a CreationMode without a branch above makes `mode` something other
  // than `never` here, and this stops compiling. A trailing unconditional
  // return would hand a new mode the default branch's commands in silence.
  return assertNever(mode);
}

function assertNever(mode: never): never {
  throw new Error(`unhandled creation mode: ${String(mode)}`);
}

// For "remote" mode the branch already exists on origin; for "current",
// "base" and "default" the caller should background-push to overlap the
// network round-trip with install. `defaultBranch` comes from
// determineCreationMode, which already fetched it.
export function createWorktree(opts: {
  branch: string;
  worktreePath: string;
  mode: CreationMode;
  defaultBranch: string;
  base?: string;
}): { needsPush: boolean } {
  const { commands, needsPush } = worktreeAddCommands({
    ...opts,
    remoteExists:
      opts.mode === "existing" ? remoteBranchExists(opts.branch) : undefined,
  });
  for (const cmd of commands) execSync(cmd, { stdio: "inherit" });
  return { needsPush };
}
export function pathExists(p: string): boolean {
  return existsSync(p);
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
