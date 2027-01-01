using Microsoft.Extensions.DependencyInjection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsSendingRegistration
{
    public static IMcpServerBuilder AddFindingsSending(this IMcpServerBuilder builder)
    {
        // TODO: registers nothing yet, so what is queued stays there. The background sender replaces this.
        return builder;
    }
}
