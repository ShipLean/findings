namespace ShipLean.Findings.Mcp;

/// <summary>
/// Adds to the count of the tool call that is running, from any code under it. Outside a call, both methods do nothing.
/// Neither ever throws.
/// </summary>
public static class FindingsContext
{
    /// <summary>
    /// Adds a tag, or replaces the one of this name. A call holds 10: the name is cut to 40 characters and the value,
    /// kept as text, to 100. A null value and a number that isn't finite are left out. Never pass anything a person typed.
    /// </summary>
    public static void Tag(string name, object value) => FindingsBag.Current?.Tag(name, value);

    /// <summary>Sets the call's one number. One that isn't finite is left out.</summary>
    public static void Number(double value) => FindingsBag.Current?.Number(value);
}
