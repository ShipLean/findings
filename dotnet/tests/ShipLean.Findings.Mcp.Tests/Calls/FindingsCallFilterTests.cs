using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using ModelContextProtocol;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>Every app here sends to a stub: <see cref="CallsApp"/> sets Findings:Collector.</summary>
public class FindingsCallFilterTests
{
    [Test]
    public async Task Filter_WhenAToolSucceeds_ShouldQueueItsNameTimeAndOutcome()
    {
        CallsApp? started = null;
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", () =>
            {
                started!.Time.Advance(TimeSpan.FromMilliseconds(412));
                return "made";
            })])
        {
            // The app's own clock is years away: the event's time isn't read from it.
            Builder = builder => builder.Services.AddSingleton<TimeProvider>(new FakeTimeProvider()),
        });
        started = app;
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Name.ShouldBe("create_note");
        finding.At.ShouldBe(CallsApp.START.AddMilliseconds(412));
        finding.Outcome.ShouldBe("ok");
        finding.DurationMs.ShouldBe(412);
        finding.Installation.ShouldStartWith("127.0.0.1:");
        finding.Number.ShouldBeNull();
        finding.Tags.ShouldBeNull();
        finding.Person.ShouldBeNull();
        finding.Agent.ClientInfo.ShouldBe("example-agent 2.1.0");
    }

    [Test]
    public async Task Filter_WhenAToolSucceeds_ShouldReachTheCollector()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")]));
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);
        (await app.Time.NextTimerAsync(app.Patience)).Length.ShouldBe(SenderApp.GATHER);
        app.Time.Advance(SenderApp.GATHER);

        var request = await app.Collector.NextAsync(app.Patience);
        SenderApp.Names(request).ShouldBe(["create_note"]);
    }

    [TestCase("throws")]
    [TestCase("answers_an_error")]
    public async Task Filter_WhenAToolThrowsOrAnswersAnError_ShouldQueueErrorAndChangeNothing(string tool)
    {
        McpServerTool[] tools =
        [
            CallsApp.Tool("throws", string () => throw new McpException("no such note")),
            CallsApp.Tool("answers_an_error", () => new CallToolResult { IsError = true, Content = [new TextContentBlock { Text = "no" }] }),
        ];
        await using var without = await CallsApp.StartAsync(new CallsOptions(tools) { Findings = false });
        await using var app = await CallsApp.StartAsync(new CallsOptions(tools));
        var plain = await without.ConnectAsync();
        var counted = await app.ConnectAsync();

        var expected = await plain.CallToolAsync(tool, cancellationToken: without.Patience);
        var result = await counted.CallToolAsync(tool, cancellationToken: app.Patience);

        JsonSerializer.Serialize(result.Content, McpJsonUtilities.DefaultOptions)
            .ShouldBe(JsonSerializer.Serialize(expected.Content, McpJsonUtilities.DefaultOptions));
        result.IsError.ShouldBe(true);
        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Name.ShouldBe(tool);
        finding.Outcome.ShouldBe("error");
    }

    [TestCase(true)]
    [TestCase(false)]
    public async Task Filter_WhenAnotherFilterRefusesTheCall_ShouldStillCountIt(bool throws)
    {
        var ran = false;
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => ran = true)])
        {
            Server = server => server.WithRequestFilters(filters => filters.AddCallToolFilter(_ => (_, _) =>
                throws
                    ? throw new McpException("not allowed")
                    : ValueTask.FromResult(new CallToolResult { IsError = true }))),
        });
        var client = await app.ConnectAsync();

        var result = await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        result.IsError.ShouldBe(true);
        ran.ShouldBeFalse();
        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Name.ShouldBe("create_note");
        finding.Outcome.ShouldBe("error");
    }

    [Test]
    public async Task Filter_WhenTheToolIsUnknown_ShouldQueueUnknown()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")]));
        var client = await app.ConnectAsync();

        await Should.ThrowAsync<McpException>(async () =>
            await client.CallToolAsync("whatever-was-typed", cancellationToken: app.Patience));

        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Name.ShouldBe("unknown");
        finding.Outcome.ShouldBe("error");
    }

    [Test]
    public async Task Filter_WhenAHandlerOfTheAppsOwnServesTheCall_ShouldQueueUnknown()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([])
        {
            Server = server => server.WithCallToolHandler((_, _) => ValueTask.FromResult(new CallToolResult())),
        });
        var client = await app.ConnectAsync();

        await client.CallToolAsync("whatever-was-typed", cancellationToken: app.Patience);

        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Name.ShouldBe("unknown");
        finding.Outcome.ShouldBe("ok");
    }

    [Test]
    public async Task Filter_WhenFindingsIsAddedTwice_ShouldCountEachCallOnce()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", () =>
            {
                FindingsContext.Tag("template", "q3");
                return "made";
            })])
        {
            Server = server => server.WithFindings("ExampleApp"),
        });
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Tags.ShouldNotBeNull().ShouldContainKey("template");
    }

    [Test]
    public async Task Filter_WhenTheCallOutlivesItsRequest_ShouldStillCountIt()
    {
        var answered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task? running = null;
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", async () =>
            {
                await answered.Task;
                return "made";
            })])
        {
            // A filter outside the counting one answers at once and leaves the call running.
            Before = server => server.WithRequestFilters(filters => filters.AddCallToolFilter(next => (context, _) =>
            {
                running = next(context, CancellationToken.None).AsTask();
                return ValueTask.FromResult(new CallToolResult());
            })),
            Pipeline = web => web.Use((context, next) =>
            {
                context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "person-1")], "test"));
                return next(context);
            }),
        });
        var client = await app.ConnectAsync(new Dictionary<string, string> { ["originator"] = "example_cli" });

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);
        app.Taken().ShouldBeEmpty();
        answered.SetResult();
        await running!;

        var finding = app.Taken().ShouldHaveSingleItem();
        finding.Installation.ShouldStartWith("127.0.0.1:");
        finding.Person.ShouldBe("person-1");
        finding.Agent.Originator.ShouldBe("example_cli");
        finding.Agent.ClientInfo.ShouldBe("example-agent 2.1.0");
    }

    [Test]
    public async Task Filter_WhenTheClientsNameHoldsANul_ShouldTakeItOut()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")]));
        var client = await app.ConnectAsync(clientName: "a\0b");

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Agent.ClientInfo.ShouldBe("ab 2.1.0");
    }

    [Test]
    public async Task Filter_WhenThePersonsIdHoldsANul_ShouldLeaveThemOut()
    {
        var finding = await CountForAsync(null, new Claim("sub", "a\0b"));

        finding.Person.ShouldBeNull();
    }

    [Test]
    public async Task Filter_WhenTheToolsNameCannotBeSent_ShouldCountNothing()
    {
        var longest = new string('a', 100);
        string[] names = ["_hidden", longest + "a", longest];
        await using var app = await CallsApp.StartAsync(
            new CallsOptions([.. names.Select(name => CallsApp.Tool(name, () => "done"))]));
        var client = await app.ConnectAsync();

        foreach (var name in names)
        {
            var result = await client.CallToolAsync(name, cancellationToken: app.Patience);
            result.IsError.ShouldNotBe(true);
        }

        app.Taken().Select(finding => finding.Name).ShouldBe([longest]);
    }

    [Test]
    public async Task Filter_WhenAToolAsksForMoreBeforeItAnswers_ShouldCountTheCallOnce()
    {
        var rounds = 0;
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("create_note", (RequestContext<CallToolRequestParams> context) =>
            {
                rounds++;
                return context.Params.RequestState is null ? throw new InputRequiredException(requestState: "again") : "made";
            })]));
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        rounds.ShouldBe(2);
        app.Taken().ShouldHaveSingleItem().Outcome.ShouldBe("ok");
    }

    [Test]
    public async Task Filter_WhenTheAppIsBehindAProxy_ShouldUseTheForwardedHost()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")])
        {
            Pipeline = web => web.UseForwardedHeaders(new ForwardedHeadersOptions { ForwardedHeaders = ForwardedHeaders.XForwardedHost }),
        });
        var client = await app.ConnectAsync(new Dictionary<string, string> { ["X-Forwarded-Host"] = "Notes.Example.COM:443" });

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Installation.ShouldBe("notes.example.com");
    }

    [TestCase("Notes.Example.com", "notes.example.com")]
    [TestCase("notes.example.com:80", "notes.example.com")]
    [TestCase("notes.example.com:443", "notes.example.com")]
    [TestCase("notes.example.com:8443", "notes.example.com:8443")]
    [TestCase("[::1]:5001", "[::1]:5001")]
    [TestCase("[2001:DB8::1]", "[2001:db8::1]")]
    [TestCase("notes.example.com:70000", null)]
    [TestCase("not a host", null)]
    [TestCase("notes.example.com:0", null)]
    [TestCase("[fe80::1%eth0]", null)]
    [TestCase("[fe80::1%251]:8443", null)]
    [TestCase("", null)]
    public void Installation_WhenReadFromTheHost_ShouldBeInTheCollectorsForm(string host, string? installation)
    {
        FindingsCallFilter.Installation(new HostString(host)).ShouldBe(installation);
    }

    [Test]
    public async Task Filter_WhenThePersonClaimIsNamed_ShouldUseIt()
    {
        var finding = await CountForAsync(
            "email", new Claim("sub", "from-sub"), new Claim("email", "from-the-named-claim"));

        finding.Person.ShouldBe("from-the-named-claim");
    }

    // An app names a claim when its sub is an email address, so sub must not go out in its place.
    [TestCase(null)]
    [TestCase("")]
    public async Task Filter_WhenTheUserLacksTheNamedClaim_ShouldQueueNoPerson(string? named)
    {
        Claim[] others = [new("sub", "from-sub"), new(ClaimTypes.NameIdentifier, "from-the-identifier")];

        var finding = await CountForAsync("user_id", named is null ? others : [.. others, new("user_id", named)]);

        finding.Person.ShouldBeNull();
    }

    [Test]
    public async Task Filter_WhenNoPersonClaimIsNamed_ShouldUseSub()
    {
        var finding = await CountForAsync(
            null, new Claim(ClaimTypes.NameIdentifier, "from-the-identifier"), new Claim("sub", "from-sub"));

        finding.Person.ShouldBe("from-sub");
    }

    [Test]
    public async Task Filter_WhenThereIsNoSub_ShouldUseTheNameIdentifier()
    {
        var finding = await CountForAsync(null, new Claim(ClaimTypes.NameIdentifier, "from-the-identifier"));

        finding.Person.ShouldBe("from-the-identifier");
    }

    [Test]
    public async Task Filter_WhenThePersonIsTooLongToSend_ShouldLeaveThemOut()
    {
        var finding = await CountForAsync(null, new Claim("sub", new string('p', 201)));

        finding.Person.ShouldBeNull();
    }

    [Test]
    public async Task Filter_WhenSignedOut_ShouldQueueNoPerson()
    {
        var finding = await CountForAsync(null, new ClaimsIdentity());

        finding.Person.ShouldBeNull();
    }

    [Test]
    public async Task Filter_WhenAClaimIsOnAnIdentityThatIsNotSignedIn_ShouldNotUseIt()
    {
        // An identity without an authentication type is not signed in, whatever it claims.
        var finding = await CountForAsync(
            null, new ClaimsIdentity("test"), new ClaimsIdentity([new Claim("sub", "from-sub")]));

        finding.Person.ShouldBeNull();
    }

    [Test]
    public async Task Filter_WhenQueued_ShouldHoldNoArgumentsResultOrErrorText()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([
            CallsApp.Tool("echo", (string text) => text + " result-secret"),
            CallsApp.Tool("fail", string (string text) => throw new McpException(text + " error-secret"))]));
        var client = await app.ConnectAsync();
        var arguments = new Dictionary<string, object?> { ["text"] = "argument-secret" };

        var echoed = await client.CallToolAsync("echo", arguments, cancellationToken: app.Patience);
        var failed = await client.CallToolAsync("fail", arguments, cancellationToken: app.Patience);

        var answers = JsonSerializer.Serialize(new[] { echoed.Content, failed.Content }, McpJsonUtilities.DefaultOptions);
        answers.ShouldContain("argument-secret result-secret");
        answers.ShouldContain("argument-secret error-secret");
        var queued = app.Taken();
        queued.Count.ShouldBe(2);
        JsonSerializer.Serialize(queued).ShouldNotContain("secret");
    }

    [Test]
    public async Task Filter_WhenTheClientSendsNoClientInfo_ShouldSendTheHeaders()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")]));
        var headers = new Dictionary<string, string>
        {
            ["originator"] = "codex_cli_rs",
            ["User-Agent"] = "claude-code/2.1.0 (cli)",
        };

        // An older client gives its name only when it connects, and a stateless server has forgotten it by the call.
        var client = await app.ConnectAsync(headers, "2025-06-18");
        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Agent
            .ShouldBe(new FindingAgent(null, "codex_cli_rs", "claude-code/2.1.0 (cli)"));
    }

    [Test]
    public async Task Filter_WhenAHeaderIsVeryLong_ShouldCutIt()
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")]));
        var client = await app.ConnectAsync(new Dictionary<string, string> { ["originator"] = new string('o', 301) });

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        app.Taken().ShouldHaveSingleItem().Agent.Originator.ShouldBe(new string('o', 300));
    }

    [Test]
    public async Task Filter_WhenTheConfigurationThrows_ShouldLeaveTheCallAsItIs()
    {
        var source = new ThrowingSource();
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")])
        {
            Builder = builder => ((IConfigurationBuilder)builder.Configuration).Add(source),
        });
        var client = await app.ConnectAsync();
        source.Throws = true;

        var result = await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        result.IsError.ShouldNotBe(true);
        result.Content.OfType<TextContentBlock>().ShouldHaveSingleItem().Text.ShouldBe("made");
        source.Thrown.ShouldBeGreaterThan(0);
        app.Taken().ShouldBeEmpty();
        source.Throws = false;
        await client.CallToolAsync("create_note", cancellationToken: app.Patience);
        app.Taken().ShouldHaveSingleItem();
    }

    private static Task<Finding> CountForAsync(string? personClaim, params Claim[] claims) =>
        CountForAsync(personClaim, new ClaimsIdentity(claims, "test"));

    private static async Task<Finding> CountForAsync(string? personClaim, params ClaimsIdentity[] identities)
    {
        await using var app = await CallsApp.StartAsync(new CallsOptions([CallsApp.Tool("create_note", () => "made")])
        {
            PersonClaim = personClaim,
            Pipeline = web => web.Use((context, next) =>
            {
                context.User = new ClaimsPrincipal(identities);
                return next(context);
            }),
        });
        var client = await app.ConnectAsync();

        await client.CallToolAsync("create_note", cancellationToken: app.Patience);

        return app.Taken().ShouldHaveSingleItem();
    }
}
