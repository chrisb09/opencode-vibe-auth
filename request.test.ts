import { expect, test } from "bun:test";
import { createMistral } from "@ai-sdk/mistral";
import { createVibeFetch, rewriteRequest } from "./request";

test("adds Vibe metadata without changing messages or tools", () => {
  const messages = [{ role: "user", content: "hello" }];
  const tools = [{ type: "function" }];
  const result = rewriteRequest({ model: "test", messages, tools, stream: true }, "session", "3.1.4");
  expect(result.messages).toEqual(messages);
  expect(result.tools).toBe(tools);
  expect(result.parallel_tool_calls).toBe(true);
  expect(result.metadata).toMatchObject({
    client_name: "vibe_programmatic", agent_version: "3.1.4",
    session_id: "session", call_source: "vibe_code",
  });
  expect(rewriteRequest({ model: "test" }, "session", "3.1.4").parallel_tool_calls).toBeUndefined();
});

test("rewrites SDK request and preserves streamed response", async () => {
  let captured: Request | undefined;
  const send: typeof fetch = async (input, init) => {
    captured = new Request(input, init);
    return new Response('data: {"id":"mock","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const sdk = createMistral({ apiKey: "dummy", fetch: createVibeFetch(async () => "fixture", "3.1.4", send) });
  const model = sdk("test");
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    headers: { "x-affinity": "test-session" },
  });
  const parts = [];
  for await (const part of stream) parts.push(part);
  expect(parts.some((part) => part.type === "text-delta" && part.delta === "OK")).toBe(true);
  expect(captured!.headers.get("authorization")).toBe("Bearer fixture");
  expect(captured!.headers.get("user-agent")).toBe("mistral-client-python/Mistral-Vibe/3.1.4");
  expect(captured!.headers.get("x-affinity")).toBe("test-session");
  const body = await captured!.json() as Record<string, any>;
  expect(body.stream).toBe(true);
  expect(body.metadata.session_id).toBe("test-session");
  expect(body.messages[0].content).toBe("hello");
});

test("refuses unexpected destinations before resolving a key", async () => {
  let resolved = false;
  const guarded = createVibeFetch(async () => { resolved = true; return "fixture"; }, "3.1.4");
  await expect(guarded("https://example.com/v1/chat/completions", { method: "POST", body: "{}" })).rejects.toThrow("unexpected endpoint");
  expect(resolved).toBe(false);
});

test("preserves image content and normalizes text-only messages", () => {
  const image = { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] };
  const text = { role: "user", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] };
  const result = rewriteRequest({ messages: [image, text] }, "s", "3.1.4");
  expect((result.messages as any[])[0]).toEqual(image);
  expect((result.messages as any[])[1].content).toBe("one\n\ntwo");
});

test("SDK parses streamed reasoning and a tool call", async () => {
  const chunks = [
    { id: "mock", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: { content: [{ type: "thinking", thinking: [{ type: "text", text: "thinking" }] }] }, finish_reason: null }] },
    { id: "mock", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: { tool_calls: [{ id: "tool12345", index: 0, type: "function", function: { name: "read", arguments: '{"path":"x"}' } }] }, finish_reason: "tool_calls" }] },
  ];
  const send: typeof fetch = async () => new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  const sdk = createMistral({ apiKey: "dummy", fetch: createVibeFetch(async () => "fixture", "3.1.4", send) });
  const { stream } = await sdk("test").doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "test" }] }] });
  const parts = [];
  for await (const part of stream) parts.push(part);
  expect(parts.some((part) => part.type === "reasoning-delta" && part.delta === "thinking")).toBe(true);
  expect(parts.some((part) => part.type === "tool-call" && part.toolName === "read" && part.input === '{"path":"x"}')).toBe(true);
});
