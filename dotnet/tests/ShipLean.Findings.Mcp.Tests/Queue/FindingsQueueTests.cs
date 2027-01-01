using Microsoft.Extensions.Configuration;

namespace ShipLean.Findings.Mcp.Tests;

public class FindingsQueueTests
{
    private static readonly Finding FINDING = new(
        "create_note", null, null, DateTimeOffset.UnixEpoch, "notes.example.com", null, "ok", 1, new FindingAgent(null, null, null));

    [Test]
    public void Queue_WhenFull_ShouldRefuseTheNewFinding()
    {
        var queue = new FindingsQueue(new FindingsSettings(new ConfigurationBuilder().Build()));

        var taken = Enumerable.Range(0, 1_000).Count(_ => queue.Add(FINDING));

        taken.ShouldBe(1_000);
        queue.Add(FINDING with { Name = "one_too_many" }).ShouldBeFalse();
        queue.Reader.Count.ShouldBe(1_000);
        queue.Reader.TryRead(out var first).ShouldBeTrue();
        first.ShouldBe(FINDING);
    }

    [Test]
    public void Queue_WhenTurnedOffAndOnAgain_ShouldTakeNothingWhileOff()
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection().Build();
        var queue = new FindingsQueue(new FindingsSettings(configuration));

        configuration[FindingsSettings.ENABLED_KEY] = "false";
        queue.Add(FINDING).ShouldBeFalse();
        queue.Reader.Count.ShouldBe(0);

        configuration[FindingsSettings.ENABLED_KEY] = "true";
        queue.Add(FINDING).ShouldBeTrue();
        queue.Reader.Count.ShouldBe(1);
    }
}
