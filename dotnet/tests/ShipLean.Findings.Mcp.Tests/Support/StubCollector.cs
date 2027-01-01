using System.Collections.Concurrent;
using System.Net;
using System.Threading.Channels;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>A collector on this machine: it records each request, then answers a status or never answers.</summary>
internal sealed class StubCollector : IAsyncDisposable
{
    private readonly ConcurrentQueue<RecordedRequest> _requests = new();
    private readonly Channel<RecordedRequest> _arrivals = Channel.CreateUnbounded<RecordedRequest>();
    private WebApplication? _app;
    private CancellationTokenSource _closing = new();
    private int _port;
    private int? _status = StatusCodes.Status204NoContent;

    private StubCollector()
    {
    }

    public Uri Url => new($"http://127.0.0.1:{_port}/v1/findings");

    public IReadOnlyList<RecordedRequest> Requests => [.. _requests];

    public static async Task<StubCollector> StartAsync()
    {
        var collector = new StubCollector();
        await collector.ListenAsync();
        return collector;
    }

    public void Answer(int status) => _status = status;

    public void Hang() => _status = null;

    /// <summary>The next request that arrived and wasn't taken yet.</summary>
    public async Task<RecordedRequest> NextAsync(CancellationToken cancellationToken) =>
        await _arrivals.Reader.ReadAsync(cancellationToken);

    /// <summary>Listens on a free port, or after <see cref="RefuseAsync"/> on the same port again.</summary>
    public async Task ListenAsync()
    {
        _closing = new CancellationTokenSource();
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(kestrel => kestrel.Listen(IPAddress.Loopback, _port));
        _app = builder.Build();
        _app.Run(context => HandleAsync(context.Request, context.Response, context.Abort));
        await _app.StartAsync(CancellationToken.None);
        _port = new Uri(_app.Urls.First()).Port;
    }

    /// <summary>Closes the port, so that a connection to it is refused. Requests left hanging are cut off.</summary>
    public async Task RefuseAsync()
    {
        if (_app is null)
        {
            return;
        }

        await _closing.CancelAsync();
        await _app.DisposeAsync();
        _closing.Dispose();
        _app = null;
    }

    public async ValueTask DisposeAsync() => await RefuseAsync();

    private async Task HandleAsync(HttpRequest incoming, HttpResponse response, Action abort)
    {
        using var reader = new StreamReader(incoming.Body);
        var request = new RecordedRequest(
            incoming.Method,
            incoming.Path,
            incoming.Headers.ToDictionary(header => header.Key, header => header.Value.ToString(), StringComparer.OrdinalIgnoreCase),
            await reader.ReadToEndAsync(incoming.HttpContext.RequestAborted));
        _requests.Enqueue(request);
        await _arrivals.Writer.WriteAsync(request, incoming.HttpContext.RequestAborted);

        if (_status is { } status)
        {
            response.StatusCode = status;
            return;
        }

        using var cut = CancellationTokenSource.CreateLinkedTokenSource(incoming.HttpContext.RequestAborted, _closing.Token);
        try
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, cut.Token);
        }
        catch (OperationCanceledException)
        {
            abort();
        }
    }
}
