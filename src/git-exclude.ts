import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Keeps files mkwt drops into a worktree out of `git status`. Tracked paths are
// left alone: an exclude entry cannot hide a modification, and mkwt has no
// business hiding one.
//
// git resolves info/exclude to the common git dir, so there is no such thing as
// a per-worktree exclude file — one entry covers the main worktree and every
// linked one. That suits a tint or a copied editor config, which is
// machine-local in all of them.
export function excludeLocally(worktreePath: string, relPaths: string[]): void {
  if (relPaths.length === 0) return;
  const targets = untrackedPaths(worktreePath, relPaths);
  if (targets.length === 0) return;

  const excludePath = resolveExcludeFile(worktreePath);
  if (!excludePath) return;

  const current = existsSync(excludePath)
    ? readFileSync(excludePath, "utf-8")
    : "";
  const present = new Set(current.split("\n").map((line) => line.trim()));
  const missing = targets
    .map((path) => `/${path}`)
    .filter((pattern) => !present.has(pattern));
  if (missing.length === 0) return;

  mkdirSync(dirname(excludePath), { recursive: true });
  const prefix = current === "" || current.endsWith("\n") ? "" : "\n";
  appendFileSync(excludePath, `${prefix}${missing.join("\n")}\n`);
}

// git marks a path `??` only when it is untracked *and* not already ignored,
// which is exactly the set worth an exclude entry.
function untrackedPaths(worktreePath: string, relPaths: string[]): string[] {
  const status = git(worktreePath, [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
    "--",
    ...relPaths,
  ]);
  if (status === undefined) return [];
  return status
    .split("\0")
    .filter((entry) => entry.startsWith("?? "))
    .map((entry) => entry.slice(3));
}

function resolveExcludeFile(worktreePath: string): string | undefined {
  const path = git(worktreePath, ["rev-parse", "--git-path", "info/exclude"]);
  if (path === undefined) return undefined;
  const trimmed = path.trim();
  return trimmed === "" ? undefined : resolve(worktreePath, trimmed);
}

function git(worktreePath: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", worktreePath, ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}
