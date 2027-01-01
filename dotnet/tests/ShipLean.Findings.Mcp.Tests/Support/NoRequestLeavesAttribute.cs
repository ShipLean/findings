using NUnit.Framework.Interfaces;
using ShipLean.Findings.Mcp.Tests;

[assembly: NoRequestLeaves]

namespace ShipLean.Findings.Mcp.Tests;

/// <summary>
/// Around every test, every <see cref="HttpClient"/> has a proxy that stops what isn't for this machine (loopback
/// addresses go straight there) and the test fails. So a configuration without Findings:Collector, however it was
/// built, can't reach the public collector.
/// </summary>
[AttributeUsage(AttributeTargets.Assembly)]
internal sealed class NoRequestLeavesAttribute : Attribute, ITestAction
{
    public static readonly RecordingProxy PROXY = new();

    public ActionTargets Targets => ActionTargets.Test;

    public void BeforeTest(ITest test) => HttpClient.DefaultProxy = PROXY;

    public void AfterTest(ITest test) => PROXY.Take().ShouldBeEmpty("requests that would have left the machine");
}
