# 0004 — Batch creation: serial worktree adds, capped-parallel post-create

**Status:** Accepted
**Date:** 2026-06-30

## Context

mkwt now accepts more than one branch in a single invocation (batch mode).
Each branch needs its own worktree plus the full post-create flow
(dependency install, `postCreate` commands, `git push`, `direnv allow`,
tints).

Two forces pull against each other:

- **`git worktree add` mutates shared repo state** (`.git/worktrees/`,
  refs, the index lock). Running several concurrently risks lock
  contention and racy failures.
- **Post-create is the slow part** and is isolated per worktree directory,
  so it is safe to overlap — but each worktree already fans out up to four
  concurrent subprocesses internally. Overlapping N worktrees with no
  ceiling means N parallel `pnpm install` + `pnpm build` runs competing
  for CPU, IO, network, and the shared turbo cache. On a big batch that
  thrashes the machine and can end up slower than sequential.

## Decision

Batch runs in **two phases**:

1. **Serial creation.** Iterate branches one at a time, running only
   `git worktree add` (and the idempotency checks) sequentially. No git
   lock contention; deterministic creation order.
2. **Capped-parallel post-create.** Fan the post-create flow out across the
   successfully-created worktrees through a **concurrency cap of 3**. Each
   worktree still runs its own internal step-parallelism, so at most ~3
   `pnpm install`s overlap at once.

The cap is a fixed constant (3), not configurable for now.

## Consequences

- Wall-clock is much better than fully-sequential while the worst case
  stays bounded — a 50-branch batch never spawns 50 concurrent installs.
- The orchestrator is meaningfully more complex than a plain loop: a
  two-phase structure plus a bounded worker pool, and per-branch log lines
  must be prefixed (`[feat/a] …`) because output now interleaves.
- The single-branch path is untouched — batch is a sibling code path
  entered only when 2+ branches are passed (see CONTEXT.md → Batch mode).
- If 3 turns out wrong for some machines, it becomes a config knob later;
  that's a small change, but reverting the two-phase shape itself is not.

## Alternatives considered

- **Plain sequential** (finish each branch fully before the next).
  Simplest and race-free, but leaves most of the wall-clock on the table
  on multi-branch batches. Rejected as the default; it was the obvious
  fallback if the fan-out proved too fiddly.
- **Unlimited parallel post-create.** Simplest fan-out code, maximum
  theoretical speed, real thrash/OOM risk on large batches. Rejected.
- **Parallelize `git worktree add` too.** Rejected: contends on the git
  index lock for no real payoff, since creation is the cheap phase.
