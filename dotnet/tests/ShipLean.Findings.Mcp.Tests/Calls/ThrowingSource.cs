using Microsoft.Extensions.Configuration;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>A configuration provider that throws when Findings:Enabled is read, while it is told to.</summary>
internal sealed class ThrowingSource : ConfigurationProvider, IConfigurationSource
{
    public bool Throws { get; set; }

    public int Thrown { get; private set; }

    public IConfigurationProvider Build(IConfigurationBuilder builder) => this;

    public override bool TryGet(string key, out string? value)
    {
        if (Throws && key == FindingsSettings.ENABLED_KEY)
        {
            Thrown++;
            throw new InvalidOperationException("the provider failed");
        }

        return base.TryGet(key, out value);
    }
}
