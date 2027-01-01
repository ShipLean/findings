# findings

The two libraries that count which features of an app are used, and send the counts to [ShipLean](https://github.com/ShipLean/ShipLean). Nothing is released yet.

| Folder | Package | What it counts |
|---|---|---|
| [`js/`](js/README.md) | `@shiplean/findings` (npm) | What people do in a web app |
| [`dotnet/`](dotnet/README.md) | `ShipLean.Findings.Mcp` (nuget.org) | The MCP tools agents call on an ASP.NET Core server |

Both send the same request, shown in [`contract/`](contract/), and have one version number.

To work on them, read [AGENTS.md](AGENTS.md).
