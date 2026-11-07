# 0002 — Subprocess `cd` via tempfile + env var + shell-function wrapper

**Status:** Accepted
**Date:** 2026-05-21

## Context

A POSIX subprocess cannot change its parent shell's working
directory. mkwt is a Node binary whose most-used outcome is "drop me
into the worktree it just created" — so it needs an explicit
mechanism to coordinate with the parent shell.

## Decision

Mirror [`git-worktree-clean`](https://github.com/adrianbw/git-worktree-clean)'s pattern:

1. `install.sh` injects a `mkwt() { ... }` shell function into
   `~/.zshrc` and `~/.bashrc`.
2. The function creates a tempfile (`mktemp -t mkwt.XXXXXX`), exports
   its path as `MKWT_CD_FILE`, then invokes the actual binary
   (`command mkwt`).
3. The binary writes the target directory to that file at the end of a
   successful run.
4. After the binary exits, the shell function reads the file and
   `cd`s into it. If the directory has an `.envrc` and `direnv` is on
   `PATH`, it then runs `direnv allow`. This also covers a worktree
   that already existed, where the binary skips its own post-create
   `direnv allow`.
5. `--no-switch` short-circuits by simply not writing the file.

## Consequences

- Single install path: `~/.local/bin/mkwt` (binary) **plus** the shell
  function. Users can't use mkwt with only one of the two — the wrapper
  is required for `cd` to work.
- Direct invocation from non-interactive contexts (CI scripts, etc.)
  still works; the binary is callable as `command mkwt` from inside
  the function and as `mkwt` outside the shell. The wrapper just won't
  fire.
- `MKWT_CD_FILE` becomes part of the tool's contract. Renaming or
  removing it is a breaking change for anyone whose `.zshrc` was
  populated by an older `install.sh`.

## Alternatives considered

- **Print path on stdout; shell function `cd "$(mkwt …)"`.** Rejected:
  every log line then has to go to stderr without exception, which is
  fragile (a single `console.log` in the wrong place silently breaks
  `cd`).
- **Eliminate the binary; ship mkwt as a pure shell function that
  `exec`s `tsx`.** Rejected: forces every install to keep the repo on a
  specific path and to bake that path into the `.zshrc` block, making
  the shell function fragile to relocations.
