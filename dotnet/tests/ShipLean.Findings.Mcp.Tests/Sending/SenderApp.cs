using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>An app with the package, on a fake clock, sending to a collector on this machine.</summary>
internal sealed class SenderApp : IAsyncDisposable
{
    public static readonly TimeSpan GATHER = TimeSpan.FromSeconds(10);
    public static readonly TimeSpan SEND_TIMEOUT = TimeSpan.FromSeconds(10);
    public static readonly DateTimeOffset START = DateTimeOffset.FromUnixTimeMilliseconds(1798695660100);

    private readonly CancellationTokenSource _patience = new(TimeSpan.FromSeconds(30));

    private SenderApp(IHost host, StubCollector collector, SignallingTimeProvider time)
    {
        Host = host;
        Collector = collector;
        Time = time;
    }

    public IHost Host { get; }

    public StubCollector Collector { get; }

    public SignallingTimeProvider Time { get; }

    public CancellationToken Patience => _patience.Token;

    public FindingsQueue Queue => Host.Services.GetRequiredService<FindingsQueue>();

    public IReadOnlyList<FakeLogRecord> Logs => Host.Services.GetFakeLogCollector().GetSnapshot();

    public static Finding Finding(string name) => new(
        name, null, null, START, "notes.example.com", null, "ok", 1, new FindingAgent(null, null, null));

    public static async Task<SenderApp> StartAsync(Action<HostApplicationBuilder>? arrange = null)
    {
        var collector = await StubCollector.StartAsync();
        var time = new SignallingTimeProvider(START);
        var builder = Microsoft.Extensions.Hosting.Host.CreateApplicationBuilder();
        builder.Configuration[FindingsSettings.COLLECTOR_KEY] = collector.Url.ToString();
        builder.Logging.ClearProviders().SetMinimumLevel(LogLevel.Trace).AddFakeLogging();
        builder.Services.AddMcpServer().WithFindings("ScribeWorks");
        builder.Services.AddSingleton(new FindingsClock(time));
        arrange?.Invoke(builder);
        var app = new SenderApp(builder.Build(), collector, time);
        await app.Host.StartAsync(app.Patience);
        return app;
    }

    public void Add(string name) => Queue.Add(Finding(name)).ShouldBeTrue();

    /// <summary>Waits until the sender starts a wait of this length.</summary>
    public async Task WaitingAsync(TimeSpan length) => (await Time.NextTimerAsync(Patience)).Length.ShouldBe(length);

    /// <summary>Lets the ten seconds pass that the sender gathers events for, up to where its request has a time limit.</summary>
    public async Task GatherAsync()
    {
        await WaitingAsync(GATHER);
        Time.Advance(GATHER);
        await WaitingAsync(SEND_TIMEOUT);
    }

    /// <summary>The events' names in the next request that arrives.</summary>
    public async Task<IReadOnlyList<string>> NextNamesAsync() => Names(await Collector.NextAsync(Patience));

    public static IReadOnlyList<string> Names(RecordedRequest request) =>
        [.. JsonNode.Parse(request.Body)!["events"]!.AsArray().Select(item => item!["name"]!.GetValue<string>())];

    public async ValueTask DisposeAsync()
    {
        // The collector goes first, so that a send still hanging ends and stopping needs no time to pass.
        await Collector.DisposeAsync();
        await Host.StopAsync(Patience);
        Host.Dispose();
        _patience.Dispose();
    }
}
