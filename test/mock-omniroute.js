// Fake OmniRoute (OpenAI-compatible) for local testing. Streams back an echo of the last user message.
import http from "node:http";
const port = Number(process.env.MOCK_PORT || 20128);
http.createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ object: "list", data: [{ id: "auto" }, { id: "openai/gpt-4o-mini" }, { id: "anthropic/claude-sonnet" }] }));
  }
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    let body = ""; for await (const c of req) body += c;
    const { model, messages, stream } = JSON.parse(body);
    const last = messages.filter((m) => m.role === "user").pop()?.content || "";
    const text = `Echo from mock OmniRoute (model ${model}, ${messages.length} messages): ${last}`;
    if (!stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ model, choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const word of text.split(/(?<= )/)) {
      res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: word } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 15));
    }
    res.write("data: [DONE]\n\n");
    return res.end();
  }
  res.writeHead(404); res.end();
}).listen(port, () => console.log(`Mock OmniRoute on http://localhost:${port}/v1`));
