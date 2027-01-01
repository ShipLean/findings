namespace ShipLean.Findings.Mcp;

/// <summary>Adds to the count of the tool call that is running.</summary>
public static class FindingsContext
{
    public static void Tag(string name, object value)
    {
        // TODO: does nothing yet. The tags of the running call replace this.
    }

    public static void Number(double value)
    {
        // TODO: does nothing yet. The number of the running call replaces this.
    }
}
