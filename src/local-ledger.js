/**
 * 本地账本：数据保存在本机 SQLite 文件中，不连接任何远程服务。
 *
 * 默认位置：$DSH_HOME/data/dsh-whale-ds-token-bank/ledger.sqlite
 * （DSH_HOME 未设置时为 ~/.dsh）。使用 Node 内置的 node:sqlite，无第三方依赖。
 *
 * 一张流水表加四张汇总表。每条流水在同一事务里
 * 同时累加到账户、按日、按小时、按模型汇总，页面读取时不做全表聚合。
 * 金额以「百万分之一」整数存储，避免浮点累加误差。
 */
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const TABLE_PREFIX = 'dsh_whale_ds_token_bank_'
const T = {
  usage: `${TABLE_PREFIX}token_usage`,
  account: `${TABLE_PREFIX}account`,
  daily: `${TABLE_PREFIX}daily_stat`,
  hourly: `${TABLE_PREFIX}hourly_stat`,
  model: `${TABLE_PREFIX}model_stat`,
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ${T.usage} (
  id            TEXT PRIMARY KEY,
  session_id    TEXT,
  model_name    TEXT,
  recorded_at   TEXT    NOT NULL,          -- ISO 8601（UTC）
  recorded_ms   INTEGER NOT NULL,          -- 毫秒时间戳，用于排序
  stat_day      TEXT    NOT NULL,          -- 本地日期 YYYY-MM-DD
  stat_hour     TEXT    NOT NULL,          -- 本地整点 YYYY-MM-DD HH
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens  INTEGER NOT NULL DEFAULT 0,
  whale_micro   INTEGER NOT NULL DEFAULT 0,
  usage_source  TEXT    NOT NULL DEFAULT 'provider'
);
CREATE INDEX IF NOT EXISTS ${T.usage}_ms ON ${T.usage}(recorded_ms);
CREATE INDEX IF NOT EXISTS ${T.usage}_session ON ${T.usage}(session_id);

CREATE TABLE IF NOT EXISTS ${T.account} (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  currency            TEXT    NOT NULL DEFAULT 'JY',
  total_input_tokens  INTEGER NOT NULL DEFAULT 0,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens        INTEGER NOT NULL DEFAULT 0,
  whale_micro         INTEGER NOT NULL DEFAULT 0,
  record_count        INTEGER NOT NULL DEFAULT 0,
  session_count       INTEGER NOT NULL DEFAULT 0,
  last_recorded_at    TEXT
);

CREATE TABLE IF NOT EXISTS ${T.daily} (
  stat_day      TEXT PRIMARY KEY,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens  INTEGER NOT NULL DEFAULT 0,
  whale_micro   INTEGER NOT NULL DEFAULT 0,
  record_count  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ${T.hourly} (
  stat_hour     TEXT PRIMARY KEY,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens  INTEGER NOT NULL DEFAULT 0,
  whale_micro   INTEGER NOT NULL DEFAULT 0,
  record_count  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ${T.model} (
  model_name    TEXT PRIMARY KEY,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens  INTEGER NOT NULL DEFAULT 0,
  whale_micro   INTEGER NOT NULL DEFAULT 0,
  record_count  INTEGER NOT NULL DEFAULT 0
);
`

/** 账本文件路径：配置的 dataDir 优先，否则放在 DSH 数据目录下。 */
export function resolveLedgerPath(dataDir) {
  const base = typeof dataDir === 'string' && dataDir.length > 0
    ? dataDir
    : path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'data', 'dsh-whale-ds-token-bank')
  return path.join(base, 'ledger.sqlite')
}

const pad = (n) => String(n).padStart(2, '0')
/** 本地日期 YYYY-MM-DD */
export function localDay(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
/** 本地整点 YYYY-MM-DD HH */
export function localHour(d) { return `${localDay(d)} ${pad(d.getHours())}` }

const toMicro = (amount) => Math.round(Number(amount) * 1e6)
const fromMicro = (micro) => (Number(micro) / 1e6).toFixed(6)

function makeRecord(input, settings) {
  const inputTokens = Math.max(0, Math.trunc(input.inputTokens ?? 0))
  const outputTokens = Math.max(0, Math.trunc(input.outputTokens ?? 0))
  const totalTokens = Math.max(0, Math.trunc(input.totalTokens ?? inputTokens + outputTokens))
  const whaleAmount = Number(
    (inputTokens / settings.inputTokensPerJY + outputTokens / settings.outputTokensPerJY).toFixed(6),
  )
  return {
    id: `wy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(),
    model: typeof input.model === 'string' ? input.model : null,
    sessionId: typeof input.sessionId === 'string' ? input.sessionId : null,
    inputTokens,
    outputTokens,
    totalTokens,
    whaleAmount,
    usageSource: input.usageSource === 'manual' ? 'manual' : input.usageSource === 'estimated' ? 'estimated' : 'provider',
  }
}

const statCols = (alias = '') => `${alias}input_tokens inputTokens, ${alias}output_tokens outputTokens,
  ${alias}total_tokens totalTokens, ${alias}whale_micro whaleMicro, ${alias}record_count records`

function withAmount(row) {
  const { whaleMicro, ...rest } = row
  return { ...rest, whaleAmount: fromMicro(whaleMicro) }
}

export function createLocalLedger(settings) {
  const file = resolveLedgerPath(settings.dataDir)
  let db

  async function getDb() {
    if (db !== undefined) return db
    const { DatabaseSync } = await import('node:sqlite')
    mkdirSync(path.dirname(file), { recursive: true })
    db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
    db.exec(SCHEMA)
    db.prepare(`INSERT OR IGNORE INTO ${T.account} (id, currency) VALUES (1, 'JY')`).run()
    return db
  }

  function tx(conn, fn) {
    conn.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      conn.exec('COMMIT')
      return out
    } catch (error) {
      try { conn.exec('ROLLBACK') } catch { /* ignore */ }
      throw error
    }
  }

  return {
    file,

    /** 写入一条流水，并在同一事务里累加到四张汇总表。 */
    async addUsage(input) {
      const record = makeRecord(input, settings)
      const conn = await getDb()
      const iso = record.timestamp.toISOString()
      const ms = record.timestamp.getTime()
      const day = localDay(record.timestamp)
      const hour = localHour(record.timestamp)
      const micro = toMicro(record.whaleAmount)
      const v = [record.inputTokens, record.outputTokens, record.totalTokens, micro]
      const upsert = (table, keyCol) => `INSERT INTO ${table} (${keyCol}, input_tokens, output_tokens, total_tokens, whale_micro, record_count)
        VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(${keyCol}) DO UPDATE SET
          input_tokens = input_tokens + excluded.input_tokens,
          output_tokens = output_tokens + excluded.output_tokens,
          total_tokens = total_tokens + excluded.total_tokens,
          whale_micro = whale_micro + excluded.whale_micro,
          record_count = record_count + 1`
      tx(conn, () => {
        const isNewSession = record.sessionId !== null
          && conn.prepare(`SELECT 1 FROM ${T.usage} WHERE session_id = ? LIMIT 1`).get(record.sessionId) === undefined
        conn.prepare(`INSERT INTO ${T.usage}
          (id, session_id, model_name, recorded_at, recorded_ms, stat_day, stat_hour, input_tokens, output_tokens, total_tokens, whale_micro, usage_source)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(record.id, record.sessionId, record.model, iso, ms, day, hour, ...v, record.usageSource)
        conn.prepare(`UPDATE ${T.account} SET
            total_input_tokens = total_input_tokens + ?,
            total_output_tokens = total_output_tokens + ?,
            total_tokens = total_tokens + ?,
            whale_micro = whale_micro + ?,
            record_count = record_count + 1,
            session_count = session_count + ?,
            last_recorded_at = ?
          WHERE id = 1`).run(...v, isNewSession ? 1 : 0, iso)
        conn.prepare(upsert(T.daily, 'stat_day')).run(day, ...v)
        conn.prepare(upsert(T.hourly, 'stat_hour')).run(hour, ...v)
        conn.prepare(upsert(T.model, 'model_name')).run(record.model ?? '(unknown)', ...v)
      })
      return { ...record, timestamp: iso }
    },

    /** 读账户汇总表。 */
    async summary() {
      const conn = await getDb()
      const row = conn.prepare(`SELECT total_input_tokens inputTokens, total_output_tokens outputTokens,
          total_tokens totalTokens, whale_micro whaleMicro, record_count recordCount,
          session_count sessionCount, last_recorded_at lastRecordedAt
        FROM ${T.account} WHERE id = 1`).get()
      if (row === undefined) return { inputTokens: 0, outputTokens: 0, totalTokens: 0, whaleAmount: fromMicro(0), recordCount: 0, sessionCount: 0, lastRecordedAt: null }
      return { ...withAmount({ ...row }), lastRecordedAt: row.lastRecordedAt ?? null }
    },

    /** 分页读流水（按时间倒序）。 */
    async recent(page = 1, pageSize = 10) {
      const conn = await getDb()
      const size = Math.max(1, Math.min(100, Math.trunc(pageSize) || 10))
      const p = Math.max(1, Math.trunc(page) || 1)
      const rows = conn.prepare(`SELECT id, recorded_at timestamp, model_name model, session_id sessionId,
          input_tokens inputTokens, output_tokens outputTokens, total_tokens totalTokens,
          whale_micro whaleMicro, usage_source usageSource
        FROM ${T.usage} ORDER BY recorded_ms DESC LIMIT ? OFFSET ?`).all(size, (p - 1) * size)
      const total = Number(conn.prepare(`SELECT COUNT(*) n FROM ${T.usage}`).get().n)
      return {
        page: p,
        pageSize: size,
        total,
        pageCount: Math.max(1, Math.ceil(total / size)),
        records: rows.map((r) => withAmount({ ...r })),
      }
    },

    /** 读按模型汇总表。 */
    async byModel() {
      const conn = await getDb()
      return conn.prepare(`SELECT model_name model, ${statCols()} FROM ${T.model} ORDER BY total_tokens DESC LIMIT 20`)
        .all().map((r) => withAmount({ ...r }))
    },

    /** 趋势：today 按小时 24 桶；week 本周一到周日 7 桶；month 本月每天；year 本年 12 个月。 */
    async trend(range = 'week') {
      const conn = await getDb()
      const now = new Date()
      const empty = { records: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, whaleAmount: fromMicro(0) }
      if (range === 'today') {
        const today = localDay(now)
        const rows = conn.prepare(`SELECT stat_hour hour, ${statCols()} FROM ${T.hourly} WHERE stat_hour >= ? AND stat_hour <= ?`)
          .all(`${today} 00`, `${today} 23`)
        const map = new Map(rows.map((r) => [String(r.hour).slice(11, 13), withAmount({ ...r })]))
        return Array.from({ length: 24 }, (_, hh) => {
          const k = pad(hh)
          const hit = map.get(k)
          return hit === undefined ? { hour: k, ...empty } : { ...hit, hour: k }
        })
      }
      if (range === 'year') {
        const y = now.getFullYear()
        const rows = conn.prepare(`SELECT substr(stat_day, 1, 7) month,
            SUM(input_tokens) inputTokens, SUM(output_tokens) outputTokens, SUM(total_tokens) totalTokens,
            SUM(whale_micro) whaleMicro, SUM(record_count) records
          FROM ${T.daily} WHERE stat_day >= ? AND stat_day <= ? GROUP BY substr(stat_day, 1, 7)`)
          .all(`${y}-01-01`, `${y}-12-31`)
        const map = new Map(rows.map((r) => [String(r.month), withAmount({ ...r })]))
        return Array.from({ length: 12 }, (_, i) => {
          const k = `${y}-${pad(i + 1)}`
          const hit = map.get(k)
          return hit === undefined ? { day: k, ...empty } : { ...hit, day: k }
        })
      }
      let days
      if (range === 'week') {
        const dow = now.getDay() === 0 ? 7 : now.getDay()
        const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (dow - 1))
        days = Array.from({ length: 7 }, (_, i) => localDay(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)))
      } else {
        const n = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
        days = Array.from({ length: n }, (_, i) => localDay(new Date(now.getFullYear(), now.getMonth(), i + 1)))
      }
      const rows = conn.prepare(`SELECT stat_day day, ${statCols()} FROM ${T.daily} WHERE stat_day >= ? AND stat_day <= ?`)
        .all(days[0], days[days.length - 1])
      const map = new Map(rows.map((r) => [String(r.day), withAmount({ ...r })]))
      return days.map((d) => map.get(d) ?? { day: d, ...empty })
    },

    /** 今天（本地日期）的汇总，不随趋势维度变化。 */
    async today() {
      const conn = await getDb()
      const row = conn.prepare(`SELECT ${statCols()} FROM ${T.daily} WHERE stat_day = ?`).get(localDay(new Date()))
      return row === undefined
        ? { records: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, whaleAmount: fromMicro(0) }
        : withAmount({ ...row })
    },

    async close() {
      if (db !== undefined) { try { db.close() } catch { /* ignore */ } db = undefined }
    },
  }
}
