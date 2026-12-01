import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { arch, platform, release } from "node:os";

function osVersion(): string {
  if (platform() === "linux") {
    try {
      const match = /^VERSION_ID=["']?([^"'\n]+)["']?$/m.exec(readFileSync("/etc/os-release", "utf8"));
      if (match) return match[1];
    } catch {}
  }
  return release();
}

export function rewriteRequest(body: Record<string, unknown>, sessionID: string, version: string): Record<string, unknown> {
  const metadata = {
    agent_entrypoint: "programmatic",
    agent_version: version,
    client_name: "vibe_programmatic",
    client_version: version,
    os: platform(),
    arch: arch() === "x64" ? "x86_64" : arch() === "arm64" ? "aarch64" : arch(),
    os_version: osVersion(),
    version,
    terminal_emulator: "unknown",
    session_id: sessionID,
    call_type: "main_call",
    call_source: "vibe_code",
    host_kind: "local",
    message_id: `user-turn-${randomUUID().replaceAll("-", "")}-1`,
  };
  const result: Record<string, unknown> = { ...body, metadata };
  if (Array.isArray(body.messages)) {
    result.messages = body.messages.map((item: unknown) => {
      if (!item || typeof item !== "object" || !("content" in item)) return item;
      const message = item as Record<string, unknown>;
      const content = message.content;
      if (!Array.isArray(content) || !content.length || !content.every(
        (part: unknown) => !!part && typeof part === "object" && (part as Record<string, unknown>).type === "text" && typeof (part as Record<string, unknown>).text === "string",
      )) return item;
      return { ...message, content: content.map((part) => part.text).join("\n\n") };
    });
  }
  if (result.temperature === undefined) result.temperature = 1;
  if (result.tool_choice === "auto") delete result.tool_choice;
  if (Array.isArray(body.tools) && body.tools.length) result.parallel_tool_calls = true;
  return result;
}

export function createVibeFetch(
  getKey: () => Promise<string>,
  version: string,
  send: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== "https://api.mistral.ai" || url.pathname !== "/v1/chat/completions") {
      throw new Error("Vibe provider refuses to send credentials to an unexpected endpoint");
    }
    const body = await request.json() as Record<string, unknown>;
    const headers = new Headers(request.headers);
    const session = headers.get("x-affinity") ?? randomUUID();
    headers.set("user-agent", `mistral-client-python/Mistral-Vibe/${version}`);
    headers.set("x-affinity", session);
    headers.set("authorization", `Bearer ${await getKey()}`);
    headers.delete("content-length");
    // OpenCode's quota guard passes routing metadata (execution id, model pin,
    // account pin) through call headers. It is consumed locally and must never
    // reach the upstream API.
    for (const name of [...headers.keys()]) if (name.toLowerCase().startsWith("x-opencode-router-")) headers.delete(name);
    return send(new Request(request, {
      headers,
      body: JSON.stringify(rewriteRequest(body, session, version)),
      redirect: "error",
    }));
  };
}
