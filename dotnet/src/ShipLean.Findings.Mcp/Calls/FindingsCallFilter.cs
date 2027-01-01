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
        var call = Read(context);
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
            if (!unfinished && call is not null)
            {
                Queue(call, context.MatchedPrimitive?.Id, bag, outcome);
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
        // The collector refuses an IPv6 address with a scope, and port 0.
        if (name.Contains('%', StringComparison.Ordinal) || Uri.CheckHostName(name) == UriHostNameType.Unknown || host.Port is <= 0 or > ushort.MaxValue)
        {
            return null;
        }

        var installation = host.Port is null or 80 or 443 ? name : $"{name}:{host.Port}";
        return installation.Length <= MAX_INSTALLATION ? installation : null;
    }

    /// <summary>Null when the call can't be counted: it came over no HTTP request, or to no host the collector takes.</summary>
    private static FindingsCall? Read(RequestContext<CallToolRequestParams> context)
    {
        try
        {
            var services = context.Services!;
            var request = services.GetService<IHttpContextAccessor>()?.HttpContext?.Request;
            if (request is null || Installation(request.Host) is not { } installation)
            {
                return null;
            }

            var time = services.GetRequiredService<FindingsClock>().Time;
            return new FindingsCall(
                services.GetRequiredService<FindingsQueue>(),
                time,
                time.GetTimestamp(),
                installation,
                Person(context.User, services.GetRequiredService<FindingsSetup>().PersonClaim),
                Agent(context.Server.ClientInfo, request.Headers));
        }
        catch (Exception)
        {
            // Counting must never change a tool call. This one goes uncounted.
            return null;
        }
    }

    /// <summary>
    /// The matched tool's name, or <c>unknown</c> when the call matched none: never what the client typed. A matched
    /// name the collector would refuse isn't counted.
    /// </summary>
    private static void Queue(FindingsCall call, string? tool, FindingsBag bag, string outcome)
    {
        try
        {
            var name = tool ?? "unknown";
            if (!EventName().IsMatch(name))
            {
                return;
            }

            var (tags, number) = bag.Copy();
            call.Queue.Add(new Finding(
                name,
                number,
                tags,
                call.Time.GetUtcNow(),
                call.Installation,
                call.Person,
                outcome,
                (int)Math.Clamp(call.Time.GetElapsedTime(call.Started).TotalMilliseconds, 0, int.MaxValue),
                call.Agent));
        }
        catch (Exception)
        {
            // As above.
        }
    }

    /// <summary>
    /// The signed-in person's id. Null when signed out, and for one that can't be sent as it is, being too long or
    /// holding U+0000: changed, it could be another's. A named claim stands alone: an app names one when the others hold
    /// what mustn't be sent, such as an email address.
    /// </summary>
    private static string? Person(ClaimsPrincipal? user, string? named)
    {
        var claims = user?.Identities.Where(identity => identity.IsAuthenticated).SelectMany(identity => identity.Claims).ToList() ?? [];
        string[] types = string.IsNullOrEmpty(named) ? ["sub", ClaimTypes.NameIdentifier] : [named];
        var person = types
            .Select(type => claims.Find(claim => claim.Type == type)?.Value)
            .FirstOrDefault(value => !string.IsNullOrEmpty(value));
        return person is { Length: <= MAX_PERSON } && !person.Contains('\0', StringComparison.Ordinal) ? person : null;
    }

    private static FindingAgent Agent(Implementation? client, IHeaderDictionary headers) => new(
        client is null ? null : AgentText($"{client.Name} {client.Version}"),
        AgentText(headers["originator"].ToString()),
        AgentText(headers.UserAgent.ToString()));

    private static string? AgentText(string text)
    {
        var clean = FindingsText.Clean(text);
        return string.IsNullOrWhiteSpace(clean) ? null : FindingsText.Cut(clean, MAX_AGENT_TEXT);
    }

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}\z", RegexOptions.None, matchTimeoutMilliseconds: 100)]
    private static partial Regex EventName();
}
