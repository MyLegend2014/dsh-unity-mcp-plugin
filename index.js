/**
 * Host half: contributes the Unity MCP server entry and exposes two tools over it.
 *
 * By default this plugin REGISTERS the `unity` server with `mcp-manager`
 * (`ctx.mcpManager.register`), so installing the bundle is the whole setup: no
 * profile edit, and the entry's lifetime is the plugin's. A deployment that
 * already owns a `unity` entry — a hand-written `config.servers.unity` — keeps
 * it, because registration refuses a name that is already configured; this half
 * detects that and falls back to observing the existing entry.
 *
 * Both tools are zero-argument, so the definitions are written directly instead
 * of through a schema DSL: the registry validates `output.schema` at
 * registration, and there is nothing to coerce on the way in.
 *
 * @module @local/dsh-unity-mcp-plugin
 */

/** Server key: also the `mcp__unity__*` tool namespace. */
const SERVER_NAME = 'unity'

export const name = 'dsh-unity-mcp-plugin'

/** Hard dependencies: the tool registry and the manager that owns the server. */
export const inject = ['tools', 'mcpManager']

/**
 * Deployment settings, all optional so an empty `config: {}` is valid.
 *
 * `register: false` turns this plugin back into a pure observer for a server the
 * profile already declares; `reconnect` overrides only the fields it names.
 *
 * Written as a Standard Schema rather than a schemastery object: a bundle
 * resolves its imports from the installation, but schemastery is not exported
 * to bundles, and Cordis only needs `~standard.validate` (a plugin without
 * `Config` receives its raw config unchanged).
 */
const DEFAULTS = {
  url: 'http://127.0.0.1:8080/mcp',
  register: true,
  toolCallTimeoutMs: 120_000,
  reconnect: {
    enabled: true,
    initialDelayMs: 500,
    maxDelayMs: 30_000,
    maxAttempts: 100_000,
  },
}

/** Read a positive integer, or fall back to a default. */
function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-unity-mcp-plugin',
    validate(input) {
      const raw = input !== null && typeof input === 'object' ? input : {}
      const reconnect = raw.reconnect !== null && typeof raw.reconnect === 'object' ? raw.reconnect : {}
      return {
        value: {
          url: typeof raw.url === 'string' && raw.url !== '' ? raw.url : DEFAULTS.url,
          register: raw.register !== false,
          toolCallTimeoutMs: positiveInt(raw.toolCallTimeoutMs, DEFAULTS.toolCallTimeoutMs),
          reconnect: {
            enabled: reconnect.enabled !== false,
            initialDelayMs: positiveInt(reconnect.initialDelayMs, DEFAULTS.reconnect.initialDelayMs),
            maxDelayMs: positiveInt(reconnect.maxDelayMs, DEFAULTS.reconnect.maxDelayMs),
            maxAttempts: positiveInt(reconnect.maxAttempts, DEFAULTS.reconnect.maxAttempts),
          },
        },
      }
    },
  },
}


/**
 * The canonical status mapping shared by the tools and (in copy) the dock strip.
 *
 * `McpManagedServerStatus` is a union whose members mean different things for
 * recovery, so this table is the one place that decides what is said about a
 * server and whether a restart could still help. `failed` reasons
 * `unclosed-generation` and `cleanup` block replacement outright — offering a
 * reconnect there would promise something the manager refuses.
 *
 * @param {object} [view] - one `McpManagedServerView`, or undefined when absent.
 * @returns {object} flat, JSON-safe description consumed by the tools.
 */
