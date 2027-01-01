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

    [Test(Description = "contract: both samples parse into the library's own types")]
    public async Task Samples_WhenReadAndWrittenAgain_ShouldBeUnchanged()
    {
        var fromWeb = await SampleAsync("batch-js.json");
        var fromMcp = await SampleAsync("batch-mcp.json");

        JsonNode.DeepEquals(Rewritten(fromWeb), JsonNode.Parse(fromWeb)).ShouldBeTrue("batch-js.json");
        JsonNode.DeepEquals(Rewritten(fromMcp), JsonNode.Parse(fromMcp)).ShouldBeTrue("batch-mcp.json");
    }

    private static Task<string> SampleAsync(string name) =>
        File.ReadAllTextAsync(Path.Combine(TestContext.CurrentContext.TestDirectory, "contract", name));

    /// <summary>The sample read into the library's type, which refuses a field it doesn't have, and written out again.</summary>
    private static JsonNode? Rewritten(string sample) =>
        JsonSerializer.SerializeToNode(JsonSerializer.Deserialize<FindingsBatch>(sample, STRICT), STRICT);
}
