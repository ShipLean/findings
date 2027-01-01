using System.Diagnostics.Metrics;

namespace ShipLean.Findings.Mcp;

/// <summary>Keeps the sender's own requests out of the app's <c>System.Net.Http</c> metrics.</summary>
internal sealed class OwnMeterFactory : IMeterFactory
{
    private readonly Meter _meter = new("ShipLean.Findings.Http");

    public Meter Create(MeterOptions options) => _meter;

    public void Dispose() => _meter.Dispose();
}
