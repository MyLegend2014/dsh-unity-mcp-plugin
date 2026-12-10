# Unity MCP status and reconnect

A DeepSeek Harness bundle that keeps a small status line under the chat composer showing the live
connection state of the **Unity MCP** server, and offers a **Reconnect** button only while that server
is unavailable. It also adds two conversation tools so the agent can read the same state and rebuild
the server on request.

## Where it appears

- **Composer dock** — one ambient row beneath the input box, after the shipped usage readings.
  Connected state is a muted green reading (`Unity MCP · 49 tools`); a failure turns the row amber or
  red and, when a restart could still help, reveals the **Reconnect** button.
- **Conversation tools** — `unity_mcp_status` and `unity_mcp_reconnect`, both zero-argument.

## How it works

The Unity server is owned by DSH's built-in `mcp-manager`; this bundle only observes and restarts it.

| Half | File | Responsibility |
|---|---|---|
| Host | [`index.js`](index.js) | Registers the two tools over `ctx.mcpManager` (`list`, `restart`). |
| Client | [`client.js`](client.js) | One page-wide store over the Host's `mcpManager.watch` stream, plus the dock strip. |

State is pushed, never polled: `mcpManager.watch` sends the full server list on subscription and again
after every status or entry change, and reopens itself across carrier generations. A single store is
mounted once in `apply` because the dock slot is session-scoped (several sessions render the strip)
while the Unity server is one process-wide instance.

### When the button appears

The status union means different things for recovery, so the button is shown only when the server is
unavailable **and** a restart could actually recover it.

| Status | Reading | Reconnect |
|---|---|---|
| `connected` | `Unity MCP · N tools` | no |
| `connecting` (first attempt) | `connecting…` | no |
| `connecting` (retry) | `connecting (retry N)` | yes |
| `reconnecting` | `reconnecting i/max` | yes |
| `closed` | `not connected` | yes |
| `failed` / `gave-up`, `reconnect-disabled`, `load` | reason-specific | yes |
| `failed` / `unclosed-generation`, `cleanup` | `restart DSH to recover` | **no** |
| `waiting-credentials` | `waiting for credentials` | no |
| `disabled` | `disabled` | no |
| no `unity` entry | `not configured` | no |

`unclosed-generation` and `cleanup` block replacement until the Host restarts, so offering a button
there would promise something `mcpManager.restart` refuses; `waiting-credentials` and `disabled` need
configuration rather than a restart. The tools follow the same table, so the UI and the agent never
disagree.

## Prerequisites

The `unity` server must already exist in the profile's `mcp-manager` configuration:

```yaml
- id: mcp-manager
  config:
    servers:
      unity:
        transport: streamable-http
        url: http://127.0.0.1:8080/mcp
        toolCallTimeoutMs: 120000
        reconnect:
          enabled: true
          initialDelayMs: 500
          maxDelayMs: 30000
          maxAttempts: 100000
```

This bundle deliberately registers no MCP client and no server name.

## Install

This is a local bundle: add it to a DSH profile with **Plugins → Add plugin**, pointing at this
directory, or with the plugin-manager `install_bundle` action. The profile then links the directory,
so later edits take effect without reinstalling.

The Host half activates immediately. The composer strip appears after the page reloads, because a
client entry added while the page is open is not injected into the already-loaded boot graph.

## Notes

- `reconnect.maxAttempts: 100000` means a closed Unity Editor leaves the server in `reconnecting` for
  a long time rather than reaching `gave-up`, which is why the retry state — not only the terminal
  failure — offers the button.
- Turning the bundle off hides the strip and removes both tools; the Unity connection is unaffected.
- `remote` and `remote.mcpManager` are both declared in the Client `inject`: the dynamic facade
  requires the exact name it is read through, and `ctx.remote` alone is not covered by
  `'remote.mcpManager'`.
