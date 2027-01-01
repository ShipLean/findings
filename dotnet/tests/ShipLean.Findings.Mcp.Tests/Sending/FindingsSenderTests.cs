using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>Every app here sends to a stub: <see cref="SenderApp"/> sets Findings:Collector.</summary>
public class FindingsSenderTests
{
    [Test]
    public async Task Sender_WhenEventsWait_ShouldSendOneBatchTenSecondsAfterTheFirst()
    {
        await using var app = await SenderApp.StartAsync();

        app.Add("first");
        await app.WaitingAsync(TimeSpan.FromSeconds(10));
        app.Time.Advance(TimeSpan.FromSeconds(4));
        app.Add("second");
        app.Time.Advance(TimeSpan.FromMilliseconds(5_999));
        app.Add("third");
        app.Collector.Requests.ShouldBeEmpty();
        app.Time.Advance(TimeSpan.FromMilliseconds(1));

        (await app.NextNamesAsync()).ShouldBe(["first", "second", "third"]);
        await app.Host.StopAsync(app.Patience);
        app.Collector.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenABatchIsSent_ShouldMatchTheContractsSample()
    {
        await using var app = await SenderApp.StartAsync();
        app.Queue.Add(new Finding(
            "create_note",
            3,
            new Dictionary<string, string> { ["template"] = "q3" },
            DateTimeOffset.FromUnixTimeMilliseconds(1798695667000),
            "notes.example.com",
            "5d0c9c1e-6a3b-4c55-8f0e-2b7f7f3f9a21",
            "ok",
            412,
            new FindingAgent(null, null, "claude-code/2.1.0 (cli)"))).ShouldBeTrue();

        await app.GatherAsync();
        var request = await app.Collector.NextAsync(app.Patience);

        var sample = JsonNode.Parse(await File.ReadAllTextAsync(
            Path.Combine(TestContext.CurrentContext.TestDirectory, "contract", "batch-mcp.json"), app.Patience))!;
        // The sample names a released version; this build has its own.
        sample["library"] = FindingsLibrary.NAME;
        JsonNode.DeepEquals(JsonNode.Parse(request.Body), sample).ShouldBeTrue(request.Body);
        request.Method.ShouldBe("POST");
        request.Path.ShouldBe("/v1/findings");
        request.Headers["content-type"].ShouldStartWith("application/json");
        request.Headers["user-agent"].ShouldBe(FindingsLibrary.NAME);
    }

    [Test]
    public async Task Sender_WhenTheQueueIsFull_ShouldDropAndNeverWait()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Hang();
        app.Add("on_its_way");
        await app.GatherAsync();
        await app.Collector.NextAsync(app.Patience);

        // All of this runs while the request is unanswered, without an await: nothing here can wait for the sender.
        var taken = Enumerable.Range(0, 5_000).Count(_ => app.Queue.Add(SenderApp.Finding("more")));

        taken.ShouldBe(1_000);
        app.Queue.Reader.Count.ShouldBe(1_000);

        // No answer within ten seconds is a failure.
        app.Time.Advance(TimeSpan.FromSeconds(10));
        await app.WaitingAsync(TimeSpan.FromMinutes(1));
        app.Time.Advance(TimeSpan.FromMinutes(1));
        (await app.NextNamesAsync()).Count.ShouldBe(100);
    }

    [Test]
    public async Task Sender_WhenABatchWouldPass60000Bytes_ShouldSplitIt()
    {
        await using var app = await SenderApp.StartAsync();
        var tags = Enumerable.Range(0, 10).ToDictionary(index => $"tag{index}", _ => new string('é', 20));
        var names = Enumerable.Range(0, 100).Select(index => $"event{index:000}").ToList();
        app.Add(new string('x', 70_000));
        names.Count(name => app.Queue.Add(SenderApp.Finding(name) with { Tags = tags })).ShouldBe(100);

        await app.GatherAsync();
        var batches = new List<RecordedRequest>();
        while (batches.Sum(batch => SenderApp.Names(batch).Count) < names.Count)
        {
            batches.Add(await app.Collector.NextAsync(app.Patience));
        }

        batches.Count.ShouldBeGreaterThan(1);
        batches.SelectMany(SenderApp.Names).ShouldBe(names);
        batches.Select(batch => Encoding.UTF8.GetByteCount(batch.Body)).ShouldAllBe(bytes => bytes <= 60_000);

        // Full to the limit: the next batch's first event would not have fitted.
        var following = JsonNode.Parse(batches[1].Body)!["events"]![0]!.ToJsonString();
        (Encoding.UTF8.GetByteCount(batches[0].Body) + 1 + Encoding.UTF8.GetByteCount(following)).ShouldBeGreaterThan(60_000);
    }

