using System.Reflection;

namespace ShipLean.Findings.Mcp;

internal static class FindingsLibrary
{
    /// <summary>What a batch says in `library`: the version is the package's, set by the build.</summary>
    public static readonly string NAME = "mcp-dotnet/" + typeof(FindingsLibrary).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion;
}
