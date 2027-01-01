using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace ShipLean.Findings.Mcp;

public static class FindingsServerBuilderExtensions
{
    /// <summary>Counts the tool calls of this MCP server for <paramref name="app"/>.</summary>
    /// <param name="builder">The app's MCP server.</param>
    /// <param name="app">The app's name, at most 60 characters: the same in every installation.</param>
    /// <param name="personClaim">
    /// The claim that holds the signed-in person's id, and the only one used: a user without it is counted without a person.
    /// Left out: <c>sub</c>, then the name identifier.
    /// </param>
    public static IMcpServerBuilder WithFindings(this IMcpServerBuilder builder, string app, string? personClaim = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrWhiteSpace(app);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(app.Length, 60);

        builder.Services.AddSingleton(new FindingsSetup(app, personClaim));
        builder.Services.TryAddSingleton(new FindingsClock(TimeProvider.System));
        builder.Services.TryAddSingleton<FindingsSettings>();
        builder.Services.TryAddSingleton<FindingsQueue>();
        return builder.AddFindingsCalls().AddFindingsSending();
    }
}