function describe(view) {
  if (view === undefined) {
    return {
      serverName: SERVER_NAME,
      configured: false,
      state: 'absent',
      summary: `No MCP server named "${SERVER_NAME}" is registered.`,
      detail: `This plugin normally registers it on load. Check that the plugin is enabled, or that`
        + ` config.register is not false; to own the entry yourself, add config.servers.${SERVER_NAME}`
        + ` with transport streamable-http and url ${DEFAULTS.url}.`,
      canReconnect: false,
    }
  }

  const { status, configured } = view
  const state = status.state
  const lastError = typeof status.lastError === 'string' ? status.lastError : undefined
  const base = { serverName: SERVER_NAME, configured }

  switch (state) {
    case 'connected':
      return {
        ...base,
        state,
        summary: `Connected with ${status.toolCount} tool${status.toolCount === 1 ? '' : 's'}.`,
        detail: `Unity MCP is connected; ${status.toolCount} tool(s) registered since ${new Date(status.connectedAt).toISOString()}.`,
        canReconnect: false,
        toolCount: status.toolCount,
      }

    case 'connecting':
      // attempt 0 is the first-ever attempt, not a recovery in progress.
      return {
        ...base,
        state,
        summary: status.attempt === 0 ? 'Connecting…' : `Connecting (retry ${status.attempt})…`,
        detail: status.attempt === 0
          ? 'The first connection attempt is in flight; wait for the handshake to finish.'
          : `A connection attempt is in flight after ${status.attempt} failed attempt(s).`,
        canReconnect: status.attempt > 0,
        attempt: status.attempt,
      }

    case 'reconnecting': {
      const waitMs = Math.max(0, status.nextRetryAtMs - Date.now())
      return {
        ...base,
        state,
        summary: `Reconnecting · attempt ${status.attempt}/${status.maxAttempts}`,
        detail: `The supervisor waits ${Math.ceil(waitMs / 1000)}s before the next attempt`
          + (lastError === undefined ? '.' : `; last error: ${lastError}`),
        canReconnect: true,
        attempt: status.attempt,
        maxAttempts: status.maxAttempts,
        nextRetryAtMs: status.nextRetryAtMs,
        ...lastError === undefined ? {} : { lastError },
      }
    }

    case 'closed':
      return {
        ...base,
        state,
        summary: 'Not connected.',
        detail: status.result.closeConfirmed
          ? 'The instance is closed and its transport cleanup is confirmed.'
          : 'The instance is closed but transport closure is unconfirmed.',
        canReconnect: true,
      }

    case 'waiting-credentials':
      return {
        ...base,
        state,
        summary: 'Waiting for credentials.',
        detail: `A \${credential:…} template in the entry has not resolved; restarting would not help. ${status.lastError}`,
        canReconnect: false,
        lastError: status.lastError,
      }

    case 'disabled':
      return {
        ...base,
        state,
        summary: 'Disabled in configuration.',
        detail: `The "${SERVER_NAME}" entry exists but is disabled; enable it in Settings or the profile patch.`,
        canReconnect: false,
      }

    case 'failed': {
      const reason = status.reason
      if (reason === 'gave-up') {
        return {
          ...base,
          state,
          reason,
          summary: 'Gave up reconnecting.',
          detail: 'The per-outage attempt budget is exhausted and the Unity tools were unregistered; a restart resets the budget.',
          canReconnect: true,
          ...lastError === undefined ? {} : { lastError },
        }
      }
      if (reason === 'reconnect-disabled') {
        return {
          ...base,
          state,
          reason,
          summary: 'Not connected (automatic reconnection is off).',
          detail: 'Reconnect is disabled for this entry, so the lost connection stayed down; a restart rebuilds the instance.',
          canReconnect: true,
          ...lastError === undefined ? {} : { lastError },
        }
      }
      if (reason === 'load') {
        return {
          ...base,
          state,
          reason,
          summary: 'The server instance failed to load.',
          detail: `mcp-manager could not mount the instance: ${status.lastError}`,
          canReconnect: true,
          lastError: status.lastError,
        }
      }
      // unclosed-generation and cleanup both block replacement until the Host restarts.
      const detail = reason === 'unclosed-generation'
        ? 'Transport closure or local cleanup is incomplete, so replacement is blocked. Restart DSH; a reconnect here would be refused.'
        : `Removal failed and the retained record clears only when the Host restarts${status.result.cleanupError === undefined ? '' : `: ${status.result.cleanupError}`}.`
      return {
        ...base,
        state,
        reason,
        summary: reason === 'unclosed-generation'
          ? 'Connection could not be closed; DSH restart required.'
          : 'Cleanup failed; DSH restart required.',
        detail,
        canReconnect: false,
      }
    }

    default:
      return {
        ...base,
        state: 'unknown',
        summary: `Unknown state ${JSON.stringify(state)}.`,
        detail: 'This DSH version reports a status this plugin does not recognise; update the plugin.',
        canReconnect: false,
      }
  }
}

/**
 * Read the configured server's view from the manager.
 * @param {object} manager - `ctx.mcpManager`.
 * @returns {object} the matching view, or undefined.
 */
function viewOf(manager) {
  return manager.list().find(view => view.name === SERVER_NAME)
}

/**
 * Flatten a description into the declared output schema's value.
 * @param {object} described - result of {@link describe}.
 * @returns {object} JSON-safe value with only the declared keys.
 */
function toValue(described) {
  const value = {}
  for (const key of [
    'serverName', 'configured', 'state', 'reason', 'summary', 'detail', 'canReconnect',
    'toolCount', 'attempt', 'maxAttempts', 'nextRetryAtMs', 'lastError',
  ]) {
    if (described[key] !== undefined) value[key] = described[key]
  }
  return value
}

