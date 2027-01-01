#!/bin/bash
# Builds the macOS archives of cascadegraph-measure and the Homebrew formula for them.
#   ./packaging/homebrew/build-release.sh            both Mac processors (release)
#   TARGETS=aarch64-apple-darwin BASE_URL=file://$PWD/dist ./packaging/homebrew/build-release.sh
# Output goes to dist/. Nothing is uploaded.
set -euo pipefail
cd "$(dirname "$0")/../.."

crate=tools/cascadegraph-measure
version="$(sed -n 's/^version = "\(.*\)"/\1/p' "$crate/Cargo.toml")"
TARGETS="${TARGETS:-aarch64-apple-darwin x86_64-apple-darwin}"
BASE_URL="${BASE_URL:-https://github.com/ElusiveParadox/cascadegraph/releases/download/measure-v$version}"

mkdir -p dist
# A target that is not built gets no valid checksum, so it cannot be installed by mistake.
sha_arm64=not-built
sha_x86_64=not-built
for target in $TARGETS; do
  rustup target add "$target" >/dev/null
  cargo build --release --locked --manifest-path "$crate/Cargo.toml" --target "$target"
  archive="dist/cascadegraph-measure-$version-$target.tar.gz"
  tar -czf "$archive" -C "$crate/target/$target/release" cascadegraph-measure
  sum="$(shasum -a 256 "$archive" | cut -d' ' -f1)"
  case "$target" in
    aarch64-apple-darwin) sha_arm64="$sum" ;;
    x86_64-apple-darwin) sha_x86_64="$sum" ;;
    *) echo "unsupported target: $target" >&2; exit 1 ;;
  esac
done

sed -e "s|@VERSION@|$version|g" -e "s|@BASE_URL@|$BASE_URL|g" \
  -e "s|@SHA_ARM64@|$sha_arm64|" -e "s|@SHA_X86_64@|$sha_x86_64|" \
  packaging/homebrew/cascadegraph-measure.rb.in > dist/cascadegraph-measure.rb
echo "Built version $version into dist/"
