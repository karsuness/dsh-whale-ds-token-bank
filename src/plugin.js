/**
 * dsh-whale-ds-token-bank — 自动采集 DSH Token 用量，保存在本机 SQLite 文件中。
 *
 * ## 数据来源（已在本机 app.asar 源码中逐行核对）
 * 监听 `ctx.on('session/event', (session, event) => ...)`，只处理
 * `event.type === 'assistant/message'`：这是唯一携带 provider usage 的 step 级终态事件。
 *   - dsh-session/src/types.ts：'assistant/message' 带 `usage?: TokenUsage`，
 *     注释明确 "there is no separate usage record"。
 *   - dsh-llm/src/types.ts：TokenUsage = { inputTokens, outputTokens, totalTokens?,
 *     cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }，且计数是 **互斥** 的
 *     —— inputTokens 只含未缓存输入，缓存命中另计。
 *
 * ## 为什么不用流式事件
 * `agent/assistant-stream` 是流式增量，同一 usage 会在多个 chunk 帧里反复出现，
 * 监听它必然重复计数。`turn/end` 不带 usage。`llm/stream` 是 waterfall 包装器，
 * 拿不到 sessionId。
 *
 * ## 去重
 * 每个 turn+step 只认最后一条 assistant/message（seenSlots）。
 * `llm/retry-started` 会清空该槽，使同一 step 的重试另计一次可计费用量。
 *
 * ## 服务依赖
 * inject 里必须写 `'sessions'`（复数，dsh-session 的服务名）。
 * 不存在名为 `session` 的服务，写错会让插件永久 pending。
 */
import { readFile } from 'node:fs/promises'
import { createLocalLedger } from './local-ledger.js'

const DEFAULT_CONFIG = Object.freeze({
  inputTokensPerJY: 1000000,
  outputTokensPerJY: 1000000,
  maxRecentRecords: 50,
  // 账本目录；留空时使用 $DSH_HOME/data/dsh-whale-ds-token-bank
  dataDir: '',
  captureMode: 'auto',
})

