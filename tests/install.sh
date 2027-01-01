#!/usr/bin/env bash
# What an app gets: the packed packages, installed into empty apps with nothing of this repository around them.
# bash tests/install.sh artifacts 1.2.3
set -euo pipefail
packages="$(realpath "${1:?Usage: bash tests/install.sh <folder> <version>}")"
version="${2:?Usage: bash tests/install.sh <folder> <version>}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir "$work/web"
cd "$work/web"
npm init -y > /dev/null
npm pkg set type=module
npm install --no-audit --no-fund "$packages/shiplean-findings-$version.tgz" typescript@7.1.2
cat > app.ts <<'TS'
import { findings, type Tags } from '@shiplean/findings';

const tags: Tags = { format: 'pdf' };
findings.start({ app: 'ExampleApp', person: 'someone', collector: 'http://127.0.0.1:9/v1/findings' });
findings.track('deck.exported', 12, tags);
TS
npx tsc --strict --target es2022 --module nodenext --lib es2022,dom --noEmit app.ts
# Node runs the file as it is, dropping the types.
node app.ts
echo "The npm package imports in Node and typechecks."

# A package cache of its own, so that a package of the same version packed earlier can't stand in for this one.
export NUGET_PACKAGES="$work/nuget-cache"
dotnet new web -o "$work/server"
cd "$work/server"
# The packed name comes only from the folder, never from nuget.org.
cat > nuget.config <<XML
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="packed" value="$packages" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="packed"><package pattern="ShipLean.*" /></packageSource>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
  </packageSourceMapping>
</configuration>
XML
dotnet add package ShipLean.Findings.Mcp --version "$version"
# Calls the package, so that a package without its assembly fails here.
cat > Program.cs <<'CS'
using ShipLean.Findings.Mcp;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddMcpServer().WithHttpTransport().WithFindings("ExampleApp");
var app = builder.Build();
app.MapMcp("/mcp");
app.Run();
CS
dotnet build -c Release -m:4
echo "The NuGet package builds in an empty web app."
