#!/bin/bash -xve

# Fetches warpsz.wasm from the published npm package @alleninstitute/warpsz
# (https://github.com/AllenInstitute/warpsz, crate `warpsz-wasm`: pure-Rust
# zstd, no imports), as built and released by that repository's CI:
#
#     ./fetch_wasm.sh [VERSION]

cd "$(dirname "$0")"
version="${1:-0.1.2}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# npm pack checks the tarball against the registry's integrity hash
(cd "$tmp" && npm pack "@alleninstitute/warpsz@$version")
tar -xzf "$tmp"/alleninstitute-warpsz-"$version".tgz -C "$tmp" package/warpsz.wasm
cp "$tmp/package/warpsz.wasm" warpsz.wasm
