# ShipLean.Findings.Mcp

Counts which MCP tools of an ASP.NET Core app are called, and sends the counts to [ShipLean](https://github.com/ShipLean/ShipLean) in the background.

Not released yet: `WithFindings` counts and sends nothing.

```csharp
builder.Services.AddMcpServer().WithHttpTransport().WithFindings("ExampleApp");
```
