// A small MCP server with the packed package, on this machine only.
using System.Security.Claims;
using Notes.E2E;
using ShipLean.Findings.Mcp;

var builder = WebApplication.CreateBuilder(args);

// The package has a public default, so a run must say where it sends.
if (string.IsNullOrWhiteSpace(builder.Configuration["Findings:Collector"]))
{
    Console.Error.WriteLine("Set Findings__Collector to the collector's address.");
    return 2;
}

builder.Services.AddHttpContextAccessor();
builder.Services.AddMcpServer()
    .WithFindings(builder.Configuration["App"] ?? "Notes App")
    .WithHttpTransport(options => options.Stateless = true)
    .WithTools<NoteTools>();

var app = builder.Build();

// Stands in for the app's sign-in: the person is whoever the header names.
app.Use((context, next) =>
{
    if (context.Request.Headers["X-E2E-Person"].ToString() is { Length: > 0 } person)
    {
        context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", person)], "e2e"));
    }

    return next(context);
});

app.MapMcp("/mcp");
await app.RunAsync();
return 0;