    [TestCase(double.NaN)]
    [TestCase(double.PositiveInfinity)]
    public async Task Sender_WhenAnEventCannotBeWritten_ShouldDropItAndSendTheNext(double number)
    {
        await using var app = await SenderApp.StartAsync();
        app.Queue.Add(SenderApp.Finding("unwritable") with { Number = number }).ShouldBeTrue();
        app.Add("good");

        // The send's own time limit is the next wait: not a pause.
        await app.GatherAsync();

        (await app.NextNamesAsync()).ShouldBe(["good"]);
        app.Queue.Reader.Count.ShouldBe(0);
    }

    [Test]
    public async Task Sender_WhenMoreThan100Wait_ShouldSend100AtATime()
    {
        await using var app = await SenderApp.StartAsync();
        Enumerable.Range(0, 150).Count(_ => app.Queue.Add(SenderApp.Finding("small"))).ShouldBe(150);

        await app.GatherAsync();

        (await app.NextNamesAsync()).Count.ShouldBe(100);
        (await app.NextNamesAsync()).Count.ShouldBe(50);
    }

    [Test]
    public async Task Sender_WhenTheCollectorRefuses_ShouldDropTheBatchAndPauseUpToAnHour()
    {
        await using var app = await SenderApp.StartAsync();
        await app.Collector.RefuseAsync();
        app.Add("lost");
        await app.GatherAsync();

        int[] minutes = [1, 2, 4, 8, 16, 32, 60];
        foreach (var pause in minutes.Select(count => TimeSpan.FromMinutes(count)))
        {
            await app.WaitingAsync(pause);
            app.Add("lost_too");
            app.Time.Advance(pause);
            await app.WaitingAsync(SenderApp.SEND_TIMEOUT);
        }

        await app.WaitingAsync(TimeSpan.FromMinutes(60));
        await app.Collector.ListenAsync();
        app.Add("kept");
        app.Time.Advance(TimeSpan.FromMinutes(60) - TimeSpan.FromMilliseconds(1));
        app.Collector.Requests.ShouldBeEmpty();
        app.Time.Advance(TimeSpan.FromMilliseconds(1));
        await app.WaitingAsync(SenderApp.SEND_TIMEOUT);
        (await app.NextNamesAsync()).ShouldBe(["kept"]);

        // A 204 ends the pauses: the next failure starts at a minute again. It is made to happen at another address,
        // because the collector may still be answering the request that just arrived.
        await using var failing = await StubCollector.StartAsync();
        failing.Answer(500);
        app.Host.Services.GetRequiredService<IConfiguration>()[FindingsSettings.COLLECTOR_KEY] = failing.Url.ToString();
        app.Add("refused_again");

        // It goes at once when the sender is still on the last send, or else after ten seconds of gathering.
        var next = (await app.Time.NextTimerAsync(app.Patience)).Length;
        while (next == SenderApp.GATHER)
        {
            app.Time.Advance(next);
            next = (await app.Time.NextTimerAsync(app.Patience)).Length;
        }

        next.ShouldBe(TimeSpan.FromMinutes(1));
    }

    [Test]
    public async Task Sender_WhenAnswered200_ShouldTreatItAsAFailure()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Answer(200);
        app.Add("blocked_page");
        await app.GatherAsync();
        (await app.NextNamesAsync()).ShouldBe(["blocked_page"]);

        await app.WaitingAsync(TimeSpan.FromMinutes(1));
        app.Collector.Answer(204);
        app.Add("after");
        app.Time.Advance(TimeSpan.FromMinutes(1));

