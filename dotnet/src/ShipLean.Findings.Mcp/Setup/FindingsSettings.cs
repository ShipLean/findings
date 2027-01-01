using Microsoft.Extensions.Configuration;

namespace ShipLean.Findings.Mcp;

/// <summary>The app's two settings, read again at each use, so a change applies without a restart.</summary>
internal sealed class FindingsSettings(IConfiguration configuration)
{
    public const string ENABLED_KEY = "Findings:Enabled";
    public const string COLLECTOR_KEY = "Findings:Collector";
    public const string DEFAULT_COLLECTOR = "https://shiplean.app/v1/findings";

    /// <summary>True unless the setting says otherwise. A value that isn't true or false counts as off.</summary>
    public bool Enabled
    {
        get
        {
            var value = configuration[ENABLED_KEY];
            return string.IsNullOrWhiteSpace(value) || (bool.TryParse(value, out var enabled) && enabled);
        }
    }

    /// <summary>Where batches go. Null when the setting isn't an http or https address: then there is nowhere to send.</summary>
    public Uri? Collector
    {
        get
        {
            var value = configuration[COLLECTOR_KEY];
            var address = string.IsNullOrWhiteSpace(value) ? DEFAULT_COLLECTOR : value;
            return Uri.TryCreate(address, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
                ? uri
                : null;
        }
    }
}
