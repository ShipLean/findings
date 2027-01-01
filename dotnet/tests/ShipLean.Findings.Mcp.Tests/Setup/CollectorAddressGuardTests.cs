using System.Reflection;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>
/// Without Findings:Collector the package sends to the public collector, and no test may. So every test file that adds
/// the package also sets the address: it names the setting, as <c>COLLECTOR_KEY</c> or as its text.
/// </summary>
public class CollectorAddressGuardTests
{
    [Test]
    public void TestSources_WhenTheyCallWithFindings_ShouldSetTheCollector()
    {
        var root = typeof(CollectorAddressGuardTests).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
            .Single(attribute => attribute.Key == "ProjectDirectory").Value!;
        var sources = Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
            .Where(path => !Path.GetRelativePath(root, path).StartsWith("obj", StringComparison.Ordinal))
            .Select(path => (Name: Path.GetRelativePath(root, path), Text: File.ReadAllText(path)))
            .ToList();

        sources.Where(source => AddsFindings(source.Text)).Select(source => source.Name)
            .ShouldContain(Path.Combine("Setup", "WithFindingsTests.cs"));
        sources.Where(source => SendsToThePublicCollector(source.Text)).Select(source => source.Name).ShouldBeEmpty();
    }

    [Test]
    public void Guard_WhenASourceLeavesTheAddressOut_ShouldSaySo()
    {
        // Written in two parts, so that this file doesn't count as one that adds the package.
        var call = "builder." + "WithFindings(\"ExampleApp\");";

        SendsToThePublicCollector(call).ShouldBeTrue();
        SendsToThePublicCollector(call + " // Findings:Collector").ShouldBeFalse();
    }

    private static bool AddsFindings(string source) => source.Contains(".WithFindings" + "(", StringComparison.Ordinal);

    private static bool SendsToThePublicCollector(string source) =>
        AddsFindings(source)
        && !source.Contains("COLLECTOR_KEY", StringComparison.Ordinal)
        && !source.Contains("Findings:Collector", StringComparison.Ordinal);
}
