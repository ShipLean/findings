namespace ShipLean.Findings.Mcp;

/// <summary>
/// What is known of a call before it runs, as plain values and the package's own singletons. A call can end after its
/// HTTP request has, so nothing here belongs to the request.
/// </summary>
internal sealed record FindingsCall(
    FindingsQueue Queue,
    TimeProvider Time,
    long Started,
    string Installation,
    string? Person,
    FindingAgent Agent);
