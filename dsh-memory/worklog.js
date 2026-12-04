/**
 * Automatic work recorder for the dsh-memory plugin.
 *
 * Observes the live session event feed and, when a turn that did real work ends,
 * writes one durable "work record" into the global memory store:
 *
 *   request  — what the user asked
 *   actions  — which tools ran and how often
 *   status   — success / failed / partial / ongoing
 *   outcome  — the result (what was achieved, or how it ended)
 *   cause    — why it failed or was interrupted
 *
 * Records live outside every workspace, so deleting a conversation or workspace
 * does not delete the knowledge of what happened.
 */

const MAX_REQUEST_CHARS = 600
const MAX_ACTIONS_CHARS = 500
const MAX_OUTCOME_CHARS = 500
const MAX_CAUSE_CHARS = 400
const MAX_ERROR_CHARS = 200
const MAX_TITLE_CHARS = 80

const STATUS_LABELS = Object.freeze({
  success: '成功',
  failed: '失败',
  partial: '部分成功',
  ongoing: '进行中',
})

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function oneLine(text, max) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function firstLine(text, max) {
  const line = String(text ?? '').split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function shortSessionId(sessionId) {
  return String(sessionId ?? '').replace(/^session-/, '').slice(0, 12).replace(/[^a-z0-9]/gi, '') || 'session'
}

/** Turn a turn-end reason into a record status. */
function deriveStatus(kind, state) {
  if (kind === 'error') return 'failed'
  if (kind === 'blocked') return 'failed'
  if (kind === 'aborted' || kind === 'interrupted' || kind === 'forked') return 'ongoing'
  if (kind === 'max-tokens') return 'partial'
  if (state.errors.length > 0) return 'failed'
  if (state.toolErrors.length > 0) return 'partial'
  return 'success'
}

function errorSummary(state) {
  const parts = []
  for (const error of state.errors) parts.push(error)
  for (const error of state.toolErrors) parts.push(error)
  return parts.filter(part => part !== '').slice(0, 3).join('；')
}

/** Compose the outcome + cause text of one record. */
function deriveOutcome(state, status) {
  const conclusion = oneLine(state.assistantText, MAX_OUTCOME_CHARS)
  const errors = errorSummary(state)
  if (status === 'success') {
    const actions = `${state.toolCalls.length} 次工具调用`
    return conclusion === ''
      ? `成功完成（${actions}）。`
      : `成功完成（${actions}）。结果：${conclusion}`
  }
  if (status === 'partial') {
    return conclusion === ''
      ? `部分完成：有步骤报错（${errors || '未知错误'}）。`
      : `部分完成：有步骤报错（${errors || '未知错误'}）。最后结论：${conclusion}`
  }
  if (status === 'ongoing') {
    return conclusion === ''
      ? '尚未完成：本轮被中断或仍在进行。'
      : `尚未完成：本轮被中断。当前结论：${conclusion}`
  }
  return conclusion === ''
    ? `未成功：${errors || '本轮以错误结束。'}`
    : `未成功：${errors || '本轮以错误结束。'}最后结论：${conclusion}`
}

function deriveCause(state, status, kind) {
  const errors = errorSummary(state)
  if (status === 'success') return ''
  if (status === 'ongoing') {
    const reason = kind === 'interrupted' ? '用户中断' : kind === 'forked' ? '会话被分支' : '用户中断'
    return errors === '' ? `本轮${reason}，没有得出结论。` : `${reason}；已有报错：${errors}`
  }
  const reason = kind === 'blocked' ? '任务被判定受阻' : kind === 'max-tokens' ? '输出达到长度上限' : '执行中出现错误'
  return oneLine(errors === '' ? reason : `${reason}：${errors}`, MAX_CAUSE_CHARS)
}

/** Compose the tool-action summary: names with counts. */
function deriveActions(state) {
  if (state.toolCalls.length === 0) return ''
  const counts = new Map()
  for (const call of state.toolCalls) counts.set(call.name, (counts.get(call.name) ?? 0) + 1)
  const ordered = [...counts.entries()].sort((left, right) => right[1] - left[1])
  const parts = ordered.slice(0, 8).map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
  return oneLine(parts.join('、'), MAX_ACTIONS_CHARS)
}

/** Build one work-record entry from the finished turn state. */
function buildRecord(state, session, kind) {
  const status = deriveStatus(kind, state)
  const label = STATUS_LABELS[status] ?? '结果未知'
  const request = state.requested.join('\n').trim()
  const outcome = oneLine(deriveOutcome(state, status), 400)
  const cause = oneLine(deriveCause(state, status, kind), 400)
  const actions = deriveActions(state)
  const sessionId = String(session?.id ?? '')
  const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
  const title = request === ''
    ? `工作记录：会话 ${shortSessionId(sessionId)} 第 ${state.turn} 轮`
    : `工作记录：${firstLine(request, MAX_TITLE_CHARS)}`
  const lines = []
  if (request !== '') lines.push(`请求：${oneLine(request, MAX_REQUEST_CHARS)}`)
  if (actions !== '') lines.push(`主要操作：${actions}`)
  if (outcome !== '') lines.push(`结果：${outcome}`)
  if (cause !== '') lines.push(`原因：${cause}`)
  lines.push(`会话：${sessionId} · 工作区：${cwd || '（未知）'} · 时间：${new Date().toISOString()}`)
  const content = lines.join('\n').slice(0, 2000)
  const tags = ['工作记录']
  if (cwd !== '') {
    const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    if (base) tags.push(base)
  }
  for (const name of new Set(state.toolCalls.map(call => call.name))) {
    if (tags.length >= 6) break
    tags.push(name)
  }
  return {
    id: `w-${shortSessionId(sessionId)}-${state.turn}`,
    title,
    summary: outcome.slice(0, 240),
    content,
    outcome: outcome.slice(0, 400),
    cause: cause.slice(0, 400),
    status,
    tags,
  }
}

/** One live-turn accumulator per session. */
function newState(session) {
  return {
    sessionId: String(session?.id ?? ''),
    turn: 0,
    startedAt: 0,
    requested: [],
    toolNames: new Map(),
    toolCalls: [],
    toolErrors: [],
    errors: [],
    assistantText: '',
  }
}

/** Observe live sessions and persist one work record per productive turn. */
export class WorkRecorder {
  /**
   * @param {{ store: import('./memory-store.js').MemoryStore, fallbackCwd?: string, warn?: (message: string) => void, enabled?: boolean }} options
   */
  constructor(options) {
    this.store = options.store
    this.fallbackCwd = typeof options.fallbackCwd === 'string' ? options.fallbackCwd : ''
    this.warn = options.warn ?? (() => {})
    this.enabled = options.enabled !== false
    /** @type {Map<string, ReturnType<typeof newState>>} */
    this.sessions = new Map()
  }

  /** Handle one live session event (fire-and-forget; never throws). */
  observe(session, event) {
    if (!this.enabled || !isRecord(event)) return
    try {
      const header = session?.header
      if (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0) return
      const state = this.stateFor(session)
      const data = isRecord(event.data) ? event.data : {}
      if (typeof data.turn === 'number' && data.turn > 0) state.turn = data.turn
      switch (event.type) {
        case 'turn/start':
          state.requested = []
          state.toolNames = new Map()
          state.toolCalls = []
          state.toolErrors = []
          state.errors = []
          state.assistantText = ''
          state.startedAt = Date.now()
          return
        case 'user/message': {
          if (data.source?.kind !== 'user') return
          const text = textOfContent(data.content)
          if (text !== '' && state.requested.length < 3) state.requested.push(text)
          return
        }
        case 'tool/call': {
          if (typeof data.name !== 'string') return
          const callId = typeof data.callId === 'string' ? data.callId : ''
          if (callId !== '') state.toolNames.set(callId, data.name)
          state.toolCalls.push({ name: data.name, arguments: typeof data.arguments === 'string' ? data.arguments : '' })
          return
        }
        case 'tool/result': {
          const message = isRecord(data.message) ? data.message : {}
          const callId = typeof message.toolCallId === 'string'
            ? message.toolCallId
            : typeof message.source?.callId === 'string' ? message.source.callId : ''
          const name = state.toolNames.get(callId) ?? 'tool'
          const failed = data.error !== undefined || message.isError === true
          if (failed) {
            const detail = oneLine(textOfContent(message.content), MAX_ERROR_CHARS)
            const code = typeof data.error?.code === 'string' ? `${data.error.code}: ` : ''
            state.toolErrors.push(`${name} 失败（${code}${detail || '无详情'}）`)
          }
          return
        }
        case 'assistant/message': {
          const text = textOfContent(isRecord(data.message) ? data.message.content : undefined)
          if (text !== '') state.assistantText = text
          return
        }
        case 'agent/error': {
          const error = isRecord(data.error) ? data.error : undefined
          const message = error?.message ?? (typeof data.error === 'string' ? data.error : String(data.error ?? ''))
          state.errors.push(oneLine(message, MAX_ERROR_CHARS))
          return
        }
        case 'turn/end': {
          const reason = isRecord(data.reason) ? data.reason : { kind: typeof data.reason === 'string' ? data.reason : 'completed' }
          void this.finish(session, state, reason.kind ?? 'completed')
          return
        }
        default:
          return
      }
    } catch (error) {
      this.warn(`work record observer failed: ${String(error)}`)
    }
  }

  stateFor(session) {
    const sessionId = String(session?.id ?? '')
    let state = this.sessions.get(sessionId)
    if (state === undefined) {
      state = newState(session)
      this.sessions.set(sessionId, state)
    }
    return state
  }

  /** Forget one live session's accumulator. */
  drop(session) {
    if (session === undefined || session === null) return
    this.sessions.delete(String(session.id ?? ''))
  }

  /** Persist the finished turn as a work record unless it did nothing worth remembering. */
  async finish(session, state, kind) {
    // A turn that started before the recorder was installed has no request text;
    // recording it would only produce noise.
    if (state.requested.length === 0) {
      this.resetTurn(state)
      return
    }
    const productive = state.toolCalls.length > 0
      || state.toolErrors.length > 0
      || state.errors.length > 0
      || state.assistantText.length >= 240
      || kind !== 'completed'
    if (!productive) {
      this.resetTurn(state)
      return
    }
    try {
      const record = buildRecord(state, session, kind)
      const cwd = typeof session?.header?.cwd === 'string' && session.header.cwd !== ''
        ? session.header.cwd
        : this.fallbackCwd
      await this.store.recordWork(this.store.dirFor(cwd), record)
    } catch (error) {
      this.warn(`work record could not be saved: ${String(error)}`)
    } finally {
      this.resetTurn(state)
    }
  }

  resetTurn(state) {
    state.requested = []
    state.toolNames = new Map()
    state.toolCalls = []
    state.toolErrors = []
    state.errors = []
    state.assistantText = ''
    state.startedAt = 0
  }
}
