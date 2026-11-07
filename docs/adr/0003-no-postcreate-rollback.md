# 0003 — No rollback on post-create step failure

**Status:** Accepted
**Date:** 2026-05-21

## Context

mkwt runs several steps after `git worktree add` succeeds:
`direnv allow`, the dependency install, any configured `postCreate`
commands, plus writing the VSCode and Claude tint files. Any of these can fail.

The two questions: do we leave the worktree behind in a partially-set-up
state, or do we tear it back down?

## Decision

**No rollback on post-create failure.** If `git worktree add` itself
fails, nothing exists to clean up. If a post-create step fails, the
worktree is preserved, mkwt exits non-zero, and the error message
includes a copy-pasteable `Retry: <command>` hint.

## Consequences

- The user can recover the worktree by re-running the failing command
  (`pnpm install`, etc.) — no need to recreate the worktree from scratch.
- A flaky `pnpm install` (network blip, registry hiccup) won't destroy
  branch state, especially in the `--current` and default-branch
  modes where mkwt has already pushed the new branch to `origin`.
- Some inconsistent states are visible: the worktree exists, the tint
  files were written, but `pnpm install` never finished. Users have to
  notice the non-zero exit and address it.

## Alternatives considered

- **Full rollback** (`git worktree remove --force` + `git branch -D` +
  optional `git push origin --delete`). Rejected:
  - Has to track which branch operations were ours vs preexisting (the
    remote-exists path doesn't create the branch, the other two do —
    and only those two push).
  - Has to handle the user already being `cd`'d into the directory
    we're trying to nuke.
  - Burns down state on recoverable errors; user-hostile.
- **Selective rollback** (roll back on "fatal" steps only). Rejected:
  the classification is fuzzy and would drift as we add steps. The
  honest answer is "we can't generically know which failures are fatal."
