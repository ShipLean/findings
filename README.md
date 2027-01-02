# findings

The two libraries that count which features of an app are used, and send the counts to [ShipLean](https://github.com/ShipLean/ShipLean).

| Folder | Package | What it counts |
|---|---|---|
| [`js/`](js/README.md) | `@shiplean/findings` (npm) | What people do in a web app |
| [`dotnet/`](dotnet/README.md) | `ShipLean.Findings.Mcp` (nuget.org) | The MCP tools agents call on an ASP.NET Core server |

Both send the same request, shown in [`contract/`](contract/), and have one version number.

The web library also counts sessions and active users: start it when your own server says counting is on, say who is signed in with `identify`, and turn it off by not starting it or with `stop`. It keeps a random id in the cookie `findings_session`, only for your own site, until 30 minutes after the last use; where a cookie for statistics needs consent, your app has to see to it.

To work on them, read [AGENTS.md](AGENTS.md).

## Checking both against a running ShipLean

`e2e/run.sh` packs both packages as a release does and installs them in a small page and a small MCP server. It clicks and calls a known set, waits for both to send, and compares the numbers that `findings_report` gives back. It isn't part of CI, as it needs a ShipLean that is running.

It needs the .NET 10 SDK, Node 24 or later, and two projects with Findings on, each with its own app name. Your account must be a member of both.

`e2e/token.mjs` gets the token the numbers are read with, and runs the command after `--` with it:

```sh
node e2e/token.mjs https://shiplean.example.com -- \
  e2e/run.sh --collector https://shiplean.example.com/v1/findings --shiplean https://shiplean.example.com --projects AAA,BBB
```

It prints an address to open in a browser on the same machine, where you sign in and allow read access. The token goes into the command's environment only: it isn't printed or stored. It lives 1 hour, and the script revokes it when the command ends. If the script is killed before that, revoke it under Your profile, Connected agents.

For a ShipLean on this machine, give `http://127.0.0.1:<port>` instead, and also set `SHIPLEAN_SIGN_IN_EMAIL` and `SHIPLEAN_SIGN_IN_PASSWORD`, with which `run.sh` reads what the Findings page shows. With a token of your own in `SHIPLEAN_AGENT_TOKEN`, call `run.sh` without `token.mjs`.

- `--collector` is where both libraries send. It has no default, so nothing goes to a public address unless you name one.
- `--shiplean` is where the numbers are read back, and `--projects` names the two projects.
- To check a function in front of the collector, give its address as `--collector`.
- `--stop <command> --start <command>` also checks an outage: nothing changes for the page or the tools while ShipLean is down, and counting resumes after the first pause of 1 minute. The two commands stop ShipLean and start it again at the same address with its data, and return once that is done. If the run fails or is stopped in between, `--start` still runs.
- `E2E_WORK=<folder>` keeps the packed packages and the built server. The server there can be run on its own, to see what an agent's client calls itself: set `Findings__Collector`, connect the client to `/mcp` and call `add_note`. It prints what the client says it is.

What a run leaves behind, for good:

- Events in both projects, so use projects made for testing.
- 2 installations in the first project and 1 in the second, with new names each time, and 1 more in the first with an outage. A project holds 1,000.

Don't run two at once on the same projects: each would count the other's events.

Not compared:

- A tool call's outcome (`ok` or `error`) and how long it took, which neither the report nor the page gives.
- The times of the events.
- For a ShipLean on another machine, what only the Findings page shows, such as the agents' names. Look at the page once.
