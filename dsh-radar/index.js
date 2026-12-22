/**
 * index.js — Host half of the radar plugin.
 *
 * When a human prompt is claimed, the plugin first searches the user's
 * persistent memory (local, instant), then — unless a recall question is
 * already answered there — emits the compiled pulse to the web (search + page
 * fetch). Either corpus is encoded into ordered word codes and matched as a
 * code sequence, not as a bag of weighted terms. The final material is
 * injected as an extra system-prompt section during assembly — invisible in
 * Chat — and the trajectory stays in memory behind a read-only route for the
 * panel.
 *
 * Memory is read-only: the plugin never writes to the memory store, and the
 * web corpus is never persisted.
 */

import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { CALIBRATION, htmlToText, pageDocs, searchDocs, hostOf } from './kb.js'
import { buildInjection, buildTriggerNote, matchTrigger, resolveConfig, runRadar, skipReasonFor } from './radar-core.js'

export const name = 'dsh-radar'
/**
 * Retrieval needs the agent registry, the prompt assembly hook, and the web
 * provider — not a web server. Hosts without one (headless, SDK) still get
 * research; they simply have no trajectory panel.
 */
export const inject = ['agents', 'systemPrompt', 'web']

/** Prefix every browser-facing endpoint of this plugin lives under. */
const ROUTE = '/dsh-radar'
/** Trajectories kept in memory for the panel. */
const MAX_RUNS = 12
/** Unique prompt-section name and its order (after DSH's built-in sections). */
const RADAR_SECTION_NAME = 'context:dsh-radar'
const RADAR_SECTION_ORDER = 20000
/** Fetched pages cached across questions for this activation. */
const MAX_CACHE = 200

/** Harness-injected reminder envelopes appended to a human message. */
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gi

/** Human prompt text of one message; reminder envelopes are not part of the query. */
function textOf(message) {
  if (message === null || typeof message !== 'object') return ''
  if (!Array.isArray(message.content)) return ''
  const parts = []
  for (const block of message.content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      const text = block.text.replace(SYSTEM_REMINDER, '').trim()
      if (text !== '') parts.push(text)
    }
  }
  return parts.join('\n').trim()
}

/**
 * Whether one inbox message is a human prompt. Subagent settlements, schedule
 * deliveries, workflow notices and other internal messages carry their own
 * source kind; researching them would inject unrelated material into a turn
 * that never asked a question.
 */
function isHumanPrompt(message) {
  const source = message !== null && typeof message === 'object' ? message.source : undefined
  if (source === null || typeof source !== 'object') return true
  if (typeof source.kind !== 'string') return true
  return source.kind === 'user'
}

/** Write one JSON response. */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

/** PDF URLs are usually unreadable through the fetch provider; try them last. */
function pdfRank(url) {
  return /\.pdf(?:$|\?)/i.test(url) ? 1 : 0
}

/** Race one promise against a timeout and an optional abort signal. */
function withTimeout(promise, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal !== undefined && signal.aborted) {
      reject(new Error('aborted'))
      return
    }
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => finish(reject, new Error('aborted'))
    const timer = setTimeout(() => finish(reject, new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)
    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      value => finish(resolve, value),
      error => finish(reject, error),
    )
  })
}

/** A failed research run still produces a truthful miss trajectory. */
function failureRun(error) {
  const message = String(error?.message ?? error)
  return {
    status: 'miss',
    finalMax: 0,
    rawMax: 0,
    candidateCount: 0,
    stopReason: `研究过程出错：${message}`,
    stopCode: 'error',
    rounds: [],
    best: [],
    keywords: [],
    variants: [],
    initialCode: '',
    mode: 'web-lexical',
    degraded: true,
    durationMs: 0,
    sources: [],
    collection: { searches: 0, results: 0, fetched: 0, failed: 0, pages: 0, errors: [message] },
    index: { docs: 0, chars: 0, urls: 0, truncated: false },
  }
}

