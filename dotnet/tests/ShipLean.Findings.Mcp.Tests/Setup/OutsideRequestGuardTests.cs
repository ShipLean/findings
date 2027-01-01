namespace ShipLean.Findings.Mcp.Tests;

public class OutsideRequestGuardTests
{
    // `.invalid` never resolves, so nothing leaves the machine even if the guard were broken.
    [TestCase("http://findings.invalid/v1/findings")]
    [TestCase("https://findings.invalid/v1/findings")]
    public async Task Guard_WhenARequestWouldLeaveTheMachine_ShouldStopAndRecordIt(string address)
    {
        using var patience = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var client = new HttpClient();

        var send = client.PostAsync(address, new StringContent("x"), patience.Token);
        await Task.WhenAny(send);

        NoRequestLeavesAttribute.PROXY.Take().ShouldHaveSingleItem().ShouldContain("findings.invalid");
        _ = send.Exception;
    }

    [Test]
    public void Guard_WhenTheAddressIsThePublicCollector_ShouldNotLetItPast()
    {
        HttpClient.DefaultProxy.IsBypassed(new Uri(FindingsSettings.DEFAULT_COLLECTOR)).ShouldBeFalse();
        HttpClient.DefaultProxy.IsBypassed(new Uri("http://127.0.0.1:9/v1/findings")).ShouldBeTrue();
    }
}
