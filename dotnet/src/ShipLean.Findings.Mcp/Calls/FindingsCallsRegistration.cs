using Microsoft.Extensions.DependencyInjection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsCallsRegistration
{
    public static IMcpServerBuilder AddFindingsCalls(this IMcpServerBuilder builder)
    {
        // The host and the headers of a call are read from its HTTP request.
        builder.Services.AddHttpContextAccessor();
        return builder.WithRequestFilters(filters => filters.AddCallToolFilter(FindingsCallFilter.Count));
    }
}