/**
 * Host plugin body.
 * @param {import('@deepseek-ai/cordis').Context} ctx owning Cordis context
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const state = {
    research: new Map(),
    runs: [],
    openRev: 0,
    openAt: 0,
  }
  const assemblers = new Map()
  const pageCache = new Map()
  let runCounter = 0

  // Persistent memory is read directly from the memory plugin's store: it is
  // local, instant, and searched before any network work.
  let memoryCache = { file: '', at: 0, mtime: 0, entries: [] }
  const memoryFile = () => {
    if (config.memory.dir !== '') return join(config.memory.dir, 'memory.jsonl')
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return join(home, 'memory', 'memory.jsonl')
  }
  /** Memory records, cached for 30 s or until the file changes. */
  const loadMemoryEntries = () => {
    if (!config.memory.enabled) return []
    const file = memoryFile()
    try {
      const stat = statSync(file)
      const fresh = memoryCache.file === file
        && memoryCache.mtime === stat.mtimeMs
        && Date.now() - memoryCache.at < 30_000
      if (fresh) return memoryCache.entries
      const entries = []
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const text = line.trim()
        if (text === '') continue
        try {
          const entry = JSON.parse(text)
          if (entry !== null && typeof entry === 'object' && typeof entry.id === 'string') entries.push(entry)
        } catch {
          // One malformed line must not hide the rest of the memory.
        }
      }
      memoryCache = { file, at: Date.now(), mtime: stat.mtimeMs, entries }
      return entries
    } catch (error) {
      if (memoryCache.file !== file) {
        memoryCache = { file, at: Date.now(), mtime: 0, entries: [] }
        warn(`memory store unavailable (${String(error?.message ?? error)})`)
      }
      return memoryCache.entries
    }
  }

  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`dsh-radar: ${message}`)
    } catch {
      // Logging must never break a turn.
    }
  }

  /** Whether one live agent belongs to a subagent session. */
  const isSubagent = (agent) => {
    try {
      const sessions = ctx.get('sessions')
      const session = sessions?.get?.(agent?.id)
      const header = session?.header
      return Boolean(header && (header.origin === 'subagent' || header.parentSession !== undefined))
    } catch {
      return false
    }
  }

  /** Push one finished trajectory into the in-memory ring. */
  const pushRun = (run) => {
    state.runs.unshift(run)
    if (state.runs.length > MAX_RUNS) state.runs.length = MAX_RUNS
  }

  /** A cached fetched page, when still fresh. */
  const cachedPage = (url) => {
    const item = pageCache.get(url)
    if (item === undefined) return undefined
    if (config.web.cacheTtlMs <= 0 || Date.now() - item.at > config.web.cacheTtlMs) {
      pageCache.delete(url)
      return undefined
    }
    return item
  }

  /** Remember one fetched page, bounded. */
  const rememberPage = (url, page) => {
    pageCache.set(url, { at: Date.now(), title: page.title, text: page.text })
    if (pageCache.size > MAX_CACHE) {
      const oldest = pageCache.keys().next()
      if (!oldest.done) pageCache.delete(oldest.value)
    }
  }

  /** Why this prompt should not trigger research, or null to run it. */
  const skipFor = (text) => skipReasonFor(text, config)

  /**
   * Web collector used by one research run. It searches the current pulse,
   * fetches the most promising new pages in parallel, and turns snippets plus
   * page text into index documents.
   */
  const makeCollector = (signal, startedAt) => {
    let fetches = 0
    const cleanUrl = (value) => {
      try {
        const url = new URL(value)
        url.hash = ''
        return url.toString()
      } catch {
        return value
      }
    }
    return {
      async collect({ round, queries, knownUrls, budgetMs }) {
        const deadline = Math.min(startedAt + config.budgetMs, Date.now() + budgetMs)
        const stats = { searches: 0, results: 0, fetched: 0, failed: 0 }
        const errors = []
        const sources = new Map()
        const docs = []

        const searchQueries = Array.isArray(queries) ? queries.slice(0, 3) : []
        for (const query of searchQueries) {
          if (Date.now() > deadline || signal.aborted) break
          try {
            const result = await withTimeout(
              ctx.web.search({ query, maxResults: config.web.searchMaxResults }, signal),
              config.web.searchTimeoutMs,
              signal,
            )
            stats.searches += 1
            const list = Array.isArray(result?.sources) ? result.sources : []
            stats.results += list.length
            for (const source of list) {
              if (source === null || typeof source !== 'object') continue
              if (typeof source.url !== 'string' || source.url === '') continue
              const url = cleanUrl(source.url)
              if (!sources.has(url)) {
                sources.set(url, {
                  url,
                  title: typeof source.title === 'string' ? source.title.slice(0, 200) : '',
                  source: hostOf(url) || '联网搜索',
                  status: 'snippet',
                })
              }
            }
            const cleanedList = list.map(item =>
              item !== null && typeof item === 'object' && typeof item.url === 'string'
                ? { ...item, url: cleanUrl(item.url) }
                : item)
            if (config.web.includeSnippets) docs.push(...searchDocs({ query, sources: cleanedList, content: result?.content }))
          } catch (error) {
            stats.failed += 1
            errors.push(`搜索失败：${String(error?.message ?? error).slice(0, 200)}`)
          }
        }

        const wanted = [...sources.values()]
          .filter(source => /^https?:\/\//i.test(source.url) && !knownUrls.has(source.url))
          .sort((left, right) => pdfRank(left.url) - pdfRank(right.url))
        const roundLimit = round === 1 ? config.web.fetchRound1 : config.web.fetchLater
        const available = Math.max(0, Math.min(roundLimit, config.web.maxFetches - fetches))
        const targets = wanted.slice(0, available)
        const pages = await Promise.all(targets.map(async source => {
          const cached = cachedPage(source.url)
          if (cached !== undefined) return { source, page: cached }
          try {
            const fetched = await withTimeout(ctx.web.fetch({ url: source.url }, signal), config.web.fetchTimeoutMs, signal)
            const status = Number(fetched?.statusCode ?? 0)
            if (status < 200 || status >= 300) return { source, failure: `HTTP ${status}` }
            const body = fetched?.body
            const text = body?.kind === 'html' ? htmlToText(body.content) : String(body?.content ?? '')
            if (text.trim() === '') return { source, failure: 'empty body' }
            const page = { title: source.title, text }
            rememberPage(source.url, page)
            return { source, page }
          } catch (error) {
            return { source, failure: String(error?.message ?? error).slice(0, 160) }
          }
        }))

        for (const item of pages) {
          fetches += 1
          if (item.page !== undefined) {
            stats.fetched += 1
            item.source.status = 'fetched'
            docs.push(...pageDocs({
              url: item.source.url,
              title: item.source.title || item.page.title,
              text: item.page.text,
              chunkChars: config.web.chunkChars,
              maxPageChars: config.web.maxPageChars,
            }))
          } else {
            stats.failed += 1
            item.source.status = 'failed'
            errors.push(`${item.source.url}：${String(item.failure).slice(0, 120)}`)
          }
        }

        return { docs, sources: [...sources.values()], stats, errors }
      },
    }
  }

  /** Start one research run and resolve to the text to inject. */
  const startResearch = (agent, text, messageId) => {
    const controller = new AbortController()
    const entry = { messageId, query: text, controller, promise: null }
    entry.promise = (async () => {
      const startedAt = Date.now()
      let run
      try {
        run = await runRadar(text, makeCollector(controller.signal, startedAt), config, loadMemoryEntries())
      } catch (error) {
        warn(`research failed: ${String(error)}`)
        run = failureRun(error)
      }
      run.id = `run-${++runCounter}`
      run.query = text.length > 180 ? `${text.slice(0, 180)}…` : text
      run.at = Date.now()
      run.sessionId = agent.id
      run.subagent = isSubagent(agent)
      run.injection = buildInjection(run, config)
      run.injectedChars = run.injection.length
      // Subagent research serves its own prompt but the panel belongs to the
      // user's conversations, so it never enters the visible history ring.
      if (!run.subagent) pushRun(run)
      return run.injection
    })()
    return entry
  }

  /** Install the per-agent assembler that injects the research text. */
  const installAssembler = (agent) => {
    if (assemblers.has(agent)) return
    if (ctx.agents.get(agent.id) !== agent) return
    try {
      const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
        scope.on('system-prompt/assemble', async (assembly, _context, next) => {
          const base = await next()
          try {
            const entry = state.research.get(agent.id)
            if (entry === undefined || typeof entry.promise !== 'object') return base
            const text = await withTimeout(entry.promise, config.budgetMs + 5000, entry.controller?.signal)
            if (typeof text !== 'string' || text === '') return base
            // Assemble a complete AssembledSection: the prompt service persists each
            // section through the Session log, which requires a finite `order` and
            // losslessly JSON-serializable fields. Omitting `order` used to fail every
            // next turn with 'session event "system/message" carries non-JSON-serializable data'.
            const sections = Array.isArray(base.sections)
              ? base.sections.filter(section => section?.name !== RADAR_SECTION_NAME)
              : []
            const section = {
              name: RADAR_SECTION_NAME,
              order: RADAR_SECTION_ORDER,
              text: typeof text === 'string' ? text : String(text),
              // External page text can contain '{{...}}'; never treat it as a prompt variable.
              interpolate: false,
              complete: false,
            }
            return { ...base, sections: [...sections, section] }
          } catch {
            return base
          }
        })
      })
      assemblers.set(agent, fiber)
    } catch (error) {
      warn(`cannot install the research assembler: ${String(error)}`)
    }
  }

  /** Remove one agent's assembler and abort its research. */
  const removeAssembler = (agent) => {
    const fiber = assemblers.get(agent)
    assemblers.delete(agent)
    const entry = state.research.get(agent.id)
    state.research.delete(agent.id)
    try {
      entry?.controller?.abort()
    } catch {
      // Aborting is best-effort.
    }
    if (fiber === undefined) return
    try {
      const pending = fiber.dispose?.()
      if (pending !== null && typeof pending?.catch === 'function') pending.catch(() => {})
    } catch (error) {
      warn(`assembler cleanup failed: ${String(error)}`)
    }
  }

  /** Admit the prepared research into this turn's model context. */
  const handleClaimed = (payload) => {
    const agent = payload?.agent
    const message = payload?.message
    if (agent === undefined || message === undefined) return
    if (!isHumanPrompt(message)) return
    const text = textOf(message)
    if (text === '') return
    const previous = state.research.get(agent.id)
    try {
      previous?.controller?.abort()
    } catch {
      // Best-effort cancellation of the superseded run.
    }

    const subagent = isSubagent(agent)
    if (matchTrigger(text, config.triggerWords) !== undefined) {
      if (!subagent) {
        state.openRev += 1
        state.openAt = Date.now()
      }
      state.research.set(agent.id, {
        messageId: message.id,
        query: text,
        promise: Promise.resolve(subagent ? '' : buildTriggerNote(state.runs[0])),
      })
      return
    }

    if (!config.enabled || (!config.includeSubagents && subagent)) {
      state.research.set(agent.id, { messageId: message.id, query: text, promise: Promise.resolve('') })
      return
    }
    if (skipFor(text) !== null) {
      state.research.set(agent.id, { messageId: message.id, query: text, promise: Promise.resolve('') })
      return
    }
    state.research.set(agent.id, startResearch(agent, text, message.id))
  }

  // Read-only trajectory endpoints for the Client panel. Nothing is written to
  // disk, and the browser payload omits the model-facing injection text.
  const handler = async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'method not allowed' })
        return
      }
      if (url.pathname === `${ROUTE}/open`) {
        sendJson(response, 200, { rev: state.openRev, at: state.openAt })
        return
      }
      if (url.pathname === `${ROUTE}/state`) {
        sendJson(response, 200, {
          version: 1,
          enabled: config.enabled,
          mode: 'web-lexical',
          degraded: true,
          calibration: CALIBRATION,
          settings: {
            maxRounds: config.maxRounds,
            topK: config.topK,
            edgeCandidates: config.edgeCandidates,
            budgetMs: config.budgetMs,
            collectRounds: config.collectRounds,
            thresholdBase: config.thresholds.base,
            thresholdStep: config.thresholds.step,
            thresholdCap: config.thresholds.cap,
            thresholdHit: config.thresholds.hit,
            returnFloor: config.thresholds.returnFloor,
            fetchRound1: config.web.fetchRound1,
            searchMaxResults: config.web.searchMaxResults,
            memoryEnabled: config.memory.enabled,
            memoryMaxHits: config.memory.maxHits,
            memoryMinSim: config.memory.minSim,
            memorySkipWebAt: config.memory.skipWebAt,
          },
          open: { rev: state.openRev, at: state.openAt },
          runs: state.runs.slice(0, config.panelRuns).map(run => {
            const { injection, ...view } = run
            return view
          }),
        })
        return
      }
      sendJson(response, 404, { error: 'not found' })
    } catch (error) {
      warn(`trajectory route failed: ${String(error)}`)
      try {
        sendJson(response, 500, { error: 'internal' })
      } catch {
        // The response may already be closed.
      }
    }
  }
  // The trajectory route is installed only where a browser-facing web server
  // exists; it waits for that service instead of holding back the whole plugin.
  try {
    const routeFiber = ctx.inject?.(['webServer'], (scope) => {
      scope.effect(() => scope.webServer.register({ kind: 'prefix', path: ROUTE, handler }), 'radar: route')
    })
    if (routeFiber !== undefined && routeFiber !== null && typeof routeFiber.then === 'function') routeFiber.catch?.(() => {})
  } catch (error) {
    warn(`trajectory route unavailable: ${String(error)}`)
  }

  ctx.on('agent/inbox/claimed', handleClaimed)
  ctx.on('agent/created', ({ agent }) => installAssembler(agent))
  ctx.on('agent/disposed', ({ agent }) => removeAssembler(agent))

  // Agents that already exist when the plugin loads (install, HMR, update).
  for (const agent of ctx.agents.list()) installAssembler(agent)

  ctx.effect(() => () => {
    for (const agent of [...assemblers.keys()]) removeAssembler(agent)
    for (const entry of state.research.values()) {
      try {
        entry?.controller?.abort()
      } catch {
        // Best-effort cancellation.
      }
    }
    state.research.clear()
    pageCache.clear()
  }, 'radar: teardown')
}
