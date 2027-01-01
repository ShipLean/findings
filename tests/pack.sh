#!/usr/bin/env bash
# Packs both packages into artifacts/ at one version: bash tests/pack.sh 1.2.3
set -euo pipefail
version="${1:?Usage: bash tests/pack.sh <version>}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
rm -rf artifacts
mkdir artifacts

dotnet pack dotnet/Findings.slnx -c Release -o artifacts -p:Version="$version"

# npm takes the version from package.json, so it is set for the pack and then put back.
cd js
[[ -d node_modules ]] || npm ci --no-audit --no-fund
saved="$(mktemp -d)"
cp package.json package-lock.json "$saved"
trap 'cp "$saved/package.json" "$saved/package-lock.json" .; rm -rf "$saved"' EXIT
npm version "$version" --no-git-tag-version --allow-same-version > /dev/null
npm pack --pack-destination ../artifacts
