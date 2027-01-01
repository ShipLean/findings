using System.Globalization;

namespace ShipLean.Findings.Mcp;

/// <summary>
/// One call's tags and number. A task the call started may still add to it after the call ended, so everything is done
/// under a lock and what is counted is a copy.
/// </summary>
internal sealed class FindingsBag
{
    private const int MAX_TAGS = 10;
    private const int MAX_NAME = 40;
    private const int MAX_VALUE = 100;

    private static readonly AsyncLocal<FindingsBag?> CURRENT = new();

    private readonly Lock _gate = new();
    private readonly Dictionary<string, string> _tags = [];
    private double? _number;

    /// <summary>The bag of the call that is running, if any.</summary>
    public static FindingsBag? Current => CURRENT.Value;

    /// <summary>
    /// A new bag for the call that starts here. Call it from the async method that runs the call, so that the bag ends
    /// with that method.
    /// </summary>
    public static FindingsBag Begin() => CURRENT.Value = new FindingsBag();

    public void Tag(string name, object value)
    {
        var key = FindingsText.Clean(name ?? string.Empty);
        if (key.Length == 0)
        {
            return;
        }

        string? text;
        try
        {
            text = Text(value);
        }
        catch (Exception)
        {
            // The value's own ToString failed. The app's tool carries on without the tag.
            return;
        }

        if (text is null)
        {
            return;
        }

        key = FindingsText.Cut(key, MAX_NAME);
        lock (_gate)
        {
            if (_tags.Count < MAX_TAGS || _tags.ContainsKey(key))
            {
                _tags[key] = FindingsText.Cut(FindingsText.Clean(text), MAX_VALUE);
            }
        }
    }

    public void Number(double value)
    {
        if (!double.IsFinite(value))
        {
            return;
        }

        lock (_gate)
        {
            _number = value;
        }
    }

    public (IReadOnlyDictionary<string, string>? Tags, double? Number) Copy()
    {
        lock (_gate)
        {
            return (_tags.Count == 0 ? null : new Dictionary<string, string>(_tags), _number);
        }
    }

    /// <summary>The value as text, the same in every culture. Null when there is nothing to send.</summary>
    private static string? Text(object? value) => value switch
    {
        null => null,
        bool flag => flag ? "true" : "false",
        double number when !double.IsFinite(number) => null,
        float number when !float.IsFinite(number) => null,
        Half number when !Half.IsFinite(number) => null,
        IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString(),
    };
}