const ZERO = Object.freeze({ uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

function positiveNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
  return value
}

export function validateConfig(input) {
  const raw = input ?? {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return { issues: [{ message: 'config must be an object', path: [] }] }
  // 只取已知字段，旧版配置里的远程数据库字段会被忽略
  const value = Object.fromEntries(Object.keys(DEFAULT_CONFIG).map((k) => [k, raw[k] ?? DEFAULT_CONFIG[k]]))
  const issues = []
  for (const key of ['inputTokensPerJY', 'outputTokensPerJY']) {
    try { positiveNumber(value[key], key) } catch (error) { issues.push({ message: error.message, path: [key] }) }
  }
  if (!Number.isInteger(value.maxRecentRecords) || value.maxRecentRecords < 1 || value.maxRecentRecords > 500) {
    issues.push({ message: 'maxRecentRecords must be an integer from 1 to 500', path: ['maxRecentRecords'] })
  }
  if (!['auto', 'manual'].includes(value.captureMode)) {
    issues.push({ message: "captureMode must be 'auto' or 'manual'", path: ['captureMode'] })
  }
  if (typeof value.dataDir !== 'string') issues.push({ message: 'dataDir must be a string', path: ['dataDir'] })
  return issues.length ? { issues } : { value }
}

export const Config = { '~standard': { version: 1, vendor: 'dsh-whale-ds-token-bank', validate: validateConfig } }

/**
 * tools：注册 dsh-whale-ds-token-bank 查询工具。
 * sessionProjections：读取 DSH 内置的 tokenUsage 投影（dsh-token-meter 注册）。
 * 不声明 tokenMeter：本插件不调用它的 method，只要投影存在即可读。
 */
export const inject = ['tools', 'sessions']

/** 把 tokenUsage 累计桶换算成一次可入账的用量。 */
export function usageToBillable(totals) {
  const uncached = Math.max(0, Math.trunc(totals?.uncachedInputTokens ?? 0))
  const output = Math.max(0, Math.trunc(totals?.outputTokens ?? 0))
  const cacheRead = Math.max(0, Math.trunc(totals?.cacheReadTokens ?? 0))
  const cacheWrite = Math.max(0, Math.trunc(totals?.cacheWriteTokens ?? 0))
  // 缓存读写也是真实计费的输入侧 Token，计入输入总量。
  const inputTokens = uncached + cacheRead + cacheWrite
  return {
    inputTokens,
    outputTokens: output,
    totalTokens: inputTokens + output,
    breakdown: { uncached, cacheRead, cacheWrite, output },
  }
}

export function apply(ctx, config) {
  const settings = config ?? validateConfig({}).value

  const ledger = createLocalLedger(settings)

  let lastError

  /** 直接落库：一条 assistant/message 的 usage 对应一行记录。 */
  async function persist(event, session) {
    const usage = event.data.usage
    // TokenUsage 的计数是互斥的：inputTokens 只含未缓存输入。
    const billable = usageToBillable({
      uncachedInputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.cacheWriteTokens ?? 0,
    })
    if (billable.totalTokens === 0) return
    const source = event.data.message?.source
    await ledger.addUsage({
      inputTokens: billable.inputTokens,
      outputTokens: billable.outputTokens,
      totalTokens: billable.totalTokens,
      sessionId: String(session.id),
      model: typeof source?.model === 'string' ? source.model : undefined,
      usageSource: 'provider',
    })
    lastError = undefined
    stats.written += 1
  }

  const stats = { received: 0, written: 0, skipped: 0, errors: 0 }
  /** 同一 turn+step 只认最后一次；llm/retry-started 会清空该槽，使重试另计一次。 */
  const seenSlots = new Set()

  // ---- 自动采集：assistant/message 是唯一带 usage 的 step 级终态事件 ----
  if (settings.captureMode === 'auto') {
    ctx.effect(() => {
      const onSessionEvent = (session, event) => {
        stats.received += 1
        try {
          if (event.type === 'llm/retry-started') {
            seenSlots.delete(`${session.id}:${event.data.turn}:${event.data.step}`)
            return
          }
          if (event.type !== 'assistant/message') return
          if (event.data.usage === undefined) { stats.skipped += 1; return }
          const slot = `${session.id}:${event.data.turn}:${event.data.step}`
          if (seenSlots.has(slot)) { stats.skipped += 1; return }
          seenSlots.add(slot)
          void persist(event, session).catch((error) => {
            stats.errors += 1
            lastError = error?.message ?? String(error)
            ctx.logger?.warn?.(`[dsh-whale-ds-token-bank] persist failed: ${lastError}`)
          })
        } catch (error) {
          stats.errors += 1
          lastError = error?.message ?? String(error)
        }
      }
      ctx.on('session/event', onSessionEvent)
      return () => { seenSlots.clear() }
    }, 'dsh-whale-ds-token-bank:auto-capture')
  }

  // ---- 工具：查询 / 手动补录 / 采集状态 ----
  ctx.effect(() => {
    const unregister = ctx.tools.register({
      name: 'dsh-whale-ds-token-bank',
      description:
        'Inspect the local token ledger (SQLite on this machine). Tokens are captured automatically from the harness '
        + 'assistant/message usage; use action=summary for cumulative totals, action=recent for the latest rows, '
        + 'action=status for capture health, and action=record to write one manual entry when automatic capture is unavailable.',
      parameters: {
        action: { type: 'string', required: true, enum: ['summary', 'recent', 'status', 'record'] },
        inputTokens: { type: 'integer', description: 'Manual entry only: input-side tokens (uncached + cache).' },
        outputTokens: { type: 'integer', description: 'Manual entry only: output tokens.' },
        totalTokens: { type: 'integer', description: 'Manual entry only: total tokens; defaults to input + output.' },
        model: { type: 'string', description: 'Manual entry only: model name.' },
        sessionId: { type: 'string', description: 'Manual entry only: session identifier.' },
        page: { type: 'integer', description: 'action=recent only: 1-based page number.' },
        pageSize: { type: 'integer', description: 'action=recent only: rows per page, 1..100.' },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      isConcurrencySafe: () => true,
      async execute(args) {
        if (args.action === 'status') {
          return {
            currency: 'JY',
            captureMode: settings.captureMode,
            storage: 'local',
            ledgerFile: ledger.file,
            listener: typeof ctx.on === 'function',
            stats,
            routes: routeState,
            ...lastError === undefined ? {} : { lastError },
          }
        }
        if (args.action === 'record') {
          const record = await ledger.addUsage({ ...args, usageSource: 'manual' })
          return { currency: 'JY', record, summary: await ledger.summary() }
        }
        if (args.action === 'summary') return { currency: 'JY', ...(await ledger.summary()) }
        const page = Number.isInteger(args.page) && args.page > 0 ? args.page : 1
        const pageSize = Number.isInteger(args.pageSize) && args.pageSize > 0 ? args.pageSize : 20
        return { currency: 'JY', ...(await ledger.recent(page, pageSize)), summary: await ledger.summary() }
      },
    })
    return () => unregister()
  }, 'dsh-whale-ds-token-bank:tool')

  // ---- 页面数据接口：客户端插件通过同源 fetch 读取 ----
  const routeState = { registered: [], failed: [] }

  function buildStatus() {
    return {
      currency: 'JY',
      symbol: 'JY',
      captureMode: settings.captureMode,
      storage: 'local',
      rate: { inputTokensPerJY: settings.inputTokensPerJY, outputTokensPerJY: settings.outputTokensPerJY },
      stats,
      routes: routeState,
      ...lastError === undefined ? {} : { lastError },
    }
  }

  function registerRoute(connCtx, path, handler) {
    try {
      connCtx.connection.fetch.register({
        path,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            return new Response(JSON.stringify(await handler(request)), {
              status: 200,
              headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            })
          } catch (error) {
            return new Response(JSON.stringify({ error: error?.message ?? String(error) }), {
              status: 500,
              headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            })
          }
        },
      })
      routeState.registered.push(path)
      return () => {}
    } catch (error) {
      routeState.failed.push(`${path}: ${error?.message ?? error}`)
      lastError = `route ${path}: ${error?.message ?? error}`
      return () => {}
    }
  }

  // connection 服务在冷启动时可能晚于本插件就绪：用 ctx.inject 等它出现再注册，
  // 服务重载时这里会重新执行，注册随该上下文一起释放。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (connCtx) => {
      const connection = connCtx.connection
      routeState.registered.length = 0
      routeState.failed.length = 0
    registerRoute(connCtx, '/api/dsh-whale-ds-token-bank/overview', async (request) => {
      const url = new URL(request.url, 'http://dsh.invalid')
      const raw = url.searchParams.get('range') ?? 'week'
      const range = ['today', 'week', 'month', 'year'].includes(raw) ? raw : 'week'
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('pageSize') ?? '10')
      const [summary, records, models, trend, today] = await Promise.all([
        ledger.summary(), ledger.recent(page, pageSize), ledger.byModel(), ledger.trend(range), ledger.today(),
      ])
      return { status: buildStatus(), summary, records, models, trend, range, today }
    })
    registerRoute(connCtx, '/api/dsh-whale-ds-token-bank/status', async () => buildStatus())

    // 静态图片：只允许下面列出的固定文件，路径不接受用户输入。
    const ASSET_ROUTES = [
      ['/api/dsh-whale-ds-token-bank/note-art', 'dsh-whale-ds-token-bank-note.webp'],
      ['/api/dsh-whale-ds-token-bank/side-left', 'side-left.webp'],
      ['/api/dsh-whale-ds-token-bank/side-right', 'side-right.webp'],
    ]
    for (const [routePath, file] of ASSET_ROUTES) {
      try {
        connection.fetch.register({
          path: routePath,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () => {
            try {
              const bytes = await readFile(new URL(`../assets/${file}`, import.meta.url))
              return new Response(bytes, {
                status: 200,
                headers: { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' },
              })
            } catch (error) {
              return new Response(`asset unavailable: ${error?.message ?? error}`, {
                status: 404,
                headers: { 'content-type': 'text/plain; charset=utf-8' },
              })
            }
          },
        })
        routeState.registered.push(routePath)
      } catch (error) {
        routeState.failed.push(`${routePath}: ${error?.message ?? error}`)
      }
    }
    })
  } else {
    routeState.failed.push('ctx.inject unavailable')
  }

  ctx.effect(() => () => { void ledger.close() }, 'dsh-whale-ds-token-bank:dispose')
}