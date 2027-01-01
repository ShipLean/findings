using System.Net;
using System.Threading.Channels;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>
/// A collector on this machine that answers with a header of the test's choosing, and records the cookies each request
/// brought.
/// </summary>
internal sealed class HeaderCollector : IAsyncDisposable
{
    private readonly Channel<string> _cookies = Channel.CreateUnbounded<string>();
    private readonly WebApplication _app;

    private HeaderCollector(int status, string header, string value)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(kestrel => kestrel.Listen(IPAddress.Loopback, 0));
        _app = builder.Build();
        _app.Run(async context =>
        {
            await _cookies.Writer.WriteAsync(context.Request.Headers.Cookie.ToString(), context.RequestAborted);
            context.Response.StatusCode = status;
            context.Response.Headers[header] = value;
        });
    }

    public Uri Url => new(new Uri(_app.Urls.First()), "/v1/findings");

    public static async Task<HeaderCollector> StartAsync(int status, string header, string value)
    {
        var collector = new HeaderCollector(status, header, value);
        await collector._app.StartAsync(CancellationToken.None);
        return collector;
    }

    /// <summary>The Cookie header of the next request that wasn't taken yet; empty when it had none.</summary>
    public async Task<string> NextCookieAsync(CancellationToken cancellationToken) =>
        await _cookies.Reader.ReadAsync(cancellationToken);

    public async ValueTask DisposeAsync() => await _app.DisposeAsync();
}
