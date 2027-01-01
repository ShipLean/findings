using Microsoft.Extensions.DependencyInjection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsCallsRegistration
{
    public static IMcpServerBuilder AddFindingsCalls(this IMcpServerBuilder builder)
    {
        // TODO: registers nothing yet, so no call is counted. The call-tool filter replaces this.
        return builder;
    }
}
