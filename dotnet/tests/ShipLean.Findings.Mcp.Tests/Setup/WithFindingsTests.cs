using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Time.Testing;

namespace ShipLean.Findings.Mcp.Tests;

public class WithFindingsTests
{
    [Test]
    public void WithFindings_WhenAdded_ShouldRegisterWhatTheFilterAndTheSenderShare()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Configuration[FindingsSettings.COLLECTOR_KEY] = "http://127.0.0.1:9/v1/findings";
        builder.Services.AddMcpServer().WithFindings("ExampleApp", "email");
        using var host = builder.Build();

        host.Services.GetRequiredService<FindingsSetup>().ShouldBe(new FindingsSetup("ExampleApp", "email"));
        host.Services.GetRequiredService<FindingsSettings>().Collector.ShouldBe(new Uri("http://127.0.0.1:9/v1/findings"));
        host.Services.GetRequiredService<FindingsQueue>().ShouldBeSameAs(host.Services.GetRequiredService<FindingsQueue>());
    }

    [Test]
    public void WithFindings_WhenTheAppHasAClockOfItsOwn_ShouldKeepThePackagesApart()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Configuration[FindingsSettings.COLLECTOR_KEY] = "http://127.0.0.1:9/v1/findings";
        builder.Services.AddSingleton<TimeProvider>(new FakeTimeProvider());
        builder.Services.AddMcpServer().WithFindings("ExampleApp");
        using var host = builder.Build();

        host.Services.GetRequiredService<FindingsClock>().Time.ShouldBeSameAs(TimeProvider.System);
    }

    [TestCase("")]
    [TestCase("  ")]
    [TestCase("A name of sixty-one characters, which the collector would refuse")]
    public void WithFindings_WhenTheAppNameCannotBeSent_ShouldThrow(string app)
    {
        var server = new ServiceCollection().AddMcpServer();

        // Findings:Collector is never read here: the call throws before anything is registered.
        Should.Throw<ArgumentException>(() => server.WithFindings(app));
    }

    [Test]
    public void Library_WhenAsked_ShouldSayTheVersionOfThePackage()
    {
        var version = typeof(FindingsQueue).Assembly.GetName().Version!;

        FindingsLibrary.NAME.ShouldBe($"mcp-dotnet/{version.ToString(3)}");
    }
}