/** Shared output schema of the status tool; every rejection of a reconnect is reported here. */
const STATUS_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  required: ['serverName', 'configured', 'state', 'summary', 'detail', 'canReconnect'],
  properties: {
    serverName: { type: 'string' },
    configured: { type: 'boolean' },
    state: { type: 'string' },
    reason: { type: 'string' },
    summary: { type: 'string' },
    detail: { type: 'string' },
    canReconnect: { type: 'boolean' },
    toolCount: { type: 'integer' },
    attempt: { type: 'integer' },
    maxAttempts: { type: 'integer' },
    nextRetryAtMs: { type: 'number' },
    lastError: { type: 'string' },
  },
}

/** Empty argument schema: both tools take no parameters. */
const NO_PARAMETERS = { type: 'object', properties: {} }

/** Renderer for {@link STATUS_OUTPUT}. */
function renderStatus(_args, value) {
  const detail = value.detail === '' ? '' : `\n${value.detail}`
  return [{ type: 'text', text: `${value.serverName}: ${value.summary}${detail}` }]
}

/**
 * Contribute the Unity server to `mcp-manager`, unless one already exists.
 *
 * Registration is what makes the bundle self-configuring, but it throws when
 * the name is taken — a deployment that hand-wrote `config.servers.unity` owns
 * that entry, and taking it over would fight the profile. A taken name is
 * therefore not an error: the existing entry is observed instead, which is the
 * same behaviour as `register: false`.
 *
 * @param ctx - context carrying `mcpManager`.
 * @param config - resolved plugin config.
 * @returns {string} one of `registered`, `already-configured`, `disabled`.
 */
function contributeServer(ctx, config) {
  if (!config.register) return 'disabled'
  if (ctx.mcpManager.list().some(view => view.name === SERVER_NAME && view.configured)) {
    return 'already-configured'
  }
  try {
    ctx.mcpManager.register(SERVER_NAME, {
      transport: 'streamable-http',
      url: config.url,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
      reconnect: config.reconnect,
    })
    return 'registered'
  } catch (error) {
    // Lost a race with a concurrent writer, or the entry is momentarily
    // unresolvable: keep observing rather than failing the whole plugin.
    console.warn('[unity-mcp-status] could not register the unity server:', error)
    return 'already-configured'
  }
}

/**
 * Register both tools on the tool registry and contribute the server.
 * @param {object} ctx - registrant context carrying `tools` and `mcpManager`.
 * @param {object} config - resolved plugin config.
 * @returns {void}
 */
export function apply(ctx, config) {
  contributeServer(ctx, config)

  ctx.tools.register({
    name: 'unity_mcp_status',
    description: 'Report the live connection state of the mcp-manager-managed Unity MCP server, '
      + 'including whether a reconnect could still recover it.',
    parameters: NO_PARAMETERS,
    output: { schema: STATUS_OUTPUT, render: renderStatus },
    async execute() {
      return toValue(describe(viewOf(ctx.mcpManager)))
    },
    presentCall: () => ({ card: 'generic', title: 'Unity MCP status', kind: 'other' }),
  })

  ctx.tools.register({
    name: 'unity_mcp_reconnect',
    description: 'Rebuild the Unity MCP server through mcp-manager, resetting its reconnect budget. '
      + 'Recovers a server that gave up or whose connection is down; refused '
      + 'when cleanup is incomplete and only a DSH restart can replace it.',
    parameters: NO_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['restarted', 'state', 'summary'],
        properties: {
          restarted: { type: 'boolean' },
          state: { type: 'string' },
          summary: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute() {
      const before = describe(viewOf(ctx.mcpManager))
      if (!before.canReconnect) {
        return {
          restarted: false,
          state: before.state,
          summary: `Not restarted: ${before.summary} ${before.detail}`.trim(),
        }
      }
      try {
        await ctx.mcpManager.restart(SERVER_NAME)
      } catch (error) {
        return {
          restarted: false,
          state: before.state,
          summary: `Restart failed: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
      // `restart` settles once the old instance is disposed and a fresh one is
      // mounted; the handshake that follows is what decides the next state.
      const after = describe(viewOf(ctx.mcpManager))
      return {
        restarted: true,
        state: after.state,
        summary: `Rebuilt the "${SERVER_NAME}" instance with a fresh reconnect budget. State now: ${after.summary}`,
      }
    },
    presentCall: () => ({ card: 'generic', title: 'Reconnect Unity MCP', kind: 'other' }),
  })
}
