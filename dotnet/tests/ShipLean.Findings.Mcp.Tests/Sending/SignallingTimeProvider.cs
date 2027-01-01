using System.Diagnostics;
using System.Threading.Channels;
using Microsoft.Extensions.Time.Testing;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>
/// A fake clock that says when a wait begins on it, so that a test moves the time only once the sender is waiting.
/// </summary>
internal sealed class SignallingTimeProvider(DateTimeOffset start) : FakeTimeProvider(start)
{
    private readonly Channel<(TimeSpan Length, Activity? Trace)> _timers = Channel.CreateUnbounded<(TimeSpan, Activity?)>();

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        var timer = base.CreateTimer(callback, state, dueTime, period);
        _timers.Writer.TryWrite((dueTime, Activity.Current));
        return timer;
    }

    /// <summary>The next wait that began and wasn't taken yet: how long it is, and the trace it began under.</summary>
    public async Task<(TimeSpan Length, Activity? Trace)> NextTimerAsync(CancellationToken cancellationToken) =>
        await _timers.Reader.ReadAsync(cancellationToken);
}
