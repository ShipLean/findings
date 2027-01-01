namespace ShipLean.Findings.Mcp;

internal static class FindingsText
{
    /// <summary>The first <paramref name="length"/> characters, never ending in half of a surrogate pair.</summary>
    public static string Cut(string text, int length)
    {
        if (text.Length <= length)
        {
            return text;
        }

        return text[..(char.IsHighSurrogate(text[length - 1]) ? length - 1 : length)];
    }
}
