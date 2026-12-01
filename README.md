# opencode-vibe-auth

An [OpenCode](https://opencode.ai) plugin that adds a **Mistral Vibe** provider.
It sends requests that look the way the [Vibe CLI](https://vibe.mistral.ai) sends
them, so your existing Vibe credentials keep working from OpenCode.

It is experimental and not an official Mistral project.

## How it works

- Registers a `mistral-vibe` provider in OpenCode, with the model list taken
  from Vibe's local model catalog cache.
- Finds an API key for you: a key connected in OpenCode via `/connect` wins;
  otherwise it asks the installed Vibe CLI (through a small local Python
  helper) for the key Vibe has already stored. The key only ever travels
  through a local process pipe and to `api.mistral.ai`.
- Wraps each request so headers, user agent and metadata resemble what Vibe
  sends. It refuses to send your key to any other endpoint.

It uses OpenCode's agent loop, tools and instructions — it does not run Vibe's
agent loop.

## Install

You need OpenCode V2 and a working Vibe CLI install (`vibe --version` must
succeed).

```sh
git clone https://github.com/chrisb09/opencode-vibe-auth.git
cd opencode-vibe-auth
npm install
```

Then add the cloned directory to the `plugins` array in your global or project
`opencode.json(c)`:

```jsonc
{
  "plugins": ["/path/to/opencode-vibe-auth"]
}
```

Merge it into your existing array; don't remove other plugins. Restart
OpenCode, open `/models`, and pick a model under **Mistral Vibe**.

Usually no key setup is needed. If Vibe's key can't be found (or you want a
different one), connect it with `/connect` → Mistral Vibe. If your Vibe
launcher is not at `~/.local/bin/vibe`, set `VIBE_PYTHON` to Vibe's Python
executable. Vibe's experimental OIDC login is not supported.

## Verify

```sh
npm run typecheck
bun test
```

## Caveats

- Captured request fields are approximated, and OpenCode's SDK, transport and
  system instructions differ from Vibe's. This is not a perfect impersonation;
  how the server classifies these calls is unknown.
- OpenCode's cost reporting is not a billing guarantee. Check Mistral's
  dashboard. Mistral's December 1, 2026 policy may classify these calls as API
  usage regardless of request format.
- Request metadata identifies calls as Vibe programmatic calls. That may not
  sit well with Mistral's policies — use at your own risk.
