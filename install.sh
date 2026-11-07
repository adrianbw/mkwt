#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
BIN_DIR="$HOME/.local/bin"
WRAPPER="$REPO_DIR/bin/mkwt"
LINK="$BIN_DIR/mkwt"

echo "Installing mkwt..."

# Install dependencies
echo "→ Installing dependencies with pnpm..."
cd "$REPO_DIR"
if command -v pnpm >/dev/null 2>&1; then
  pnpm install
elif command -v corepack >/dev/null 2>&1; then
  corepack pnpm install
else
  echo "✗ pnpm not found. Install it (e.g. 'npm i -g pnpm', 'brew install pnpm', or enable corepack) and re-run." >&2
  exit 1
fi

# Make wrapper executable
chmod +x "$WRAPPER"

# Create bin directory if needed
mkdir -p "$BIN_DIR"

# Create symlink (replace if exists)
if [ -L "$LINK" ] || [ -e "$LINK" ]; then
  echo "→ Replacing existing $LINK"
  rm "$LINK"
fi
ln -s "$WRAPPER" "$LINK"
echo "→ Symlinked $LINK → $WRAPPER"

# Install shell function so the binary can cd the parent shell.
# The function wraps the binary, passes a temp file via env var, and cd's
# into whatever path the binary writes to that file.
MKWT_FUNCTION_BLOCK="$(cat <<'EOF'
# >>> mkwt shell function >>>
mkwt() {
  local cd_file
  cd_file="$(mktemp -t mkwt.XXXXXX)" || return 1
  MKWT_CD_FILE="$cd_file" command mkwt "$@"
  local rc=$?
  if [ -s "$cd_file" ] && cd "$(cat "$cd_file")"; then
    if [ -f .envrc ] && command -v direnv >/dev/null 2>&1; then
      direnv allow
    fi
  fi
  rm -f "$cd_file"
  return $rc
}
# <<< mkwt shell function <<<
EOF
)"

install_shell_function() {
  local rcfile="$1"
  touch "$rcfile"
  if grep -qx "# >>> mkwt shell function >>>" "$rcfile"; then
    # Replace the installed block in place so re-running install.sh
    # picks up edits to the function.
    if ! grep -qx "# <<< mkwt shell function <<<" "$rcfile"; then
      echo "✗ $rcfile has a mkwt block start marker but no end marker. Fix it by hand and re-run." >&2
      return 1
    fi
    local tmp
    tmp="$(mktemp)"
    BLOCK="$MKWT_FUNCTION_BLOCK" awk '
      /^# >>> mkwt shell function >>>$/ { print ENVIRON["BLOCK"]; skip = 1; next }
      /^# <<< mkwt shell function <<<$/ { skip = 0; next }
      !skip
    ' "$rcfile" > "$tmp"
    cat "$tmp" > "$rcfile"
    rm -f "$tmp"
    echo "→ Updated shell function in $rcfile"
    return 0
  fi
  printf '\n%s\n' "$MKWT_FUNCTION_BLOCK" >> "$rcfile"
  echo "→ Added shell function to $rcfile"
}

install_shell_function "$HOME/.zshrc"
install_shell_function "$HOME/.bashrc"

# Check PATH
if ! echo "$PATH" | tr ':' '\n' | grep -qx "$BIN_DIR"; then
  echo ""
  echo "⚠ $BIN_DIR is not on your PATH."
  echo "  Add this to your shell profile (~/.zshrc or ~/.bashrc):"
  echo ""
  echo "    export PATH=\"\$HOME/.local/bin:\$PATH\""
  echo ""
fi

echo ""
echo "✓ Installed!"
echo ""
echo "  Next steps:"
echo "    1. Reload your shell:   source ~/.zshrc"
echo "    2. Run 'mkwt <branch>' from inside any git repo."
