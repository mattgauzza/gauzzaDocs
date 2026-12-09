#!/bin/bash
# Installs gauzzaDocs on a Mac:
#   curl -fsSL https://mattgauzza.github.io/gauzzaDocs/install.sh | bash
#
# It downloads the latest release from GitHub, checks it against the SHA-512 the release
# publishes, puts gauzzaDocs.app in Applications and opens it. Downloaded with curl, the app
# carries no quarantine flag, so macOS opens it without the "can't verify" warning.
#
# Everything runs inside main(), so a download cut off halfway runs nothing.

main() {
  set -euo pipefail

  local repo="https://github.com/mattgauzza/gauzzaDocs/releases/latest/download"
  local app_name="gauzzaDocs.app"

  say() { printf '%s\n' "$*"; }
  fail() { printf 'gauzzaDocs install: %s\n' "$*" >&2; exit 1; }

  [ "$(uname -s)" = "Darwin" ] || fail "this installer is for macOS. On Windows and Linux, download gauzzaDocs from https://mattgauzza.github.io/gauzzaDocs/"
  if [ "$(uname -m)" != "arm64" ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" != "1" ]; then
    fail "gauzzaDocs for Mac needs Apple Silicon (M1 or later). Intel Macs aren't supported yet."
  fi

  # Global, not local: the cleanup runs after main() has returned.
  GAUZZADOCS_TMP="$(mktemp -d "${TMPDIR:-/tmp}/gauzzadocs.XXXXXX")"
  trap 'rm -rf "${GAUZZADOCS_TMP:-}"' EXIT
  local tmp="$GAUZZADOCS_TMP"

  say "Finding the latest gauzzaDocs..."
  local manifest zip sha version
  manifest="$(curl -fsSL "$repo/latest-mac.yml")" || fail "couldn't reach GitHub. Check your connection and try again."
  version="$(printf '%s\n' "$manifest" | sed -n 's/^version: *//p' | head -n 1)"
  zip="$(printf '%s\n' "$manifest" | sed -n 's/^path: *//p' | head -n 1)"
  sha="$(printf '%s\n' "$manifest" | sed -n 's/^sha512: *//p' | head -n 1)"
  case "$zip" in
    gauzzaDocs-*-mac-arm64.zip) ;;
    *) fail "the latest release has no Mac download yet. Try again in a few minutes." ;;
  esac
  [ -n "$sha" ] || fail "the latest release has no checksum for $zip."

  say "Downloading gauzzaDocs $version..."
  curl -fL --progress-bar -o "$tmp/$zip" "$repo/$zip" || fail "the download didn't finish. Try again."

  local got
  got="$(openssl dgst -sha512 -binary "$tmp/$zip" | base64 | tr -d '\n')"
  [ "$got" = "$sha" ] || fail "the download doesn't match the release's checksum, so it wasn't installed. Try again."

  ditto -x -k "$tmp/$zip" "$tmp/unpacked" || fail "couldn't unpack the download."
  [ -d "$tmp/unpacked/$app_name" ] || fail "the download has no $app_name in it."

  # /Applications when you can write there, otherwise the Applications folder in your home folder.
  local dest="/Applications"
  if [ ! -w "$dest" ] || { [ -e "$dest/$app_name" ] && [ ! -w "$dest/$app_name" ]; }; then
    dest="$HOME/Applications"
    mkdir -p "$dest"
  fi

  if pgrep -xq gauzzaDocs; then
    say "Closing gauzzaDocs so it can be updated..."
    osascript -e 'tell application "gauzzaDocs" to quit' >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      pgrep -xq gauzzaDocs || break
      sleep 1
    done
    pgrep -xq gauzzaDocs && fail "gauzzaDocs is still open. Quit it and run this again."
  fi

  rm -rf "$dest/$app_name"
  ditto "$tmp/unpacked/$app_name" "$dest/$app_name"
  xattr -dr com.apple.quarantine "$dest/$app_name" 2>/dev/null || true

  say "Installed gauzzaDocs $version in $dest. Opening it now."
  open "$dest/$app_name"
}

main "$@"
