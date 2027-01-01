using System.ComponentModel;
using ModelContextProtocol;
using ModelContextProtocol.Server;
using ShipLean.Findings.Mcp;

namespace Notes.E2E;

/// <summary>One tool that works, with a tag and a number, and one that fails.</summary>
[McpServerToolType]
public sealed class NoteTools
{
    [McpServerTool(Name = "add_note"), Description("Adds an empty note to the test notebook.")]
    public static string AddNote(McpServer server, IHttpContextAccessor request)
    {
        Say(server, request);
        FindingsContext.Tag("template", "weekly");
        FindingsContext.Number(3);
        return "added";
    }

    [McpServerTool(Name = "delete_note"), Description("Deletes a note. It always fails.")]
    public static string DeleteNote() => throw new McpException("No such note.");

    // What the client says it is, which the package sends as the event's agent.
    private static void Say(McpServer server, IHttpContextAccessor request)
    {
        var headers = request.HttpContext!.Request.Headers;
        Console.WriteLine(
            $"client: clientInfo=[{server.ClientInfo?.Name} {server.ClientInfo?.Version}] originator=[{headers["originator"]}] userAgent=[{headers.UserAgent}]");
    }
}
