using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Primitives;

namespace ShipLean.Findings.Mcp;

/// <summary>
/// Sends what waits in the queue, in batches, in the background. Nothing may leave <see cref="ExecuteAsync"/>: by
/// default an app stops when a background service throws. A batch that fails is dropped and never sent again.
/// </summary>
internal sealed class FindingsSender : BackgroundService
{
    private const int MAX_EVENTS = 100;
    private const int MAX_BYTES = 60_000;

    private static readonly TimeSpan GATHER = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan SEND_TIMEOUT = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan STOP_TIMEOUT = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan FIRST_PAUSE = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan LONGEST_PAUSE = TimeSpan.FromHours(1);
    private static readonly JsonSerializerOptions JSON = new(JsonSerializerDefaults.Web);

    private readonly FindingsQueue _queue;
    private readonly FindingsSettings _settings;
    private readonly FindingsSetup _setup;
    private readonly IConfiguration _configuration;
    private readonly TimeProvider _time;
    private readonly ILogger<FindingsSender> _logger;
    private readonly OwnMeterFactory _meters = new();
    private readonly HttpClient _http;
    private readonly CancellationTokenSource _giveUp = new();

    // Held while events are taken out of the queue, never while one is added: a tool call doesn't wait for it.
    private readonly Lock _taking = new();

    private IDisposable? _watching;
    private TimeSpan _pause = TimeSpan.Zero;
    private bool _told;

