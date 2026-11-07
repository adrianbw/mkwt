import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Seeding a new worktree's node_modules from the main worktree via APFS
// clonefile(2) turns the bulk of `pnpm install` (linking ~3.6k packages,
// ~25s in a large monorepo) into a copy-on-write clone that runs
// concurrently with `git fetch` + `git worktree add`. The install that
// follows only reconciles drift between the clone and the branch's
// lockfile, so correctness never depends on the clone being fresh.
// See docs/adr/0005-clonefile-node-modules-seeding.md.

const HELPER = join(
  dirname(fileURLToPath(import.meta.url)),
  "clone-node-modules.py",
);

export interface NmClone {
  // Relative node_modules paths staged under tmpDir, or null when cloning
  // failed or python3 was unavailable (callers fall back to a plain install).
  staged: Promise<string[] | null>;
  tmpDir: string;
}

// clonefile(2) is macOS/APFS-only, and the helper needs python3. The
// MKWT_NO_NM_CLONE env var is the escape hatch if seeding ever misbehaves.
export function canCloneNodeModules(mainWorktreePath: string): boolean {
  return (
    process.platform === "darwin" &&
    !process.env.MKWT_NO_NM_CLONE &&
    existsSync(join(mainWorktreePath, "node_modules"))
  );
}

// Start cloning the main worktree's node_modules dirs into a staging dir
// next to the (not yet created) worktree. Returns immediately — the clone
// runs while git fetches and checks out; await `staged` before installing.
export function startNmClone(
  mainWorktreePath: string,
  worktreePath: string,
): NmClone {
  reapStaleStaging(worktreePath);
  const tmpDir = `${worktreePath}.nm-staging-${process.pid}`;
  mkdirSync(tmpDir, { recursive: true });
  const staged = new Promise<string[] | null>((resolve) => {
    const child = spawn("python3", [HELPER, mainWorktreePath, tmpDir], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve(null)); // python3 not on PATH
    child.on("exit", (code) => {
      resolve(code === 0 ? out.split("\n").filter(Boolean) : null);
    });
  });
  return { staged, tmpDir };
}

// Move the staged node_modules dirs into the created worktree. Dirs whose
// parent doesn't exist on this branch (package since removed) are skipped —
// pnpm install reconciles any drift. Returns how many dirs were moved, or
// null when the clone itself failed. Always discards the staging dir.
export async function finishNmClone(
  clone: NmClone,
  worktreePath: string,
): Promise<number | null> {
  const rels = await clone.staged;
  if (rels === null) {
    discardNmClone(clone);
    return null;
  }
  let moved = 0;
  for (const rel of rels) {
    const src = join(clone.tmpDir, rel);
    const dst = join(worktreePath, rel);
    if (!existsSync(dirname(dst)) || existsSync(dst)) continue;
    try {
      renameSync(src, dst);
      moved++;
    } catch {
      // leave it staged; the discard below sweeps it up
    }
  }
  discardNmClone(clone);
  return moved;
}

// A failed or partially-consumed staging dir can hold ~1M cloned inodes, so
// deletion is handed to a detached `rm -rf` so mkwt's exit never blocks on it.
// (After a fully-consumed stage only empty parent dirs remain — still fine.)
export function discardNmClone(clone: NmClone): void {
  if (!existsSync(clone.tmpDir)) return;
  spawn("rm", ["-rf", clone.tmpDir], {
    detached: true,
    stdio: "ignore",
  }).unref();
}

// Remove staging dirs left behind by crashed runs for this same worktree
// path. Only dirs whose embedded pid is dead are touched, so a
// concurrent mkwt for the same branch is never swept out from under.
function reapStaleStaging(worktreePath: string): void {
  const parent = dirname(worktreePath);
  const prefix = `${basename(worktreePath)}.nm-staging-`;
  if (!existsSync(parent)) return;
  for (const entry of readdirSync(parent)) {
    if (!entry.startsWith(prefix)) continue;
    const pid = Number(entry.slice(prefix.length));
    if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) continue;
    spawn("rm", ["-rf", join(parent, entry)], {
      detached: true,
      stdio: "ignore",
    }).unref();
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
