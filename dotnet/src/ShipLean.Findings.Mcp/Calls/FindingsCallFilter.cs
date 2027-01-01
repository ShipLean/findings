using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace ShipLean.Findings.Mcp;

/// <summary>
/// Wraps every tool call and queues one <see cref="Finding"/> for it. It holds on to nothing of the call: no argument,
/// no result and no error text. Whatever goes wrong while counting stays here, so a call never fails or changes.
/// </summary>
internal static partial class FindingsCallFilter
{
    private const int MAX_PERSON = 200;
    private const int MAX_AGENT_TEXT = 300;
    private const int MAX_INSTALLATION = 255;

    public static McpRequestHandler<CallToolRequestParams, CallToolResult> Count(
        McpRequestHandler<CallToolRequestParams, CallToolResult> next) => async (context, cancellationToken) =>
    {
        var bag = FindingsBag.Begin();
        var started = Timestamp(context);
        var outcome = "error";
        var unfinished = false;
        try
        {
            var result = await next(context, cancellationToken);
            outcome = result is { IsError: not true } ? "ok" : "error";
            return result;
        }
        catch (InputRequiredException)
        {
            // The tool asks the client for more, and the client calls again. That later call is the one counted.
            unfinished = true;
            throw;
        }
        finally
        {
            if (!unfinished)
            {
                Queue(context, bag, outcome, started);
            }
        }
    };

    /// <summary>
    /// The host as the collector writes it: lower case, without port 80 or 443. Null when it isn't a host the collector
    /// accepts, as the client chooses it.
    /// </summary>
    public static string? Installation(HostString host)
    {
        if (!host.HasValue)
        {
            return null;
        }

        var name = host.Host.ToLowerInvariant();
        if (Uri.CheckHostName(name) == UriHostNameType.Unknown || host.Port is < 0 or > ushort.MaxValue)
        {
            return null;
        }

        var installation = host.Port is null or 80 or 443 ? name : $"{name}:{host.Port}";
        return installation.Length <= MAX_INSTALLATION ? installation : null;
    }

    private static long? Timestamp(RequestContext<CallToolRequestParams> context)
    {
        try
        {
            return context.Services?.GetService<FindingsClock>()?.Time.GetTimestamp();
        }
        catch (Exception)
        {
            // Without a start there is no count. The call carries on.
            return null;
        }
    }

    private static void Queue(RequestContext<CallToolRequestParams> context, FindingsBag bag, string outcome, long? started)
    {
        try
        {
            var services = context.Services!;
            var name = Name(context.MatchedPrimitive?.Id, outcome);
            var request = services.GetService<IHttpContextAccessor>()?.HttpContext?.Request;
            if (name is null || started is null || request is null || Installation(request.Host) is not { } installation)
            {
                return;
            }

            var time = services.GetRequiredService<FindingsClock>().Time;
            var (tags, number) = bag.Copy();
            services.GetRequiredService<FindingsQueue>().Add(new Finding(
                name,
                number,
                tags,
                time.GetUtcNow(),
                installation,
                Person(context.User, services.GetRequiredService<FindingsSetup>().PersonClaim),
                outcome,
                (int)Math.Clamp(time.GetElapsedTime(started.Value).TotalMilliseconds, 0, int.MaxValue),
                Agent(context.Server.ClientInfo, request.Headers)));
        }
        catch (Exception)
        {
            // Counting must never change a tool call. This one goes uncounted.
        }
    }

    /// <summary>
    /// The matched tool's name, never what the client typed. Without a matched tool, a call that worked was served by a
    /// handler of the app's own and is <c>unknown</c>; one that failed named no tool there is. Null: not counted.
    /// </summary>
    private static string? Name(string? tool, string outcome)
    {
        if (tool is null)
        {
            return outcome == "ok" ? "unknown" : null;
        }

        return EventName().IsMatch(tool) ? tool : null;
    }

    /// <summary>The signed-in person's id. Null when signed out, and for one too long to send: cut, it could be another's.</summary>
    private static string? Person(ClaimsPrincipal? user, string? named)
    {
        var claims = user?.Identities.Where(identity => identity.IsAuthenticated).SelectMany(identity => identity.Claims).ToList() ?? [];
        var person = new[] { named, "sub", ClaimTypes.NameIdentifier }
            .Select(type => claims.Find(claim => claim.Type == type)?.Value)
            .FirstOrDefault(value => !string.IsNullOrEmpty(value));
        return person is { Length: <= MAX_PERSON } ? person : null;
    }

    private static FindingAgent Agent(Implementation? client, IHeaderDictionary headers) => new(
        client is null ? null : AgentText($"{client.Name} {client.Version}"),
        AgentText(headers["originator"].ToString()),
        AgentText(headers.UserAgent.ToString()));

    private static string? AgentText(string text) =>
        string.IsNullOrWhiteSpace(text) ? null : FindingsText.Cut(text, MAX_AGENT_TEXT);

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}\z", RegexOptions.None, matchTimeoutMilliseconds: 100)]
    private static partial Regex EventName();
}
