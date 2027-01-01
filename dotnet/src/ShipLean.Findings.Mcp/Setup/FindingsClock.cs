namespace ShipLean.Findings.Mcp;

/// <summary>
/// The package's one clock: the filter and the sender both read it, so that <c>at</c> and <c>sent</c> agree. Never the
/// app's <see cref="TimeProvider"/>, which may be a fake one. A test registers another after <c>WithFindings</c>.
/// </summary>
internal sealed record FindingsClock(TimeProvider Time);
