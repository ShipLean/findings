# Working on the Findings packages

Two libraries count which features of an app are used and send the counts to a collector, `POST /v1/findings`. This repository is public.

## Commands

You need the .NET 10 SDK and Node 24 or later. Docker is needed where WebKit can't start.

| What | Command |
|---|---|
| Everything, before you hand in work | `bash tests/run.sh` |
| JavaScript, one spec file while you work | `cd js && npm run typecheck && npx playwright test tests/stub.spec.ts --project=chromium` |
| .NET, one test class while you work | `timeout 300 dotnet test dotnet/Findings.slnx --filter "FullyQualifiedName~FindingsQueueTests"` |
| The browser library's size, after a build | `cd js && npm run size` |
| Both packages, into `artifacts/` | `bash tests/pack.sh 0.0.0` |
| Install what was packed into empty apps | `bash tests/install.sh artifacts 0.0.0` |

The browser tests run against `dist/`, so build (`npm run typecheck` or `npm run build`) before `npx playwright test`.

## Layout

| Folder | What is there |
|---|---|
| `contract/` | Sample requests. The .NET tests are held to `batch-mcp.json`, the npm specs to both |
| `js/src/` | The npm package. `wire.ts` is the request's shape; `version.ts` is written by the build |
| `js/tests/` | Playwright specs; `support/` holds the stub collector, the page server and the guard |
| `dotnet/src/ShipLean.Findings.Mcp/Setup/` | `WithFindings` and the two settings |
| `…/Queue/` | What waits between a tool call and the sender |
| `…/Wire/` | The request's shape |
| `…/Calls/` | Counting the tool calls, and `FindingsContext` |
| `…/Sending/` | Getting the counts to the collector |
| `dotnet/tests/ShipLean.Findings.Mcp.Tests/` | NUnit and Shouldly; `Support/` holds the stub collector |

## Rules

- A request's shape has one type in each package, and `contract/` has a sample of it. Change them only with the collector.
- Neither library may slow or break its app.
- Both send from every host and environment. Never check for a local address, a test browser or an environment to stay silent.
- One public type per file. Test names are `Subject_WhenX_ShouldY`.
- The browser library is at most 1.9 kB (1,900 bytes), measured as a page gets it: `dist/` bundled, minified and gzipped. `dist/` itself stays as `tsc` writes it.
- The .NET package's clock is `FindingsClock` (`Setup/`), one for the filter and the sender so that `at` and `sent` agree. Never take the app's `TimeProvider`, and never read the time any other way. Wait with `Task.Delay(period, clock.Time, token)`. A test registers a `FindingsClock` around a `FakeTimeProvider` after `WithFindings`; in the browser it uses Playwright's `page.clock`. No `PeriodicTimer`: a fake clock replays every skipped tick.
- No sleeps in tests, no retries, no ignored tests.
- Warnings are errors. Fix the warning; no `#pragma warning disable` and no `NoWarn`.
- Put no code in a package that only tests use.

## No request leaves the machine

- Browser specs import `test` from `tests/support/fixtures.ts`, never from `@playwright/test`. It gives every context a proxy, and replaces Node's `fetch`: both stop and record whatever isn't for `127.0.0.1` or `localhost`, and fail the test. Node's `http` and sockets are not covered, so don't send with them to another host.
- .NET tests set `Findings:Collector` wherever they call `WithFindings`, in the same file. `CollectorAddressGuardTests` reads the sources for that.
- Around every .NET test, `HttpClient.DefaultProxy` stops and records what isn't for this machine, and the test fails (`Support/NoRequestLeavesAttribute.cs`). That holds however the configuration was built, as long as a handler keeps the default proxy: setting `Proxy` or `UseProxy` is banned.

## Releases

Every merge to `main` runs `.github/workflows/release.yml`, which tests, packs and publishes both packages with trusted publishing. There are no tags: the version is `0.1.<run number>`, and its first two parts are in that file. The Actions variable `NUGET_USER` names the nuget.org account.

Before the first merge:

- npm lets a package trust a workflow only after the package exists, so its first version is published by hand. `npm trust` needs npm 11.15 or later. Publish `0.0.0`, then `npm trust github @shiplean/findings --repo ShipLean/findings --file release.yml --allow-publish`, and merge within 2 days.
- nuget.org needs a trusted publishing policy for the repository `ShipLean/findings` and the workflow `release.yml`.

If one publish job fails, use "Re-run failed jobs". "Re-run all jobs" fails on the npm version that already exists.
