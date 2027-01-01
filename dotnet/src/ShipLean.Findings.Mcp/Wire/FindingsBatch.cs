using System.Text.Json.Serialization;

namespace ShipLean.Findings.Mcp;

/// <summary>The body of <c>POST /v1/findings</c>. Write it with <c>JsonSerializerDefaults.Web</c>.</summary>
internal sealed record FindingsBatch(
    string App,
    string Library,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Person,
    long Sent,
    IReadOnlyList<FindingsBatchEvent> Events);
