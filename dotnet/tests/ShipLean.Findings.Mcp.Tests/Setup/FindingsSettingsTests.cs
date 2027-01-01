using Microsoft.Extensions.Configuration;

namespace ShipLean.Findings.Mcp.Tests;

public class FindingsSettingsTests
{
    [TestCase(null, true)]
    [TestCase("", true)]
    [TestCase("True", true)]
    [TestCase("false", false)]
    [TestCase("no", false)]
    public void Enabled_WhenRead_ShouldBeOnUnlessTheSettingSaysOtherwise(string? value, bool expected)
    {
        var settings = Settings(FindingsSettings.ENABLED_KEY, value);

        settings.Enabled.ShouldBe(expected);
    }

    [TestCase(null, "https://shiplean.app/v1/findings")]
    [TestCase("http://127.0.0.1:9/v1/findings", "http://127.0.0.1:9/v1/findings")]
    [TestCase("not an address", null)]
    [TestCase("file:///tmp/findings", null)]
    public void Collector_WhenRead_ShouldBeAWebAddressOrNothing(string? value, string? expected)
    {
        var settings = Settings(FindingsSettings.COLLECTOR_KEY, value);

        settings.Collector?.ToString().ShouldBe(expected);
        (settings.Collector is null).ShouldBe(expected is null);
    }

    private static FindingsSettings Settings(string key, string? value) =>
        new(new ConfigurationBuilder().AddInMemoryCollection([new KeyValuePair<string, string?>(key, value)]).Build());
}
