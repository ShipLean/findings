using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace ShipLean.Findings.Mcp.Tests;

public class ContractSampleTests
{
    private static readonly JsonSerializerOptions STRICT = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };

    [Test(Description = "contract: this package's sample parses into its own types. A page's sample is the npm package's.")]
    public async Task Sample_WhenReadAndWrittenAgain_ShouldBeUnchanged()
    {
        var fromMcp = await SampleAsync("batch-mcp.json");

        JsonNode.DeepEquals(Rewritten(fromMcp), JsonNode.Parse(fromMcp)).ShouldBeTrue("batch-mcp.json");
    }

    private static Task<string> SampleAsync(string name) =>
        File.ReadAllTextAsync(Path.Combine(TestContext.CurrentContext.TestDirectory, "contract", name));

    /// <summary>The sample read into the library's type, which refuses a field it doesn't have, and written out again.</summary>
    private static JsonNode? Rewritten(string sample) =>
        JsonSerializer.SerializeToNode(JsonSerializer.Deserialize<FindingsBatch>(sample, STRICT), STRICT);
}
