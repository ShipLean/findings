using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ModelContextProtocol.Client;
using ModelContextProtocol.Server;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>
/// A small stateless MCP server with the package, on this machine. Its clock is a fake one, so what the calls queue
/// stays in the queue until a test moves the time. Its collector is a stub.
/// </summary>
internal sealed class CallsApp : IAsyncDisposable
{
    public static readonly DateTimeOffset START = DateTimeOffset.FromUnixTimeMilliseconds(1798695660100);

    private readonly CancellationTokenSource _patience = new(TimeSpan.FromSeconds(30));
    private readonly List<McpClient> _clients = [];
    private readonly WebApplication _app;

    private CallsApp(WebApplication app, StubCollector collector, SignallingTimeProvider time)
    {
        _app = app;
        Collector = collector;
        Time = time;
    }

    public StubCollector Collector { get; }

    public SignallingTimeProvider Time { get; }

    public CancellationToken Patience => _patience.Token;

    public static McpServerTool Tool(string name, Delegate run) =>
        McpServerTool.Create(run, new McpServerToolCreateOptions { Name = name });

    public static async Task<CallsApp> StartAsync(CallsOptions options)
    {
        var collector = await StubCollector.StartAsync();
        var time = new SignallingTimeProvider(START);
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration[FindingsSettings.COLLECTOR_KEY] = collector.Url.ToString();
        var server = builder.Services.AddMcpServer();
        options.Before?.Invoke(server);
        if (options.Findings)
        {
            server.WithFindings("ExampleApp", options.PersonClaim);
            builder.Services.AddSingleton(new FindingsClock(time));
        }

        server.WithHttpTransport(transport => transport.Stateless = true).WithTools(options.Tools);
        options.Server?.Invoke(server);
        options.Builder?.Invoke(builder);
        var app = builder.Build();
        options.Pipeline?.Invoke(app);
        app.MapMcp();
        var calls = new CallsApp(app, collector, time);
        await app.StartAsync(calls.Patience);
        return calls;
    }

    public async Task<McpClient> ConnectAsync(IDictionary<string, string>? headers = null, string? protocolVersion = null, string clientName = "example-agent")
    {
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new Uri(_app.Urls.First()),
            TransportMode = HttpTransportMode.StreamableHttp,
            AdditionalHeaders = headers,
        });
        var client = await McpClient.CreateAsync(
            transport,
            new McpClientOptions
            {
                ClientInfo = new() { Name = clientName, Version = "2.1.0" },
                ProtocolVersion = protocolVersion,
            },
            cancellationToken: Patience);
        _clients.Add(client);
        return client;
    }

    /// <summary>What the calls queued so far, taken out of the queue. A call queues before it is answered.</summary>
    public IReadOnlyList<Finding> Taken()
    {
        var queue = _app.Services.GetRequiredService<FindingsQueue>();
        var taken = new List<Finding>();
        while (queue.Reader.TryRead(out var finding))
        {
            taken.Add(finding);
        }

        return taken;
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var client in _clients)
        {
            await client.DisposeAsync();
        }

        // The collector goes first, so that stopping needs no time to pass.
        await Collector.DisposeAsync();
        await _app.StopAsync(Patience);
        await _app.DisposeAsync();
        _patience.Dispose();
    }
}
