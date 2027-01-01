using Microsoft.Extensions.DependencyInjection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsSendingRegistration
{
    public static IMcpServerBuilder AddFindingsSending(this IMcpServerBuilder builder)
    {
        builder.Services.AddHostedService<FindingsSender>();
        return builder;
    }
}
