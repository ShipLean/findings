using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Server;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>What one test's app has. Findings is added first, before <see cref="Server"/> adds the app's own.</summary>
internal sealed record CallsOptions(IReadOnlyList<McpServerTool> Tools)
{
    public bool Findings { get; init; } = true;

    public string? PersonClaim { get; init; }

    /// <summary>Added before Findings, so its filters are outside the counting one.</summary>
    public Action<IMcpServerBuilder>? Before { get; init; }

    public Action<IMcpServerBuilder>? Server { get; init; }

    public Action<WebApplicationBuilder>? Builder { get; init; }

    public Action<WebApplication>? Pipeline { get; init; }
}