    public FindingsSender(
        FindingsQueue queue,
        FindingsSettings settings,
        FindingsSetup setup,
        IConfiguration configuration,
        FindingsClock clock,
        ILogger<FindingsSender> logger)
    {
        _queue = queue;
        _settings = settings;
        _setup = setup;
        _configuration = configuration;
        _time = clock.Time;
        _logger = logger;

        // A client of our own, so that the app's handlers, logs, traces and metrics never see these requests. The
        // proxy is left alone: the app's is used. The time limit is on each send, by the package's clock.
        _http = new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            AllowAutoRedirect = false,
            UseCookies = false,
            ActivityHeadersPropagator = null,
            MeterFactory = _meters,
        })
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };

        // What is in front of a collector may refuse a request that doesn't say what sent it.
        _http.DefaultRequestHeaders.UserAgent.ParseAdd(FindingsLibrary.NAME);
    }

    public override Task StartAsync(CancellationToken cancellationToken)
    {
        // The loop must not carry the trace or the async-local values of whoever starts the host.
        using var flow = ExecutionContext.SuppressFlow();
        _watching = ChangeToken.OnChange(_configuration.GetReloadToken, DropWhenTurnedOff);
        return base.StartAsync(cancellationToken);
    }

    /// <summary>Takes at most two seconds: the send under way and what still waits share them.</summary>
    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        using var deadline = new CancellationTokenSource(STOP_TIMEOUT, _time);
        using var cap = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, deadline.Token);
        await using var onCap = cap.Token.Register(_giveUp.Cancel);

        await base.StopAsync(cap.Token);

        // After a failure there is nothing to try: an app with no way out stops at once.
        if (_pause == TimeSpan.Zero && !cap.IsCancellationRequested)
        {
            await SendWaitingAsync();
        }
    }

    public override void Dispose()
    {
        _watching?.Dispose();
        _http.Dispose();
        _meters.Dispose();
        _giveUp.Dispose();
        base.Dispose();
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (await _queue.Reader.WaitToReadAsync(stoppingToken))
            {
                await Task.Delay(GATHER, _time, stoppingToken);
                while (!await SendWaitingAsync())
                {
                    await Task.Delay(_pause, _time, stoppingToken);
                }
            }
        }
        catch (Exception caught)
        {
            // The app is stopping, or something nobody foresaw: either way the app carries on.
            if (!stoppingToken.IsCancellationRequested)
            {
                Tell(caught.GetType().Name);
            }
        }
    }

    /// <summary>Sends batches until nothing waits. False after a failure, with the pause to take already set.</summary>
    private async Task<bool> SendWaitingAsync()
    {
        try
        {
            while (true)
            {
                var collector = _settings.Collector;
                if (!_settings.Enabled || collector is null)
                {
                    if (collector is null)
                    {
                        Tell("Findings:Collector isn't an http or https address");
                    }

                    Drop();
                    return true;
                }

                var body = TakeBatch();
                if (body.Length == 0)
                {
                    return true;
                }

                var status = await PostAsync(collector, body);
                if (status != HttpStatusCode.NoContent)
                {
                    return Failed($"HTTP {(int)status}");
                }

                _pause = TimeSpan.Zero;
            }
        }
        catch (Exception caught)
        {
            // Only the type: a message can hold the address of the app's proxy.
            return Failed(caught.GetType().Name);
        }
    }

    private async Task<HttpStatusCode> PostAsync(Uri collector, byte[] body)
    {
        using var timeout = new CancellationTokenSource(SEND_TIMEOUT, _time);
        using var either = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, _giveUp.Token);
        using var content = new ByteArrayContent(body);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        using var request = new HttpRequestMessage(HttpMethod.Post, collector) { Content = content };
        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, either.Token);
        return response.StatusCode;
    }

    /// <summary>The next batch's body: at most 100 events and 60,000 bytes. Empty when nothing waits.</summary>
    private byte[] TakeBatch()
    {
        var empty = new FindingsBatch(_setup.App, FindingsLibrary.NAME, null, _time.GetUtcNow().ToUnixTimeMilliseconds(), []);
        var size = JsonSerializer.SerializeToUtf8Bytes(empty, JSON).Length;
        var events = new List<FindingsBatchEvent>();

        lock (_taking)
        {
            while (events.Count < MAX_EVENTS && _queue.Reader.TryPeek(out var finding))
            {
                // One that can't be written, such as a number that isn't finite, is taken out and left behind: kept, it
                // would fail every later send too.
                if (!TryWrite(finding, out var next, out var length))
                {
                    _queue.Reader.TryRead(out _);
                    continue;
                }

                var added = length + (events.Count == 0 ? 0 : 1);
                if (size + added > MAX_BYTES && events.Count > 0)
                {
                    break;
                }

                _queue.Reader.TryRead(out _);

                // One too big to be sent even alone is left out.
                if (size + added <= MAX_BYTES)
                {
                    events.Add(next);
                    size += added;
                }
            }
        }

        return events.Count == 0 ? [] : JsonSerializer.SerializeToUtf8Bytes(empty with { Events = events }, JSON);
    }

    /// <summary>The finding as the batch holds it, and its length there. False when it can't be written as JSON.</summary>
    private static bool TryWrite(Finding finding, out FindingsBatchEvent written, out int length)
    {
        written = new FindingsBatchEvent(
            finding.Name,
            finding.Number,
            finding.Tags,
            finding.At.ToUnixTimeMilliseconds(),
            finding.Installation,
            finding.Person,
            finding.Outcome,
            finding.DurationMs,
            finding.Agent);
        try
        {
            length = JsonSerializer.SerializeToUtf8Bytes(written, JSON).Length;
            return true;
        }
        catch (Exception)
        {
            length = 0;
            return false;
        }
    }

    private void Drop()
    {
        lock (_taking)
        {
            while (_queue.Reader.TryRead(out _))
            {
                // Taken out and forgotten.
            }
        }
    }

    // Runs on whichever thread reloads the app's configuration, so nothing may leave it. It empties the queue at
    // once: turned on again before the next send, what waited from before still isn't sent.
    private void DropWhenTurnedOff()
    {
        try
        {
            if (!_settings.Enabled)
            {
                Drop();
            }
        }
        catch (Exception caught)
        {
            Tell(caught.GetType().Name);
        }
    }

    private bool Failed(string problem)
    {
        _pause = _pause == TimeSpan.Zero ? FIRST_PAUSE : TimeSpan.FromTicks(Math.Min(_pause.Ticks * 2, LONGEST_PAUSE.Ticks));
        Tell(problem);
        return false;
    }

    /// <summary>One Information line for the life of the app, then Debug: an app that is cut off doesn't fill its log.</summary>
    private void Tell(string problem)
    {
        var level = _told ? LogLevel.Debug : LogLevel.Information;
        _told = true;
        try
        {
            _logger.Log(level, "Findings can't be sent ({Problem}). They are dropped, and the app isn't affected.", problem);
        }
        catch (Exception)
        {
            // The app's own logging failed. The sender carries on without it.
        }
    }
}
