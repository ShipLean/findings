#!/usr/bin/env bash
# Everything CI checks about the code, both packages side by side. Needs the .NET 10 SDK and Node 24 or later.
# WebKit needs system libraries that not every machine has: then its tests run in Playwright's image, with Docker.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# As on a server.
export TZ=UTC

javascript() {
  cd js
  npm ci --no-audit --no-fund
  # In CI the browsers' system libraries are installed too, which needs root.
  npx playwright install ${CI:+--with-deps} chromium firefox webkit
  npm run typecheck
  npm run size
  if [[ -n "${CI:-}" ]] || node -e "require('@playwright/test').webkit.launch().then((b) => b.close(), () => process.exit(1))"; then
    npx playwright test
  else
    npx playwright test --project=chromium --project=firefox
    echo "WebKit can't start on this machine: its tests run in Playwright's image."
    docker run --rm --init --ipc=host --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD/..:/work" -w /work/js \
      "mcr.microsoft.com/playwright:v$(node -p "require('@playwright/test/package.json').version")-resolute" \
      npx playwright test --project=webkit
  fi
}

dotnet_package() {
  dotnet restore dotnet/Findings.slnx
  dotnet build dotnet/Findings.slnx -c Release --no-restore -m:4
  dotnet test dotnet/Findings.slnx -c Release --no-build
}

# Each side's output is marked, and each side's failure is the script's.
(javascript 2>&1 | sed -u 's/^/js     | /') &
js_side=$!
(dotnet_package 2>&1 | sed -u 's/^/dotnet | /') &
dotnet_side=$!

failed=0
wait "$js_side" || { echo "The JavaScript package failed."; failed=1; }
wait "$dotnet_side" || { echo "The .NET package failed."; failed=1; }
exit "$failed"
