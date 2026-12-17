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

The server entry is owned by DSH's built-in `mcp-manager`; this bundle contributes it and then
observes and restarts it.

| Half | File | Responsibility |
|---|---|---|
| Host | [`index.js`](index.js) | Registers the `unity` server with `ctx.mcpManager`, and the two tools over it (`list`, `restart`). |
| Client | [`client.js`](client.js) | One page-wide store over the Host's `mcpManager.watch` stream, plus the dock strip. |

`mcpManager.watch` sends the full server list on subscription and again after every status or entry
change, and reopens itself across carrier generations. A streamable-http peer that vanishes silently
(Unity closed or crashed) produces no close event, so the watch stream can keep reporting `connected`.
To cover that gap, the client probes the server on an interval (`probeIntervalMs`, default 3s) and
shows a stale/not-connected state after consecutive probe failures. A single store is mounted once in
`apply` because the dock slot is session-scoped (several sessions render the strip) while the Unity
server is one process-wide instance.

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
| `failed` / `gave-up`, `reconnect-disabled`, `load` | `not connected` | yes |
| `failed` / `unclosed-generation`, `cleanup` | `restart DSH to recover` | **no** |
| `waiting-credentials` | `waiting for credentials` | no |
| `disabled` | `disabled` | no |
| no `unity` entry | `not configured` | no |

`unclosed-generation` and `cleanup` block replacement until the Host restarts, so offering a button
there would promise something `mcpManager.restart` refuses; `waiting-credentials` and `disabled` need
configuration rather than a restart. The tools follow the same table, so the UI and the agent never
disagree.

## Prerequisites

Only **MCP for Unity** itself: a running Unity Editor with the MCP bridge listening on
`http://127.0.0.1:8080/mcp`. No profile edit is needed — the plugin registers the `unity` server with
`mcp-manager` on load, and its lifetime is the plugin's.

If Unity listens elsewhere, override the endpoint in the plugin config:

```yaml
- id: unity-mcp-status
  config:
    url: http://127.0.0.1:9090/mcp
```

### If you already declare the server yourself

A deployment that hand-writes `mcp-manager`'s `config.servers.unity` keeps that entry: registration
refuses a name that is already configured, so the plugin detects it and only observes. To make that
intent explicit — and to stop the plugin trying at all — set:

```yaml
- id: unity-mcp-status
  config:
    register: false
```

The plugin still never creates an `mcp-client` row of its own; it either registers through the
manager or observes the entry the manager already has.

## Install

This is a local bundle: add it to a DSH profile with **Plugins → Add plugin**, pointing at this
directory, or with the plugin-manager `install_bundle` action. The profile then links the directory,
so later edits take effect without reinstalling.

The Host half activates immediately. The composer strip appears after the page reloads, because a
client entry added while the page is open is not injected into the already-loaded boot graph.

## Notes

- `reconnect.maxAttempts` defaults to `3`, so a closed Unity Editor reaches `gave-up` quickly and
  the status strip turns to `not connected` with a **Reconnect** button.
- `probeIntervalMs` defaults to `3000`; a `connected` view is marked stale after 3 consecutive
  failed probes, covering silent streamable-http disconnects.
- Turning the bundle off removes the server it registered, both tools, and the strip. An entry you
  declared yourself is left untouched.
- `remote` and `remote.mcpManager` are both declared in the Client `inject`: the dynamic facade
  requires the exact name it is read through, and `ctx.remote` alone is not covered by
  `'remote.mcpManager'`.
