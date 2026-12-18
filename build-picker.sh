#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

# Build the persistent picker separately. No reinstall or restart of RexWeb.
cd "$(dirname "$0")"
src="${REXWEB_SRC:-$PWD/../rexweb}"
if [[ ! -f "$src/Sources/Core.swift" && -z "${REXWEB_SRC:-}" ]]; then
  src="$HOME/src/rexweb"
fi
if [[ ! -f "$src/Sources/Core.swift" ]]; then
  echo "Set REXWEB_SRC to the rexweb fork's checkout to build the warm picker." >&2
  exit 1
fi
mkdir -p .build
out=".build/TabJumpPicker.$$"
trap '\rm -f "$out"' EXIT
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14" \
  "$src/Sources/Core.swift" src/Picker.swift -o "$out"
mv "$out" .build/TabJumpPicker
