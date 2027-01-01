using System.Net;
using System.Net.Sockets;

namespace ShipLean.Findings.Mcp.Tests;

public class StubCollectorTests
{
    [Test(Description = "stub collector: records a request, hangs, and refuses")]
    public async Task StubCollector_WhenAsked_ShouldRecordHangAndRefuse()
    {
        using var patience = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var collector = await StubCollector.StartAsync();
        using var client = new HttpClient();

        using (var answer = await client.PostAsync(collector.Url, new StringContent("first"), patience.Token))
        {
            answer.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        }

        var recorded = await collector.NextAsync(patience.Token);
        recorded.Method.ShouldBe("POST");
        recorded.Path.ShouldBe("/v1/findings");
        recorded.Body.ShouldBe("first");
        recorded.Headers["content-type"].ShouldStartWith("text/plain");

        collector.Answer(429);
        using (var answer = await client.PostAsync(collector.Url, new StringContent("second"), patience.Token))
        {
            answer.StatusCode.ShouldBe(HttpStatusCode.TooManyRequests);
        }

        await collector.NextAsync(patience.Token);
        collector.Hang();
        var third = client.PostAsync(collector.Url, new StringContent("third"), patience.Token);
        (await collector.NextAsync(patience.Token)).Body.ShouldBe("third");
        third.IsCompleted.ShouldBeFalse();

        await collector.RefuseAsync();
        await Should.ThrowAsync<HttpRequestException>(third);
        var refused = await Should.ThrowAsync<HttpRequestException>(
            client.PostAsync(collector.Url, new StringContent("fourth"), patience.Token));
        refused.InnerException.ShouldBeOfType<SocketException>().SocketErrorCode.ShouldBe(SocketError.ConnectionRefused);
        collector.Requests.Count.ShouldBe(3);

        await collector.ListenAsync();
        collector.Answer(204);
        using var back = await client.PostAsync(collector.Url, new StringContent("fifth"), patience.Token);
        back.StatusCode.ShouldBe(HttpStatusCode.NoContent);
    }
}
