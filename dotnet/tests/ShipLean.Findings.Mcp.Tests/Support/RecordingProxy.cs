using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>Where a request that would leave the machine ends: it records the request line and answers 502.</summary>
internal sealed class RecordingProxy : IWebProxy
{
    private readonly ConcurrentQueue<string> _stopped = new();
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);

    public RecordingProxy()
    {
        _listener.Start();
        _ = AcceptAsync();
    }

    public ICredentials? Credentials { get; set; }

    public Uri GetProxy(Uri destination) => new($"http://{_listener.LocalEndpoint}");

    /// <summary>Only this machine's own addresses go straight there: not a short name, nor its address on a network.</summary>
    public bool IsBypassed(Uri host) => host.IsLoopback;

    /// <summary>What was stopped so far, which the running test then no longer fails for.</summary>
    public IReadOnlyList<string> Take()
    {
        var taken = new List<string>();
        while (_stopped.TryDequeue(out var line))
        {
            taken.Add(line);
        }

        return taken;
    }

    private async Task AcceptAsync()
    {
        while (_listener.Server.IsBound)
        {
            _ = RefuseAsync(await _listener.AcceptTcpClientAsync());
        }
    }

    private async Task RefuseAsync(TcpClient client)
    {
        using var connection = client;
        var stream = connection.GetStream();
        using var reader = new StreamReader(stream);
        var line = await reader.ReadLineAsync();
        if (line is null)
        {
            return;
        }

        _stopped.Enqueue(line);
        while (!string.IsNullOrEmpty(await reader.ReadLineAsync()))
        {
            // The headers are read, so that closing doesn't reset the connection before the answer arrives.
        }

        await stream.WriteAsync("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"u8.ToArray());
    }
}
