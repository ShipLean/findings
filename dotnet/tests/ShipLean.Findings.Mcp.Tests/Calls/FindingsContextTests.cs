using System.Globalization;
using ModelContextProtocol.Protocol;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>Every app here sends to a stub: <see cref="CallsApp"/> sets Findings:Collector.</summary>
public class FindingsContextTests
{
    [Test]
    public async Task Context_WhenTaggedDeepInsideACall_ShouldReachThatCallOnly()
    {
        var running = 0;
        var both = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task TagDeepAsync(int number)
        {
            // Neither call tags before both are running.
            if (Interlocked.Increment(ref running) == 2)
            {
                both.SetResult();
            }

            await both.Task;
            await Task.Yield();
            FindingsContext.Tag("call", number);
            FindingsContext.Tag($"only-{number}", true);
            FindingsContext.Number(number);
        }

        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", async (int number) =>
            {
                await TagDeepAsync(number);
                return "made";
            })]));
        var client = await app.ConnectAsync();

        async Task CallAsync(int number) =>
            await client.CallToolAsync("create_note", Arguments(number), cancellationToken: app.Patience);
        await Task.WhenAll(CallAsync(1), CallAsync(2));

        var queued = app.Taken().OrderBy(finding => finding.Number).ToList();
        queued.Select(finding => finding.Number).ShouldBe([1, 2]);
        queued[0].Tags.ShouldBe(new Dictionary<string, string> { ["call"] = "1", ["only-1"] = "true" }, ignoreOrder: true);
        queued[1].Tags.ShouldBe(new Dictionary<string, string> { ["call"] = "2", ["only-2"] = "true" }, ignoreOrder: true);
    }

    [Test]
    public async Task Context_WhenALeftoverTaskStillTags_ShouldNotBreakTheCall()
    {
        var ended = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task? leftover = null;
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", () =>
            {
                FindingsContext.Tag("template", "q3");
                leftover = Task.Run(async () =>
                {
                    await ended.Task;
                    FindingsContext.Tag("template", "too late");
                    FindingsContext.Tag("more", "too late");
                    FindingsContext.Number(1);
                });
                return "made";
            })]));
        var client = await app.ConnectAsync();

        var result = await client.CallToolAsync("create_note", cancellationToken: app.Patience);
        ended.SetResult();
        await leftover!;

        result.IsError.ShouldNotBe(true);
        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Tags.ShouldBe(new Dictionary<string, string> { ["template"] = "q3" });
        finding.Number.ShouldBeNull();
    }

    [Test]
    public async Task Context_WhenValuesDoNotFit_ShouldCutOrLeaveThemOut()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", () =>
            {
                FindingsContext.Number(7);
                FindingsContext.Number(double.NaN);
                FindingsContext.Number(double.PositiveInfinity);
                FindingsContext.Number(double.NegativeInfinity);
                FindingsContext.Tag("nan", double.NaN);
                FindingsContext.Tag("endless", double.PositiveInfinity);
                FindingsContext.Tag("infinite", float.PositiveInfinity);
                FindingsContext.Tag("half", Half.NegativeInfinity);
                FindingsContext.Tag("nothing", null!);
                FindingsContext.Tag(null!, "no name");
                FindingsContext.Tag(string.Empty, "no name");
                FindingsContext.Tag("throws", new Unprintable());
                FindingsContext.Tag(new string('k', 41), new string('v', 101));
                FindingsContext.Tag("pair", new string('v', 99) + "\U0001F600");
                FindingsContext.Tag("decimal", 1.5);
                for (var index = 0; index < 20; index++)
                {
                    FindingsContext.Tag(index.ToString(CultureInfo.InvariantCulture), index);
                }

                FindingsContext.Tag("decimal", 2.5);
                return "made";
            })]));
        var client = await app.ConnectAsync();

        var result = await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        result.Content.OfType<TextContentBlock>().ShouldHaveSingleItem().Text.ShouldBe("made");
        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Number.ShouldBe(7);
        var tags = finding.Tags.ShouldNotBeNull();
        tags.Count.ShouldBe(10);
        tags[new string('k', 40)].ShouldBe(new string('v', 100));
        tags["pair"].ShouldBe(new string('v', 99));
        tags["decimal"].ShouldBe("2.5");
        tags.Keys.ShouldBe([new string('k', 40), "pair", "decimal", "0", "1", "2", "3", "4", "5", "6"], ignoreOrder: true);
    }

    [Test]
    public async Task Context_WhenATagHoldsANul_ShouldTakeItOut()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", () =>
            {
                FindingsContext.Tag("tem\0plate", "q\03");
                FindingsContext.Tag("\0", "no name");
                return "made";
            })]));
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Tags.ShouldBe(new Dictionary<string, string> { ["template"] = "q3" });
    }

    [Test]
    public void Bag_WhenTwoThreadsTagAtOnce_ShouldKeepEveryTag()
    {
        const int rounds = 20_000;
        var bag = new FindingsBag();
        var wrong = 0;
        var started = 0;
        using var together = new Barrier(2, _ =>
        {
            // Both are waiting here: ten tags were added to the bag, and the next round gets an empty one.
            try
            {
                if (bag.Copy().Tags is { Count: not 10 })
                {
                    Interlocked.Increment(ref wrong);
                }
            }
            catch (Exception)
            {
                // A dictionary that two threads wrote at once may not copy.
                Interlocked.Increment(ref wrong);
            }

            bag = new FindingsBag();
        });
        void Add(string[] names)
        {
            for (var round = 0; round < rounds; round++)
            {
                together.SignalAndWait();

                // One of the two wakes from the barrier later than the other, so they meet once more without sleeping.
                Interlocked.Increment(ref started);
                var spin = default(SpinWait);
                while (Volatile.Read(ref started) < 2 * (round + 1))
                {
                    spin.SpinOnce(sleep1Threshold: -1);
                }

                try
                {
                    foreach (var name in names)
                    {
                        bag.Tag(name, name);
                    }
                }
                catch (Exception)
                {
                    // A dictionary that two threads write at once can throw.
                    Interlocked.Increment(ref wrong);
                }
            }
        }

        var other = new Thread(() => Add(["f", "g", "h", "i", "j"]));
        other.Start();
        Add(["a", "b", "c", "d", "e"]);
        other.Join();

        wrong.ShouldBe(0);
    }

    [Test]
    public void Context_WhenUsedOutsideACall_ShouldDoNothing()
    {
        Should.NotThrow(() =>
        {
            FindingsContext.Tag("template", "q3");
            FindingsContext.Number(1);
        });
        FindingsBag.Current.ShouldBeNull();
    }

    private static Dictionary<string, object?> Arguments(int number) => new() { ["number"] = number };

    private sealed class Unprintable : IFormattable
    {
        public string ToString(string? format, IFormatProvider? formatProvider) => throw new InvalidOperationException("no text");
    }
}
