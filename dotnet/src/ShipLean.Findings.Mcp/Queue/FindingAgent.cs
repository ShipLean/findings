namespace ShipLean.Findings.Mcp;

/// <summary>What the client said about itself, as it came. The collector names the agent.</summary>
internal sealed record FindingAgent(string? ClientInfo, string? Originator, string? UserAgent);
