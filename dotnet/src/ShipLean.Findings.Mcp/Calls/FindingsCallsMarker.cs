namespace ShipLean.Findings.Mcp;

/// <summary>Registered with the filter, so that a second <c>WithFindings</c> doesn't add another.</summary>
internal sealed record FindingsCallsMarker(string Filter);
