# 0005 — Seed node_modules via APFS clonefile, reconcile with the install

**Status:** Accepted
**Date:** 2026-07-27

## Context

Creating a fresh worktree of a large pnpm monorepo took ~46s, of which ~40s was
`pnpm install`. The store was already warm and the lockfile resolved — the
time went to _linking_ ~3.6k packages into node_modules plus dependency
postinstall scripts. Every new worktree re-did work whose result already
existed on disk in the main worktree's node_modules.

Measured on an M-series Mac against that monorepo (2.4 GB root
node_modules, 106 node_modules dirs across the workspace, ~1M inodes):

| Approach                                   | Time                                                       |
| ------------------------------------------ | ---------------------------------------------------------- |
| `pnpm install` from scratch (warm store)   | ~40s                                                       |
| `cp -Rc` (per-file userspace walk)         | > 5 min                                                    |
| single `clonefile(2)` of root node_modules | ~11s                                                       |
| `clonefile(2)` with `.pnpm/*` fanned out   | ~7.6s                                                      |
| `pnpm install` on top of a cloned tree     | ~13s (5 pkgs relinked; rest is the repo's own postinstall) |

## Decision

When creating a worktree on macOS in a repo with a lockfile, mkwt **clones every
node_modules dir from the main worktree** into a staging dir next to the
future worktree using `clonefile(2)` (copy-on-write, near-zero extra disk),
then renames them into place once `git worktree add` finishes, then runs
the package manager's install as before.

Key properties:

- **The clone is an optimization, never a source of truth.** The install
  still runs and reconciles the seeded tree against the branch's lockfile.
  A stale main worktree just means a slightly longer reconcile — never a
  wrong result. This is what makes seeding safe by construction.
- **The clone overlaps the fetch + checkout.** It starts before
  `determineCreationMode`'s fetches and is awaited only by the install
  step, so most of its ~8s hides behind git.
- **Staging + rename, not clone-in-place.** `git worktree add` requires a
  missing/empty target dir, so the clone lands in
  `<worktreePath>.nm-staging-<pid>` (same volume → the final move is a
  `rename(2)`). Staged dirs whose parent doesn't exist on the new branch
  (package removed) are skipped; pnpm cleans up drift.
- **clonefile is invoked from a small python3 helper**
  (`src/clone-node-modules.py`, stdlib-only ctypes). Node has no way to
  issue the syscall without a native dependency, and per-file userspace
  copies (`cp -Rc`, `ditto --clone`) are orders of magnitude slower than
  in-kernel directory clones. The root `.pnpm` dir is cloned per-subdir
  across a thread pool (~30% faster than one big clone).
- **Fallbacks everywhere.** Not macOS, `MKWT_NO_NM_CLONE` set, no python3,
  no node_modules in the main worktree, or any clone error → mkwt behaves
  exactly as before (a full install). Failure or crash leftovers are
  swept by a detached `rm -rf` (staging dirs embed the owning pid; stale
  ones from dead pids are reaped on the next run).

## Consequences

- Fresh worktree of that monorepo: ~46s → ~20s wall-clock; the pnpm
  step drops from ~40s to ~13s, almost all of which is the repo's own
  postinstall script.
- Cloned files are copy-on-write: no meaningful disk cost, and edits in
  one worktree never leak into another.
- pnpm's store hardlink relationship is not preserved by clones (clones
  reference extents, not inodes). Runtime behavior is unaffected; disk
  stays shared via COW either way.
- A killed mkwt can briefly leave a `<name>.nm-staging-<pid>` dir beside
  the worktrees; it is COW (near-zero real size) and reaped on the next
  run for that branch.
- Linux gets no speedup (clonefile is Darwin-only). If mkwt ever needs the
  same trick there, `cp --reflink` on btrfs/XFS is the analogue.
