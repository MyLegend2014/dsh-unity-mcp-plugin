/**
 * Browser half: one ambient strip under the composer showing the Unity MCP
 * connection, with a reconnect button that appears only while the server is
 * unavailable.
 *
 * The state source is the Host's own `mcpManager.watch` stream: it pushes the
 * full server list on subscription and again after every status or entry
 * change, and it reopens by itself across carrier generations. That is why
 * there is no timer here — polling would re-derive what the Host publishes.
 *
 * ONE store, mounted once in `apply`, rather than per-session state: the dock
 * slot has session scope, so several sessions mount this component, while the
 * Unity server is one process-wide instance whose state is identical for all of
 * them. Components read that shared snapshot through `useSyncExternalStore`.
 *
 * @module @local/dsh-unity-mcp-plugin/client
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-unity-mcp-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // Package-private RPC to our Host half, used to read the resolved probe
    // interval. Optional: the strip still works with the built-in default.
    let host = undefined
    try { host = require('host') } catch (error) { host = undefined }

    const NS = 'unityMcp'
    const SERVER = 'unity'
    const DOCK = 'conversation.composer.dock'
    const ENTRY_ID = 'unity-mcp-status'

    /** Copy for every locale shipped here; English terminates the fallback chain. */
    const DICTS = {
      en: {
        'state.connected': 'Unity MCP · {count} tools',
        'state.stale': 'Unity MCP · connection lost — reconnect',
        'tip.stale': ' The manager still reports connected, but a periodic probe could not reach Unity. It may have closed or crashed.',
        'state.connecting': 'Unity MCP · connecting…',
        'state.connectingRetry': 'Unity MCP · connecting (retry {attempt})',
        'state.reconnecting': 'Unity MCP · reconnecting {attempt}/{max}',
        'state.closed': 'Unity MCP · not connected',
        'state.credentials': 'Unity MCP · waiting for credentials',
        'state.disabled': 'Unity MCP · disabled',
        'state.gaveUp': 'Unity MCP · not connected',
        'state.reconnectDisabled': 'Unity MCP · not connected',
        'state.loadFailed': 'Unity MCP · failed to load',
        'state.unclosed': 'Unity MCP · restart DSH to recover',
        'state.cleanupFailed': 'Unity MCP · restart DSH to recover',
        'state.absent': 'Unity MCP · server not registered',
        'tip.absent': ' The plugin registers it on load; check that the plugin is enabled and config.register is true.',
        'state.unknown': 'Unity MCP · unknown state',
        'state.loading': 'Unity MCP · reading status…',
        'action.reconnect': 'Reconnect',
        'action.reconnecting': 'Reconnecting…',
        'action.unavailable': 'Unity MCP status is unavailable in this DSH build',
        'tip.retryIn': ' Next attempt in {seconds}s.',
        'tip.lastError': ' Last error: {message}',
        'tip.restartBlocked': ' A reconnect would be refused; restart DSH instead.',
        'tip.credentials': ' A ${credential:…} template has not resolved, so reconnecting would not help.',
        'tip.clickReconnect': ' Rebuild the server through mcp-manager.',
      },
      zh: {
        'state.connected': 'Unity MCP · {count} 个工具',
        'state.stale': 'Unity MCP · 连接已断开 — 点击重连',
        'tip.stale': ' 管理器仍显示已连接，但周期性探测无法联系到 Unity；它可能已关闭或崩溃。',
        'state.connecting': 'Unity MCP · 连接中…',
        'state.connectingRetry': 'Unity MCP · 连接中（第 {attempt} 次重试）',
        'state.reconnecting': 'Unity MCP · 重连中 {attempt}/{max}',
        'state.closed': 'Unity MCP · 未连接',
        'state.credentials': 'Unity MCP · 等待凭据',
        'state.disabled': 'Unity MCP · 已停用',
        'state.gaveUp': 'Unity MCP · 未连接',
        'state.reconnectDisabled': 'Unity MCP · 未连接',
        'state.loadFailed': 'Unity MCP · 加载失败',
        'state.unclosed': 'Unity MCP · 需重启 DSH 恢复',
        'state.cleanupFailed': 'Unity MCP · 需重启 DSH 恢复',
        'state.absent': 'Unity MCP · 服务器未注册',
        'tip.absent': ' 插件会在加载时注册；请确认插件已启用且 config.register 为 true。',
        'state.unknown': 'Unity MCP · 状态未知',
        'state.loading': 'Unity MCP · 读取状态…',
        'action.reconnect': '重连',
        'action.reconnecting': '重连中…',
        'action.unavailable': '当前 DSH 版本不提供 Unity MCP 状态',
        'tip.retryIn': ' {seconds} 秒后再次尝试。',
        'tip.lastError': ' 最近错误：{message}',
        'tip.restartBlocked': ' 此时重连会被拒绝，请重启 DSH。',
        'tip.credentials': ' ${credential:…} 模板未解析，重连无效。',
        'tip.clickReconnect': ' 通过 mcp-manager 重建该服务器。',
      },
    }

    /**
     * Classify one `McpManagedServerView` for display.
     *
     * `canReconnect` is this function's whole point: it is true only when the
     * server is unavailable AND `mcpManager.restart` could actually recover it.
     * The two terminal `failed` reasons (`unclosed-generation`, `cleanup`) block
     * replacement until the Host restarts, and `waiting-credentials` and
     * `disabled` need configuration rather than a restart — a button there would
     * be a promise the model also makes through `unity_mcp_reconnect`.
     *
     * @param {object} view - the manager's view, or undefined when absent.
     * @returns {object} tone, copy key and params, and whether to offer a restart.
     */
    function classify(view) {
      if (view === undefined) {
        return { tone: 'idle', copyKey: 'state.absent', params: {}, canReconnect: false, tailKey: 'tip.absent', tailParams: {} }
      }
      const status = view.status
      switch (status.state) {
        case 'connected':
          // A silent disconnect leaves the manager at `connected`. The store
          // overlays a failed probe as `probeStale`; treat it as lost so the
          // operator gets a Reconnect button instead of a false "all good".
          if (view.probeStale === true) {
            return { tone: 'error', copyKey: 'state.stale', params: {}, canReconnect: true, tailKey: 'tip.stale', tailParams: {} }
          }
          return { tone: 'ok', copyKey: 'state.connected', params: { count: status.toolCount }, canReconnect: false }

        case 'connecting':
          // attempt 0 is the first-ever attempt, not a recovery in progress.
          return status.attempt === 0
            ? { tone: 'busy', copyKey: 'state.connecting', params: {}, canReconnect: false }
            : { tone: 'busy', copyKey: 'state.connectingRetry', params: { attempt: status.attempt }, canReconnect: true }

        case 'reconnecting':
          return {
            tone: 'busy',
            copyKey: 'state.reconnecting',
            params: { attempt: status.attempt, max: status.maxAttempts },
            canReconnect: true,
            tipKey: 'tip.retryIn',
            tipParams: { seconds: Math.max(0, Math.ceil((status.nextRetryAtMs - Date.now()) / 1000)) },
            tailKey: 'tip.lastError',
            tailParams: { message: status.lastError },
          }

        case 'closed':
          return { tone: 'warn', copyKey: 'state.closed', params: {}, canReconnect: true }

        case 'waiting-credentials':
          return { tone: 'warn', copyKey: 'state.credentials', params: {}, canReconnect: false, tailKey: 'tip.credentials', tailParams: {} }

        case 'disabled':
          return { tone: 'idle', copyKey: 'state.disabled', params: {}, canReconnect: false }

        case 'failed':
          if (status.reason === 'gave-up' || status.reason === 'reconnect-disabled' || status.reason === 'load') {
            return {
              tone: 'error',
              copyKey: status.reason === 'gave-up'
                ? 'state.gaveUp'
                : status.reason === 'load' ? 'state.loadFailed' : 'state.reconnectDisabled',
              params: {},
              canReconnect: true,
              tailKey: typeof status.lastError === 'string' ? 'tip.lastError' : undefined,
              tailParams: { message: status.lastError },
            }
          }
          // unclosed-generation and cleanup both block replacement until the Host restarts.
          return {
            tone: 'error',
            copyKey: status.reason === 'unclosed-generation' ? 'state.unclosed' : 'state.cleanupFailed',
            params: {},
            canReconnect: false,
            tailKey: 'tip.restartBlocked',
            tailParams: {},
          }

        default:
          return { tone: 'idle', copyKey: 'state.unknown', params: {}, canReconnect: false }
      }
    }

    /** Theme tokens only: a renamed token degrades color, never rendering. */
    const CSS = [
      '.unityMcpStrip{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;',
      'min-width:0;max-width:100%;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm,6px);',
      'background:transparent;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);',
      'font-variant-numeric:tabular-nums;line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));',
      'white-space:nowrap;color:var(--dsw-alias-label-secondary,inherit)}',
      '.unityMcpDot{width:6px;height:6px;flex:none;border-radius:50%;background:currentColor;opacity:.9}',
      '.unityMcpStrip[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,inherit)}',
      '.unityMcpStrip[data-tone="busy"]{color:var(--dsw-alias-state-warn-primary,inherit)}',
      '.unityMcpStrip[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,inherit)}',
      '.unityMcpStrip[data-tone="error"]{color:var(--dsw-alias-state-error-primary,inherit)}',
      '.unityMcpStrip[data-tone="idle"]{color:var(--dsw-alias-state-idle-primary,var(--dsw-alias-label-secondary,inherit))}',
      '.unityMcpLabel{min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.unityMcpAction{display:inline-flex;align-items:center;box-sizing:border-box;margin-left:2px;',
      'padding:0 8px;height:18px;border:1px solid var(--dsw-alias-border-l1,currentColor);',
      'border-radius:var(--dsw-radius-sm,6px);background:transparent;',
      'color:var(--dsw-alias-brand-primary,currentColor);font:inherit;font-size:inherit;line-height:1;cursor:pointer}',
      '.unityMcpAction:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}',
      '.unityMcpAction:disabled{cursor:default;opacity:.55}',
    ].join('')

    /**
     * Mount the strip and its shared store once per page.
     * @param {object} ctx - Client Cordis context.
     * @returns {void}
     */
    function apply(ctx) {
      // A throwing apply leaves the dock with no entry at all — the failure is
      // silent from the page's point of view. Each optional step is therefore
      // isolated so a partial failure still yields a visible strip.
      const store = createStore(ctx)
      try {
        ctx.effect(() => ctx.locale.register(NS, DICTS), 'unity mcp: dictionaries')
      } catch (error) {
        console.error('[unity-mcp-status] dictionary registration failed:', error)
      }
      const t = ctx.locale.bind(NS)
      try {
        ctx.effect(() => store.start(), 'unity mcp: manager status stream')
      } catch (error) {
        console.error('[unity-mcp-status] status stream failed to start:', error)
        store.markUnavailable('effectThrew:' + (error && error.message))
      }

      /**
       * One strip. A session-scoped mount is the only place it renders, and it
       * keeps the last good state while the first snapshot is still in flight.
       */
      function UnityMcpStrip() {
        const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
        // `restart` settles before the handshake that decides the next state, so
        // the button must not re-enable against a stale snapshot.
        const [busy, setBusy] = React.useState(false)

        // Styles ride the component: this half owns no style-tag service, and
        // unmounting removes the sheet with the element.
        const sheet = h('style', { key: 'css' }, CSS)

        if (snapshot.unavailable) {
          return h(React.Fragment, null, sheet, h('span', {
            className: 'unityMcpStrip',
            'data-tone': 'idle',
            title: t('action.unavailable'),
          },
          h('span', { className: 'unityMcpDot', 'aria-hidden': true }),
          h('span', { className: 'unityMcpLabel' }, t('action.unavailable'))))
        }

        const described = snapshot.loaded
          ? classify(snapshot.stale && snapshot.view !== undefined
            ? { ...snapshot.view, probeStale: true }
            : snapshot.view)
          : { tone: 'idle', copyKey: 'state.loading', params: {}, canReconnect: false }

        let tip = t(described.copyKey, described.params)
        if (described.tipKey !== undefined) tip += t(described.tipKey, described.tipParams)
        if (described.tailKey !== undefined) tip += t(described.tailKey, described.tailParams)
        if (described.canReconnect) tip += t('tip.clickReconnect')

        const children = [
          h('span', { key: 'dot', className: 'unityMcpDot', 'aria-hidden': true }),
          // aria-live sits on the reading alone, so the button is not announced
          // as part of every status update.
          h('span', {
            key: 'label',
            className: 'unityMcpLabel',
            role: 'status',
            'aria-live': 'polite',
          }, t(described.copyKey, described.params)),
        ]

        // The button exists only while the server is unavailable AND a restart
        // could still recover it.
        if (described.canReconnect) {
          children.push(h('button', {
            key: 'action',
            type: 'button',
            className: 'unityMcpAction',
            disabled: busy,
            onClick: () => {
              if (busy) return
              setBusy(true)
              void store.reconnect().finally(() => { setBusy(false) })
            },
          }, busy ? t('action.reconnecting') : t('action.reconnect')))
        }

        return h(React.Fragment, null, sheet, h('span', {
          className: 'unityMcpStrip',
          'data-tone': described.tone,
          title: tip,
        }, children))
      }

      ctx.slots.inject(DOCK, () => ctx.slots.register({
        name: DOCK,
        id: ENTRY_ID,
        order: 20,
      }, UnityMcpStrip))

    }

    /**
     * The page's single source of Unity MCP status.
     * @param {object} ctx - Client context.
     * @returns {object} `{ subscribe, getSnapshot, start, reconnect }`.
     */
    function createStore(ctx) {
      // A silent streamable-http disconnect leaves the manager reporting
      // `connected` forever. `stale` is our own overlay, set when an active
      // probe fails while the stream still claims the server is up.
      let snapshot = { loaded: false, unavailable: false, view: undefined, stale: false }
      const listeners = new Set()

      const publish = (next) => {
        snapshot = next
        for (const listener of [...listeners]) {
          try { listener() } catch (error) { console.error('[unity-mcp-status] subscriber failed:', error) }
        }
      }

      const subscribe = (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }

      /** Cheap structural comparison of two server views. */
      const sameView = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)

      /** Number of consecutive failed probes before a `connected` view is marked stale. */
      const PROBE_FAIL_THRESHOLD = 3

      /**
       * Open the manager's stream and fold each full list into the snapshot,
       * plus a periodic probe that notices a peer vanishing without any SDK
       * close/error event. Each stream frame is the authority for the live
       * state; the probe only overlays `stale` when the stream says `connected`
       * but the server cannot actually be reached.
       * @returns {() => void} cleanup that disposes the stream and stops probing.
       */
      const start = () => {
        // `remote.mcpManager` is a declared inject dependency, so it is
        // present whenever this plugin is active; the guard rejects a
        // `ctx.get('remote').mcpManager` lookup instead.
        const remote = ctx.remote
        const manager = remote.mcpManager
        if (manager === undefined || typeof manager.watch !== 'function') {
          reason = 'noManager:' + (manager === undefined ? 'undef' : typeof manager.watch)
          publish({ loaded: true, unavailable: true, view: undefined, stale: false })
          return () => {}
        }

        const stream = remote.$stream({
          name: 'unity mcp status',
          open: signal => manager.watch(signal),
          ended: () => new Error('unity mcp status stream ended'),
          carrierFailed: () => { /* the supervisor reopens; keep the last state meanwhile */ },
        })

        // Probe budget from the Host config, delivered through our own Host
        // half. Defaults to 30s until the async config read resolves.
        let intervalMs = 3_000

        let probeInFlight = false
        let consecutiveFailures = 0
        let probeStopped = false

        /** Run one probe and fold its outcome into `stale`. */
        const runProbe = async () => {
          // The Remote namespace exposes the manager's probe as `probe`
          // (`@Remote('probe') probeFromClient`); its only explicit argument is
          // the server name, with the cancellation signal injected separately.
          if (probeStopped || probeInFlight || typeof manager.probe !== 'function') return
          const base = snapshot.view
          // Only a `connected` view can be falsely reassuring; a stream that
          // already reports connecting/closed/failed is authoritative.
          if (base === undefined || base.status?.state !== 'connected') return
          probeInFlight = true
          try {
            const result = await manager.probe(SERVER, signalForProbe())
            // The Remote call wraps the manager's result in its own
            // `{ ok: true, value: McpProbeResult }` envelope; the inner `ok` is
            // the actual probe outcome. Treating the outer ok as success would
            // hide every failed probe behind a successful RPC.
            const outcome = result !== null && typeof result === 'object' && 'value' in result
              ? result.value
              : result
            const ok = outcome?.ok === true
            if (ok) {
              consecutiveFailures = 0
              if (snapshot.stale) publish({ ...snapshot, stale: false })
            } else if (!probeStopped) {
              consecutiveFailures += 1
              // Require a short run of failures so one slow probe cannot flash
              // a false disconnect on an otherwise healthy connection.
              if (consecutiveFailures >= PROBE_FAIL_THRESHOLD && !snapshot.stale) {
                publish({ ...snapshot, stale: true })
              }
            }
          } catch (error) {
            // A probe that cannot even complete counts as a failure.
            if (!probeStopped) {
              consecutiveFailures += 1
              if (consecutiveFailures >= PROBE_FAIL_THRESHOLD && !snapshot.stale) {
                publish({ ...snapshot, stale: true })
              }
            }
          } finally {
            probeInFlight = false
          }
        }

        // A dedicated controller so disposal aborts any in-flight probe.
        const probeController = new AbortController()
        function signalForProbe() { return probeController.signal }

        void (async () => {
          try {
            for await (const frame of stream) {
              const list = Array.isArray(frame.value) ? frame.value : []
              const view = list.find(entry => entry.name === SERVER)
              if (!(snapshot.loaded && !snapshot.unavailable && sameView(snapshot.view, view))) {
                // A fresh status frame resets any probe-derived staleness: the
                // manager has spoken again, so trust it until probes disagree.
                consecutiveFailures = 0
                publish({ loaded: true, unavailable: false, view, stale: false })
              }
              frame.accept()
            }
          } catch (error) {
            // Losing the carrier is not losing the server: keep the last state.
            console.error('[unity-mcp-status] status stream stopped:', error)
            reason = 'streamStopped:' + (error && error.message)
            if (!snapshot.loaded) publish({ loaded: true, unavailable: true, view: undefined, stale: false })
          }
        })()

        let timer = setInterval(() => { void runProbe() }, intervalMs)

        // Read the resolved interval from the Host half; rebuild the timer if
        // it differs from the default. Never let this reject the strip's setup.
        if (host !== undefined && typeof host.call === 'function') {
          void host.call('config').then((cfg) => {
            const next = cfg && Number.isFinite(cfg.probeIntervalMs) && cfg.probeIntervalMs > 0
              ? cfg.probeIntervalMs : 3_000
            if (probeStopped || next === intervalMs) return
            clearInterval(timer)
            intervalMs = next
            timer = setInterval(() => { void runProbe() }, intervalMs)
          }).catch((error) => {
            console.error('[unity-mcp-status] could not read config:', error)
          })
        }

        return () => {
          probeStopped = true
          clearInterval(timer)
          probeController.abort()
          stream.dispose()
        }
      }

      /**
       * Rebuild the server through the manager. `restart` settles once the old
       * instance is disposed and a fresh one is mounted; the handshake that
       * follows arrives on the stream, so no re-read is needed here.
       * @returns {Promise<void>} settles after the attempt, successful or not.
       */
      const reconnect = async () => {
        const manager = ctx.remote.mcpManager
        if (manager === undefined || typeof manager.restart !== 'function') return
        try {
          const result = await manager.restart(SERVER)
          if (result !== undefined && result.ok === false) {
            console.error('[unity-mcp-status] restart was refused:', result.error)
          }
        } catch (error) {
          console.error('[unity-mcp-status] restart failed:', error)
        }
      }

      /** Publish the "no status namespace" notice when the stream cannot start. */
      let reason = 'none'
      const markUnavailable = (why) => {
        reason = why === undefined ? 'markUnavailable' : String(why)
        publish({ loaded: true, unavailable: true, view: undefined })
      }

      return { subscribe, getSnapshot: () => snapshot, start, reconnect, markUnavailable }
    }

    return {
      // `remote.mcpManager` must be DECLARED, not looked up: it is a Remote
      // namespace service, and the dynamic facade rejects `ctx.get('remote')`
      // followed by `.mcpManager` with "cannot get property remote.mcpManager
      // without inject". Declaring it also parks the package while the
      // namespace is unmounted instead of rendering a permanent notice.
      inject: ['slots', 'locale', 'remote', 'remote.mcpManager'],
      apply,
    }
  },
})
