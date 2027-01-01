using System.Threading.Channels;

namespace ShipLean.Findings.Mcp;

/// <summary>What waits to be sent. A tool call adds to it and carries on; one sender reads it.</summary>
internal sealed class FindingsQueue(FindingsSettings settings)
{
    public const int CAPACITY = 1_000;

    // Wait, not one of the Drop modes: with those, TryWrite answers true for an event it threw away.
    private readonly Channel<Finding> _channel = Channel.CreateBounded<Finding>(
        new BoundedChannelOptions(CAPACITY) { FullMode = BoundedChannelFullMode.Wait, SingleReader = true });

    public ChannelReader<Finding> Reader => _channel.Reader;

    /// <summary>False when the finding wasn't taken: the queue is full, or Findings is turned off.</summary>
    public bool Add(Finding finding) => settings.Enabled && _channel.Writer.TryWrite(finding);
}
