using Microsoft.Extensions.DependencyInjection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsCallsRegistration
{
    public static IMcpServerBuilder AddFindingsCalls(this IMcpServerBuilder builder)
    {
        if (builder.Services.Any(service => service.ServiceType == typeof(FindingsCallsMarker)))
        {
            return builder;
        }

        builder.Services.AddSingleton(new FindingsCallsMarker(nameof(FindingsCallFilter)));

        // The host and the headers of a call are read from its HTTP request.
        builder.Services.AddHttpContextAccessor();
        return builder.WithRequestFilters(filters => filters.AddCallToolFilter(FindingsCallFilter.Count));
    }
}
