#!/usr/bin/env bash
# Both packages, packed as they are published, against a running ShipLean. Not part of CI. README.md says what it needs.
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
Usage: e2e/run.sh --collector <address> --shiplean <address> --projects <key>,<key>
                  [--stop <command> --start <command>]
SHIPLEAN_AGENT_TOKEN must hold an agent's token with the read scope. For a ShipLean on this machine,
SHIPLEAN_SIGN_IN_EMAIL and SHIPLEAN_SIGN_IN_PASSWORD must name an account that is a member of both projects.
USAGE
  exit 2
}

collector='' shiplean='' projects='' stop='' start=''
while [[ $# -gt 0 ]]; do
  [[ $# -ge 2 ]] || usage
  case "$1" in
    --collector) collector=$2 ;;
    --shiplean) shiplean=$2 ;;
    --projects) projects=$2 ;;
    --stop) stop=$2 ;;
    --start) start=$2 ;;
    *) usage ;;
  esac
  shift 2
done

# Both libraries have a public default: without an address given here, nothing runs.
[[ -n "$collector" && -n "$shiplean" && "$projects" == ?*,?* ]] || usage
[[ -n "${SHIPLEAN_AGENT_TOKEN:-}" ]] || usage
[[ "$shiplean" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:|/|$) ]] &&
  [[ -z "${SHIPLEAN_SIGN_IN_EMAIL:-}" || -z "${SHIPLEAN_SIGN_IN_PASSWORD:-}" ]] && usage
[[ -n "$stop" && -z "$start" ]] && usage
[[ -z "$stop" && -n "$start" ]] && usage

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# E2E_WORK keeps the packed packages and the built server between runs of your own.
if [[ -n "${E2E_WORK:-}" ]]; then
  work=$E2E_WORK
  mkdir -p "$work"
else
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
fi
rm -rf "$work/packs" "$work/app" "$work/nuget/shiplean.findings.mcp"
mkdir -p "$work/packs" "$work/app"

echo "Packing both packages"
(cd "$repo/js" && npm ci --no-audit --no-fund >/dev/null && npm pack --pack-destination "$work/packs" >/dev/null)
dotnet pack "$repo/dotnet/src/ShipLean.Findings.Mcp" -c Release -m:2 -o "$work/packs" -v quiet

echo "Installing them"
cp -r "$repo/e2e/check.mjs" "$repo/e2e/web" "$repo/e2e/server" "$work/app/"
playwright=$(cd "$repo/js" && node -p "require('./package.json').devDependencies['@playwright/test']")
(
  cd "$work/app"
  echo '{ "private": true, "type": "module" }' >package.json
  npm install --no-audit --no-fund "$work"/packs/*.tgz "playwright@$playwright" >/dev/null
  npx playwright install chromium
)

nupkg=$(basename "$work"/packs/*.nupkg .nupkg)
cat >"$work/app/server/nuget.config" <<NUGET
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="packed" value="$work/packs" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="packed"><package pattern="ShipLean.Findings.Mcp" /></packageSource>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
  </packageSourceMapping>
</configuration>
NUGET
# A package folder of its own: the machine's may hold an older package with the same version.
NUGET_PACKAGES="$work/nuget" dotnet build "$work/app/server" -c Release -m:2 -v quiet \
  -p:FindingsVersion="${nupkg#ShipLean.Findings.Mcp.}" -o "$work/app/server/out"

E2E_COLLECTOR=$collector E2E_SHIPLEAN=$shiplean E2E_PROJECTS=$projects E2E_STOP=$stop E2E_START=$start \
  E2E_SERVER_DLL="$work/app/server/out/Notes.E2E.dll" node "$work/app/check.mjs"
