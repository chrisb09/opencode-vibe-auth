import { createHash } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createMistral } from "@ai-sdk/mistral";
import { Integration, Model, Plugin, Provider, Rpc } from "@opencode/plugin";
import type { Context } from "@opencode/plugin/promise/plugin";
import { createVibeFetch } from "./request";

const execFile = promisify(execFileCallback);
const integrationID = Integration.ID.make("mistral-vibe");
const providerID = Provider.ID.make("mistral-vibe");
const sdkPackage = "@ai-sdk/mistral";
const baseURL = "https://api.mistral.ai/v1";

function affinity(session: string): string {
  const hash = createHash("sha256").update(session).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function installedVersion(): Promise<string> {
  try {
    const { stdout } = await execFile("vibe", ["--version"], { timeout: 5000 });
    const match = /^vibe\s+([\w.+-]+)\s*$/.exec(stdout);
    if (match) return match[1];
  } catch {}
  throw new Error("Vibe CLI not found; install Vibe before using this provider");
}

async function vibeKey(): Promise<string> {
  let python = process.env.VIBE_PYTHON;
  if (!python) {
    const launcher = await readFile(`${homedir()}/.local/bin/vibe`, "utf8");
    python = /^#!(\/[^\r\n]+)$/m.exec(launcher)?.[1];
  }
  if (!python) throw new Error("Cannot find Vibe's Python; set VIBE_PYTHON or connect a Vibe API key");
  const helper = fileURLToPath(new URL("./credential.py", import.meta.url));
  try {
    const { stdout } = await execFile(python, [helper], { timeout: 15000, maxBuffer: 16384 });
    const value: unknown = JSON.parse(stdout);
    if (value && typeof value === "object" && "key" in value && typeof value.key === "string" && value.key) return value.key;
  } catch {
    throw new Error("Could not resolve Vibe's API key; connect it via /connect (OIDC is not supported)");
  }
  throw new Error("Vibe did not return an API key");
}

/** Router-facing catalog facts for the models the model router dispatches to.
 * Variants map #low/#high/#max (and #none) selections onto @ai-sdk/mistral's
 * reasoningEffort, which the package sends as `reasoning_effort` in the body. */
interface RoutedModel {
  input: string[];
  output: number;
  variants: Array<{ id: string; settings: { reasoningEffort: string } }>;
}
const ROUTED: Record<string, RoutedModel> = {
  "deepseek-v4-1-flash-1017": {
    input: ["text"],
    output: 128_000,
    variants: [
      { id: "none", settings: { reasoningEffort: "none" } },
      { id: "low", settings: { reasoningEffort: "low" } },
      { id: "high", settings: { reasoningEffort: "high" } },
      { id: "max", settings: { reasoningEffort: "max" } },
    ],
  },
  "zai-glm-5-3": {
    input: ["text"],
    output: 131_072,
    variants: [
      { id: "low", settings: { reasoningEffort: "low" } },
      { id: "high", settings: { reasoningEffort: "high" } },
      { id: "max", settings: { reasoningEffort: "max" } },
    ],
  },
  "zai-glm-5-3-flash": {
    input: ["text", "image", "video", "pdf"],
    output: 131_072,
    variants: [
      { id: "low", settings: { reasoningEffort: "low" } },
      { id: "high", settings: { reasoningEffort: "high" } },
      { id: "max", settings: { reasoningEffort: "max" } },
    ],
  },
};

function modelInfo(id: string, name: string, context: number, vision = true): Model.Info {
  const modelID = Model.ID.make(id);
  const routed = ROUTED[id];
  return {
    ...Model.Info.default(providerID, modelID),
    name,
    package: `aisdk:${sdkPackage}`,
    capabilities: { tools: true, input: routed?.input ?? (vision ? ["text", "image"] : ["text"]), output: ["text"] },
    limit: { context, output: routed?.output ?? 8192 },
    ...(routed ? { variants: routed.variants } : {}),
    cost: [],
    status: "active",
    enabled: true,
    time: { released: 0 },
  } as unknown as Model.Info;
}

function displayName(id: string, label: unknown): string {
  const base = (typeof label === "string" && label ? label : id).replace(/(?:\s*\([^)]*\))+\s*$/, "").trim() || id;
  return `${base}${id.endsWith("-free") ? " Free" : ""} (Mistral Vibe)`;
}

async function vibeModels(): Promise<Model.Info[]> {
  const fallback = [
    modelInfo("mistral-large-4-0", "Mistral Large 4 (Mistral Vibe)", 1_048_576),
    modelInfo("mistral-vibe-cli-latest", "Mistral Medium 3.5 (Mistral Vibe)", 262_144),
  ];
  try {
    const root = process.env.VIBE_HOME || `${homedir()}/.vibe`;
    const data = JSON.parse(await readFile(`${root}/model_catalog_cache.json`, "utf8"));
    const entries = Object.values(data) as Array<{ stored_at_timestamp?: number; payload?: { models?: unknown[] } }>;
    const models = entries.sort((a, b) => (b.stored_at_timestamp ?? 0) - (a.stored_at_timestamp ?? 0))[0]?.payload?.models;
    if (!Array.isArray(models)) return fallback;
    const result = models.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const model = item as Record<string, any>;
      if (typeof model.id !== "string" || !model.id || model.capabilities?.completion_chat !== true || model.capabilities?.function_calling !== true) return [];
      const context = typeof model.max_context_length === "number" && model.max_context_length > 0 ? model.max_context_length : 262_144;
      return [modelInfo(model.id, displayName(model.id, model.label), context, model.capabilities.vision === true)];
    });
    return result.length ? result : fallback;
  } catch {
    return fallback;
  }
}

/** Resolve the credential this provider actually authenticates with: a
 * connected key, else the locally logged-in Vibe CLI's key. Shared with
 * other local plugins so the model router can bind its quota account to
 * the same identity without a manual /connect step. */
const rpc = Rpc.define({
  id: "mistral-vibe",
  methods: {
    key: { input: { type: "object", additionalProperties: false }, output: { type: "string" } },
  },
  events: {},
});

async function resolveKey(ctx: Context): Promise<string> {
  const connection = await ctx.integration.connection.active(integrationID);
  const credential = connection && await ctx.integration.connection.resolve(connection);
  if (credential?.type === "key" && credential.key) return credential.key;
  return vibeKey();
}

export default Plugin.define({
  id: "mistral-vibe",
  async setup(ctx) {
    const version = await installedVersion();
    const models = await vibeModels();
    await ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => {
        integration.id = integrationID;
        integration.name = "Mistral Vibe";
      });
      editor.method.update({ integrationID, method: { type: "key", label: "Vibe API key" } });
    });
    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Mistral Vibe",
          activation: "enabled",
          package: `aisdk:${sdkPackage}`,
          integrationID,
          settings: { baseURL },
        } as Provider.Info,
        models,
      });
    });
    await ctx.session.hook("model.request", (event) => {
      event.headers["x-affinity"] = affinity(event.sessionID);
    }, { providerID });
    await ctx.rpc.register(rpc, {
      key: async () => resolveKey(ctx),
    });
    await ctx.aisdk.hook("sdk", async (event) => {
      if (event.model.providerID !== providerID) return;
      event.sdk = createMistral({
        baseURL,
        apiKey: "vibe",
        fetch: createVibeFetch(() => resolveKey(ctx), version),
      });
    });
  },
});