        (await app.NextNamesAsync()).ShouldBe(["after"]);
    }

    [Test]
    public async Task Sender_WhenRedirected_ShouldNotFollow()
    {
        await using var elsewhere = await StubCollector.StartAsync();
        await using var redirecting = await HeaderCollector.StartAsync(307, "Location", elsewhere.Url.ToString());
        await using var app = await SenderApp.StartAsync(
            builder => builder.Configuration[FindingsSettings.COLLECTOR_KEY] = redirecting.Url.ToString());
        app.Add("stays_here");
        await app.GatherAsync();

        await app.WaitingAsync(TimeSpan.FromMinutes(1));
        elsewhere.Requests.ShouldBeEmpty();

        // A client that follows does reach the second address, so ours would have been seen there.
        using var following = new HttpClient();
        using var answer = await following.PostAsync(redirecting.Url, new StringContent("{}"), app.Patience);
        elsewhere.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenTheCollectorSetsACookie_ShouldNotSendItBack()
    {
        await using var collector = await HeaderCollector.StartAsync(204, "Set-Cookie", "seen=1; Path=/");
        await using var app = await SenderApp.StartAsync(
            builder => builder.Configuration[FindingsSettings.COLLECTOR_KEY] = collector.Url.ToString());

        // Two batches, the second sent after the first was answered.
        Enumerable.Range(0, 101).Count(_ => app.Queue.Add(SenderApp.Finding("event"))).ShouldBe(101);
        await app.GatherAsync();

        (await collector.NextCookieAsync(app.Patience)).ShouldBeEmpty();
        (await collector.NextCookieAsync(app.Patience)).ShouldBeEmpty();

        // A client that keeps cookies does send this one back.
        using var keeping = new HttpClient();
        using var first = await keeping.PostAsync(collector.Url, new StringContent("{}"), app.Patience);
        using var second = await keeping.PostAsync(collector.Url, new StringContent("{}"), app.Patience);
        (await collector.NextCookieAsync(app.Patience)).ShouldBeEmpty();
        (await collector.NextCookieAsync(app.Patience)).ShouldBe("seen=1");
    }

    [Test]
    public async Task Sender_WhenTurnedOffWhileRunning_ShouldSendNothingMore()
    {
        await using var app = await SenderApp.StartAsync();
        var configuration = (IConfigurationRoot)app.Host.Services.GetRequiredService<IConfiguration>();
        app.Add("before");
        await app.WaitingAsync(SenderApp.GATHER);

        configuration[FindingsSettings.ENABLED_KEY] = "false";
        configuration.Reload();
        app.Queue.Reader.Count.ShouldBe(0);
        app.Queue.Add(SenderApp.Finding("while_off")).ShouldBeFalse();

        // On again before the next send: what waited from before still isn't sent.
        configuration[FindingsSettings.ENABLED_KEY] = "true";
        configuration.Reload();
        app.Add("on_again");
        app.Time.Advance(SenderApp.GATHER);
        await app.WaitingAsync(SenderApp.SEND_TIMEOUT);
        (await app.NextNamesAsync()).ShouldBe(["on_again"]);
        app.Collector.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenTurnedOffWithoutNotice_ShouldSeeItBeforeSending()
    {
        await using var app = await SenderApp.StartAsync();
        app.Add("never_sent");
        await app.WaitingAsync(SenderApp.GATHER);

        // Setting a value tells nobody that it changed: only reading it again before the send finds out.
        app.Host.Services.GetRequiredService<IConfiguration>()[FindingsSettings.ENABLED_KEY] = "false";
        app.Time.Advance(SenderApp.GATHER);
        await app.Host.StopAsync(app.Patience);

        app.Collector.Requests.ShouldBeEmpty();
        app.Queue.Reader.Count.ShouldBe(0);
    }

    [TestCase("not an address")]
    [TestCase("ftp://127.0.0.1/v1/findings")]
    public async Task Sender_WhenTheCollectorSettingIsNotAnAddress_ShouldSendNothing(string setting)
    {
        await using var app = await SenderApp.StartAsync();
        var configuration = app.Host.Services.GetRequiredService<IConfiguration>();
        configuration[FindingsSettings.COLLECTOR_KEY] = setting;
        app.Add("nowhere_to_go");
        await app.WaitingAsync(SenderApp.GATHER);
        app.Time.Advance(SenderApp.GATHER);
        await app.Host.StopAsync(app.Patience);

        app.Collector.Requests.ShouldBeEmpty();
        app.Queue.Reader.Count.ShouldBe(0);
        app.Logs.Count(record => record.Level == LogLevel.Information && record.Category == typeof(FindingsSender).FullName)
            .ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenTheAppStops_ShouldSendWhatWaitsWithinTwoSeconds()
    {
        await using var app = await SenderApp.StartAsync();
        Enumerable.Range(0, 150).Count(_ => app.Queue.Add(SenderApp.Finding("waiting"))).ShouldBe(150);
        await app.WaitingAsync(SenderApp.GATHER);

        // The clock doesn't move: nothing here waits for the ten seconds.
        await app.Host.StopAsync(app.Patience);

        app.Collector.Requests.Sum(request => SenderApp.Names(request).Count).ShouldBe(150);
    }

    [Test]
    public async Task Sender_WhenTheAppStopsAndTheCollectorHangs_ShouldGiveUpAfterTwoSeconds()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Hang();
        app.Add("waiting");
        await app.WaitingAsync(SenderApp.GATHER);

        var stopping = app.Host.StopAsync(app.Patience);
        await app.WaitingAsync(TimeSpan.FromSeconds(2));
        await app.Collector.NextAsync(app.Patience);
        app.Time.Advance(TimeSpan.FromMilliseconds(1_999));
        stopping.IsCompleted.ShouldBeFalse();
        app.Time.Advance(TimeSpan.FromMilliseconds(1));

        await stopping;
        app.Collector.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenTheAppStopsWhileASendHangs_ShouldGiveUpAfterTwoSeconds()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Hang();
        app.Add("on_its_way");
        await app.GatherAsync();
        await app.Collector.NextAsync(app.Patience);
        app.Add("waiting");

        var stopping = app.Host.StopAsync(app.Patience);
        await app.WaitingAsync(TimeSpan.FromSeconds(2));
        app.Time.Advance(TimeSpan.FromMilliseconds(1_999));
        stopping.IsCompleted.ShouldBeFalse();
        app.Time.Advance(TimeSpan.FromMilliseconds(1));

        await stopping;
        app.Collector.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenTheAppStopsAfterAFailure_ShouldStopAtOnce()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Answer(500);
        app.Add("refused");
        await app.GatherAsync();
        await app.WaitingAsync(TimeSpan.FromMinutes(1));
        app.Add("waiting");

        await app.Host.StopAsync(app.Patience);

        app.Collector.Requests.Count.ShouldBe(1);
    }

    [Test]
    public async Task Sender_WhenItFails_ShouldLogOneInformationLine()
    {
        await using var app = await SenderApp.StartAsync();
        app.Collector.Answer(503);
        app.Add("first");
        await app.GatherAsync();
        await app.WaitingAsync(TimeSpan.FromMinutes(1));
        app.Add("second");
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await app.WaitingAsync(SenderApp.SEND_TIMEOUT);
        await app.WaitingAsync(TimeSpan.FromMinutes(2));

        var lines = app.Logs.Where(record => record.Category == typeof(FindingsSender).FullName).ToList();

        lines.Select(line => line.Level).ShouldBe([LogLevel.Information, LogLevel.Debug]);
        lines[0].Message.ShouldBe("Findings can't be sent (HTTP 503). They are dropped, and the app isn't affected.");
        lines.ShouldAllBe(line => line.Exception == null);
    }

    [Test]
    public async Task Sender_WhenSending_ShouldLeaveNoTraceInTheAppsLogsSpansOrMetrics()
    {
        var spans = new ConcurrentQueue<string>();
        var measured = new ConcurrentQueue<string>();
        using var activities = new ActivityListener
        {
            ShouldListenTo = source => source.Name == "System.Net.Http",
            Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllDataAndRecorded,
            ActivityStopped = activity => spans.Enqueue(activity.OperationName),
        };
        ActivitySource.AddActivityListener(activities);
        using var meters = new MeterListener
        {
            InstrumentPublished = (instrument, listener) =>
            {
                if (instrument.Meter.Name == "System.Net.Http")
                {
                    listener.EnableMeasurementEvents(instrument);
                }
            },
        };
        meters.SetMeasurementEventCallback<double>((instrument, _, _, _) => measured.Enqueue(instrument.Name));
        meters.SetMeasurementEventCallback<long>((instrument, _, _, _) => measured.Enqueue(instrument.Name));
        meters.Start();

        using var trace = new Activity("whoever starts the host");
        trace.Start();
        await using var app = await SenderApp.StartAsync(builder => builder.Services.AddHttpClient("app"));
        app.Add("quiet");
        var gathering = await app.Time.NextTimerAsync(app.Patience);
        app.Time.Advance(SenderApp.GATHER);
        var request = await app.Collector.NextAsync(app.Patience);
        await app.Host.StopAsync(app.Patience);

        gathering.Trace.ShouldBeNull();
        request.Headers.ContainsKey("traceparent").ShouldBeFalse();
        spans.ShouldBeEmpty();
        measured.ShouldBeEmpty();
        app.Logs.ShouldNotContain(record => OfTheSend(record.Category));

        // The same listeners see the app's own request, so they would have seen ours.
        using var client = app.Host.Services.GetRequiredService<IHttpClientFactory>().CreateClient("app");
        using var answer = await client.PostAsync(app.Collector.Url, new StringContent("{}"), app.Patience);
        (await app.Collector.NextAsync(app.Patience)).Headers.ContainsKey("traceparent").ShouldBeTrue();
        spans.ShouldNotBeEmpty();
        measured.ShouldNotBeEmpty();
        app.Logs.ShouldContain(record => OfTheSend(record.Category));
    }

    [TestCase("Development")]
    [TestCase("Testing")]
    public async Task Sender_WhenNotInProduction_ShouldStillSend(string environment)
    {
        await using var app = await SenderApp.StartAsync(builder => builder.Environment.EnvironmentName = environment);
        app.Add("from_a_test_machine");
        await app.GatherAsync();

        (await app.NextNamesAsync()).ShouldBe(["from_a_test_machine"]);
        app.Host.Services.GetRequiredService<IHostEnvironment>().EnvironmentName.ShouldBe(environment);
    }

    private static bool OfTheSend(string? category) =>
        category is not null
        && (category.StartsWith("System.Net.Http", StringComparison.Ordinal) || category == typeof(FindingsSender).FullName);
}
