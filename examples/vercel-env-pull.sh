#!/usr/bin/env bash
# mkwt postCreate hook: link a new worktree to Vercel the same way the main
# worktree is linked, then pull development env vars into .env.local.
#
# .vercel/ is gitignored, so a fresh worktree is never linked. This copies only
# the link files (project.json, repo.json) — not cache/, output/ or pulled
# .env.*.local files — and runs `vc env pull` where each link applies:
#   - .vercel/project.json at the root or in any subfolder (`vc link`)
#   - .vercel/repo.json at the root (`vc link --repo`): one pull per project,
#     run from the project's `directory`, which is how the CLI picks a project.
#
# Runs from the new worktree with MKWT_MAIN_WORKTREE set. Exits 0 when the repo
# isn't linked; exits 1 if any pull failed, after trying the rest.
set -uo pipefail

main="${MKWT_MAIN_WORKTREE:?MKWT_MAIN_WORKTREE not set}"
wt="${MKWT_WORKTREE:-$PWD}"
failed=0

pull_in() {
  local dir="$1"
  if [ ! -d "$wt/$dir" ]; then
    echo "vercel: skipping $dir (not on this branch)"
    return
  fi
  echo "vercel: env pull in $dir"
  (cd "$wt/$dir" && vc env pull --yes) || failed=1
}

# Every .vercel/ folder in the main worktree, skipping node_modules and .git.
while IFS= read -r vdir; do
  if [ "$vdir" = "$main/.vercel" ]; then
    rel="."
  else
    rel="${vdir#"$main"/}"
    rel="${rel%/.vercel}"
  fi

  linked=0
  for f in project.json repo.json; do
    if [ -f "$vdir/$f" ]; then
      mkdir -p "$wt/$rel/.vercel" && cp "$vdir/$f" "$wt/$rel/.vercel/" && linked=1
    fi
  done
  [ "$linked" = 1 ] || continue

  if [ -f "$vdir/project.json" ]; then
    pull_in "$rel"
  fi
  if [ "$rel" = "." ] && [ -f "$vdir/repo.json" ]; then
    while IFS= read -r pdir; do
      pull_in "$pdir"
    done < <(jq -r '.projects[]?.directory // empty' "$vdir/repo.json" | sort -u)
  fi
done < <(find "$main" -maxdepth 4 \( -name node_modules -o -name .git \) -prune -o -type d -name .vercel -print 2>/dev/null)

exit "$failed"
