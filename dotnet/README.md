# ShipLean.Findings.Mcp

Counts which MCP tools of an ASP.NET Core app are called, and sends the counts to [ShipLean](https://github.com/ShipLean/ShipLean) in the background. A tool call doesn't wait for it, and never fails or changes because of it.

## The one line

```csharp
builder.Services.AddMcpServer()
    .WithFindings("ExampleApp")   // first, so it also counts refused calls
    .WithHttpTransport(options => options.Stateless = true)
    .WithToolsFromAssembly();
```

The name is the app's own, at most 60 characters, and the same in every installation. Every tool is counted, new ones too.

Add `WithFindings` before the app's other call-tool filters. The first one added is the outermost, so a call that a later filter refuses is still counted, as an error.

## Who called

The person is the signed-in user's id. Name the claim that holds it:

```csharp
.WithFindings("ExampleApp", personClaim: "user_id")
```

Without a named claim, or when the user doesn't have it, `sub` is used, then the name identifier. Signed out, no person is sent.

## Tags and a number

Any code that runs during a tool call can add to its count:

```csharp
FindingsContext.Tag("template", "weekly");
FindingsContext.Number(slides.Count);
```

- A call has 10 tags at most. A tag's name is cut to 40 characters and its value, kept as text, to 100.
- A call has one number. The last one set is sent.
- A null value and a number that isn't finite are left out.
- Outside a tool call, both do nothing.

Tags are sent as they are. Never put in one a title, an email address, or anything else a person typed.

## Settings

Both are read before each event, from the app's configuration.

| Setting | Default | What it does |
|---|---|---|
| `Findings:Enabled` | `true` | `false` turns Findings off and empties what is waiting |
| `Findings:Collector` | `https://shiplean.app/v1/findings` | Where the counts go |

It sends from every environment, so block access to other hosts in an app's automated tests.

To turn it off from code, set the value and reload the configuration:

```csharp
configuration["Findings:Enabled"] = "false";
((IConfigurationRoot)configuration).Reload();
```

Without the reload, events that were waiting are still sent if it is turned on again before the next send.

## What is sent

For each tool call:

- the tool's name, and when the call ended
- `ok` or `error`, and how long it took
- the host the call came to, after the app's own forwarded headers
- the signed-in person's id, which the collector keeps only as a hash
- what the client says it is: its name and version, the `originator` header and the `User-Agent` header
- the tags and the number

With them go the app's name and the package's version.

**Never sent:** the tool's arguments, its result or the text of an error.

A call isn't counted when no tool has the name the client asked for, or when the tool's name isn't 1 to 100 letters, digits and `._:/-` that start with a letter or digit. A tool served by the app's own call-tool handler is counted as `unknown`. A tool that asks the client for more input is counted once, when it answers.

Counts are sent in batches, about 10 seconds after the first one waits. A batch that fails is dropped, so treat the numbers as close, not exact. Servers over stdio aren't counted: there is no host to say which installation it is.
