# findings

The two libraries that count which features of an app are used, and send the counts to [ShipLean](https://github.com/ShipLean/ShipLean). Nothing is released yet.

| Folder | Package | What it counts |
|---|---|---|
| [`js/`](js/README.md) | `@shiplean/findings` (npm) | What people do in a web app |
| [`dotnet/`](dotnet/README.md) | `ShipLean.Findings.Mcp` (nuget.org) | The MCP tools agents call on an ASP.NET Core server |

Both send the same request, shown in [`contract/`](contract/), and have one version number.

To work on them, read [AGENTS.md](AGENTS.md).

## Checking both against a running ShipLean

`e2e/run.sh` packs both packages as a release does and installs them in a small page and a small MCP server. It clicks and calls a known set, waits for both to send, and compares every number from `findings_report`. It isn't part of CI, as it needs a ShipLean that is running.

It needs the .NET 10 SDK, Node 24 or later, and two projects with Findings on, each with its own app name. The run writes events to both, so use projects made for testing.

```sh
export SHIPLEAN_AGENT_TOKEN=...          # an agent's token with the read scope
export SHIPLEAN_SIGN_IN_EMAIL=...        # only for a ShipLean on this machine
export SHIPLEAN_SIGN_IN_PASSWORD=...
e2e/run.sh --collector http://127.0.0.1:5113/v1/findings --shiplean http://127.0.0.1:5113 --projects MOB,EMPT
```

- `--collector` is where both libraries send. It has no default, so nothing goes to a public address unless you name one.
- `--shiplean` is where the numbers are read back, and `--projects` names the two projects.
- For a ShipLean on this machine it also signs in and reads what the Findings page shows. The account must be a member of both projects.
- To check a function in front of the collector, give its address as `--collector`.
- `--stop <command> --start <command>` also checks an outage: nothing changes for the page or the tools while ShipLean is down, and counting resumes after the first pause of 1 minute. The two commands stop ShipLean and start it again at the same address with its data, and return once that is done.
- `E2E_WORK=<folder>` keeps the packed packages and the built server. The server there can be run on its own, to see what an agent's client calls itself: set `Findings__Collector`, connect the client to `/mcp` and call `add_note`. It prints what the client says it is.
