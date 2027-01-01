namespace ShipLean.Findings.Mcp;

/// <summary>One tool call, as it waits to be sent. It holds copies only, never a request's own objects.</summary>
internal sealed record Finding(
    string Name,
    double? Number,
    IReadOnlyDictionary<string, string>? Tags,
    DateTimeOffset At,
    string Installation,
    string? Person,
    string Outcome,
    int DurationMs,
    FindingAgent Agent);
