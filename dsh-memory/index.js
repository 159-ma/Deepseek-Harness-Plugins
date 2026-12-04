/**
 * dsh-memory — persistent, file-backed key memory for DeepSeek Harness.
 *
 * - Inject a compact index of key facts and recent work records into the system
 *   prompt of every conversation, so a new conversation starts knowing what was
 *   remembered and what happened before.
 * - Register `memory_save`, `memory_search`, `memory_read`, `memory_forget` and
 *   `memory_import`.
 * - Record one durable work record per productive turn automatically: what was
 *   asked, what was done, whether it succeeded, how, and why it failed.
 *
 * Where the data lives: a global folder outside every workspace (default
 * `<DSH_HOME>/memory`, i.e. `~/.dsh/memory`), so deleting a conversation or a
 * workspace does not delete it. `memory.jsonl` is the plain-text source of truth
 * and `MEMORY.md` the regenerated human-readable view.
 */

import os from 'node:os'
import path from 'node:path'
import { stat } from 'node:fs/promises'
import { MemoryStore, KINDS, STATUSES, fullView } from './memory-store.js'
import { WorkRecorder } from './worklog.js'
import { buildDigest, loadConversationFile, loadDshSessionHistory } from './importers.js'

export const name = 'dsh-memory'

/** Services this plugin needs; without them it stays inactive. */
export const inject = ['agents', 'tools', 'workingDirectory']

const SECTION_NAME = 'context:dsh-memory'
/** Prompt section position: after session-query guidance, before goal guidance. */
const SECTION_ORDER = 2340

/** Successful values are always JSON objects; the executor validates them. */
const OUTPUT_SCHEMA = { type: 'object' }

const SAVE_DESCRIPTION =
  'Save or update one durable memory entry. Use it for information worth remembering across conversations: '
  + 'user preferences, decisions, constraints, names, project and environment facts — and for the outcome of '
  + 'work the user wants remembered (pass `status`, `outcome`, `cause`). Never store secrets, passwords, API '
  + 'keys, transient chat, or one-off task details. Saving an existing title updates that entry; pass `id` to '
  + 'update a specific entry.'

const SEARCH_DESCRIPTION =
  'Search the persistent memory. Pass the keywords the user used (Chinese or English); results are short '
  + 'entries with ids, including work records that say what was done, whether it succeeded, how, and why it '
  + 'failed. An empty query lists pinned and recent entries. Search before answering when the user mentions '
  + 'something that may already be remembered.'

const READ_DESCRIPTION =
  'Read one full persistent memory entry by the id (or unique id prefix) returned by memory_search '
  + 'or listed in the memory index. Work records include status, outcome and cause.'

const FORGET_DESCRIPTION =
  'Delete one persistent memory entry by the id (or unique id prefix). '
  + 'Use it for wrong, obsolete, or user-retracted facts.'

const IMPORT_DESCRIPTION =
  'Read chat history and return a bounded digest of its conversations, so past conversations can be synced into memory. '
  + 'Omit `path` to read this workspace\'s own earlier DSH sessions; or pass a DeepSeek website export ZIP '
  + '(deepseek_data-*.zip), a ChatGPT or Claude conversations.json export, a DSH session folder/file, or a plain '
  + 'text/Markdown transcript. Nothing is uploaded and no account or cookie is used. After calling it, extract only '
  + 'durable key facts and work outcomes from the digest, check memory_search for duplicates first, and save each '
  + 'fact with memory_save. Do not copy the digest itself into memory, and never save secrets or one-off task details.'

const SAVE_PARAMETERS = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: `Short, stable title; at most ${120} characters. Required unless updating by id.`,
    },
    summary: {
      type: 'string',
      description: 'One line (at most 240 characters) shown in the memory index and search results. Defaults to the first line of content.',
    },
    content: {
      type: 'string',
      description: 'The fact itself, at most 2000 characters. Defaults to the summary.',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Up to 12 short keywords that make the entry easier to find, such as project, person, or tool names.',
    },
    kind: {
      type: 'string',
      enum: [...KINDS],
      description: 'Category of the entry. Defaults to fact.',
    },
    pinned: {
      type: 'boolean',
      description: 'Pin the entry so it always appears first in the memory index. Use sparingly.',
    },
    status: {
      type: 'string',
      enum: [...STATUSES, ''],
      description: 'Outcome of the work this entry describes: success, failed, partial, ongoing, or empty for a plain fact.',
    },
    outcome: {
      type: 'string',
      description: 'What actually happened / what was achieved, at most 400 characters. Use it when recording the result of work.',
    },
    cause: {
      type: 'string',
      description: 'Why it failed or was interrupted, at most 400 characters. Leave empty when it succeeded.',
    },
    id: {
      type: 'string',
      description: 'Exact id of an existing entry to update. Omit to create or update by title.',
    },
  },
}

const SEARCH_PARAMETERS = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: 'Keywords to look for, ideally the user\'s own words. Omit or leave empty to list pinned and recent entries.',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Only return entries carrying all of these tags.',
    },
    kind: {
      type: 'string',
      enum: [...KINDS],
      description: 'Only return entries of this category.',
    },
    status: {
      type: 'string',
      enum: [...STATUSES],
      description: 'Only return records with this outcome, for example all failed work records.',
    },
    limit: {
      type: 'integer',
      description: 'Maximum entries to return, from 1 to 20. Defaults to 8.',
    },
  },
}

const READ_PARAMETERS = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description: 'Exact entry id, or a unique prefix of it.',
    },
  },
  required: ['id'],
}

const FORGET_PARAMETERS = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description: 'Exact entry id, or a unique prefix of it.',
    },
  },
  required: ['id'],
}

const IMPORT_PARAMETERS = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      description: 'A file or directory to read: DeepSeek export ZIP, ChatGPT/Claude conversations.json, DSH session folder or log, or plain text. Omit to read this workspace\'s own earlier DSH sessions.',
    },
    offset: {
      type: 'integer',
      description: 'Index of the first conversation to include, from 0. Pass the previous result\'s nextOffset to continue with older conversations.',
    },
    max_conversations: {
      type: 'integer',
      description: 'How many conversations to read this call, from 1 to 50. Defaults to 10.',
    },
    max_chars: {
      type: 'integer',
      description: 'Character budget of the returned digest, from 1000 to 20000. Defaults to 12000.',
    },
    include_current: {
      type: 'boolean',
      description: 'Include the current conversation when reading DSH session history. Defaults to false.',
    },
    scope: {
      type: 'string',
      enum: ['workspace', 'all'],
      description: 'Which DSH sessions to read: those of the current workspace (default), or every workspace including deleted ones.',
    },
    format: {
      type: 'string',
      enum: ['auto', 'dsh-sessions', 'deepseek-export', 'chatgpt', 'claude', 'text'],
      description: 'Source format. Defaults to auto-detection.',
    },
  },
}

function textBlock(text) {
  return [{ type: 'text', text }]
}

function present(title, rawInput) {
  return rawInput === undefined
    ? { card: 'generic', title, kind: 'other' }
    : { card: 'generic', title, kind: 'other', rawInput }
}

function renderSave(value) {
  const action = value.created ? 'Saved new memory' : 'Updated memory'
  const pruned = value.pruned > 0 ? `; pruned ${value.pruned} old entries` : ''
  const status = value.status === '' ? '' : `; status: ${value.status}`
  return textBlock(`${action} [${value.id}] ${value.title} (${value.total} total${status}${pruned})`)
}

function renderSearch(value) {
  if (value.returned === 0) {
    return textBlock(value.query === ''
      ? 'No memories saved yet.'
      : `No memory matched "${value.query}". Try fewer or shorter keywords, or an empty query to list entries.`)
  }
  const heading = value.query === ''
    ? `Pinned and recent memories (${value.returned} of ${value.total}):`
    : `Found ${value.returned} of ${value.total} memories for "${value.query}":`
  const lines = value.entries.map(entry => {
    const label = entry.statusLabel ? `[${entry.statusLabel}] ` : ''
    const summary = entry.summary === '' ? '' : ` — ${entry.summary}`
    const cause = entry.cause !== '' ? `（原因：${entry.cause}）` : ''
    const tags = entry.tags.length > 0 ? ` (${entry.tags.join(', ')})` : ''
    return `- [${entry.id}] ${label}${entry.title}${summary}${cause}${tags}`
  })
  return textBlock([heading, ...lines, 'Use memory_read with an id for the full entry.'].join('\n'))
}

function renderRead(value) {
  const meta = [`kind: ${value.kind}`, `updated: ${value.updatedAt}`]
  if (value.statusLabel) meta.push(`status: ${value.statusLabel}`)
  if (value.tags.length > 0) meta.push(`tags: ${value.tags.join(', ')}`)
  const parts = [`[${value.id}] ${value.title}`, `_${meta.join(' · ')}_`]
  if (value.summary !== '') parts.push('', value.summary)
  if (value.outcome !== '' && value.outcome !== value.summary) parts.push('', `结果：${value.outcome}`)
  if (value.cause !== '') parts.push('', `原因：${value.cause}`)
  if (value.content !== '' && value.content !== value.summary && value.content !== value.outcome) parts.push('', value.content)
  return textBlock(parts.join('\n'))
}

function renderForget(value) {
  return textBlock(`Forgot [${value.id}] ${value.title} (${value.total} memories remain).`)
}

function clampInt(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function isSessionLogName(name) {
  return /^session.*\.jsonl(\.zstd)?$/.test(name)
}

function renderImport(value) {
  const lines = [`Source: ${value.source} (format: ${value.format})`]
  const from = value.total === 0 ? 0 : value.offset + 1
  const to = value.total === 0 ? 0 : Math.min(value.offset + value.processed, value.total)
  lines.push(`Conversations: ${value.total} total, this call covers ${from}-${to}.${value.truncated ? ' The digest was truncated by the character budget.' : ''}`)
  if (value.skipped > 0) lines.push(`Skipped unreadable conversations: ${value.skipped}.`)
  lines.push('', '--- digest ---', value.digest, '--- end digest ---', '')
  lines.push('Extract only durable key facts from this digest (preferences, decisions, constraints, people, project and environment facts). Check memory_search for duplicates first, then save each fact with memory_save. Do not copy whole conversations into memory, and never save secrets, credentials, or one-off task details. Tell the user which entries you added or updated.')
  if (value.nextOffset < value.total) lines.push(`More conversations remain: call memory_import again with offset ${value.nextOffset} to continue.`)
  return textBlock(lines.join('\n'))
}

/** DSH home: the profile-independent folder that survives workspace deletion. */
function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

/** Validate tunable options with defaults that keep the folder and prompt small. */
function resolveOptions(config) {
  const source = typeof config === 'object' && config !== null ? config : {}
  return {
    directory: typeof source.directory === 'string' && source.directory.trim() !== ''
      ? source.directory.trim()
      : path.join(dshHome(), 'memory'),
    maxEntries: source.maxEntries,
    maxIndexEntries: source.maxIndexEntries,
    maxIndexChars: source.maxIndexChars,
    maxWorkIndexEntries: source.maxWorkIndexEntries,
    recordWork: source.recordWork !== false,
  }
}

/**
 * Register the memory tools, the automatic work recorder and the per-agent
 * memory prompt index.
 * @param {import('@deepseek-ai/cordis').Context} ctx owning plugin context
 * @param {{ directory?: string, maxEntries?: number, maxIndexEntries?: number, maxIndexChars?: number, maxWorkIndexEntries?: number, recordWork?: boolean }} [config]
 */
export function apply(ctx, config) {
  const options = resolveOptions(config)
  const store = new MemoryStore(options)

  /** @type {Map<object, { dispose?: () => unknown }>} */
  const fibers = new Map()

  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`dsh-memory: ${message}`)
    } catch {
      // Logging must never break memory or prompt assembly.
    }
  }

  const recorder = new WorkRecorder({
    store,
    fallbackCwd: ctx.workingDirectory.defaultDirectory,
    warn,
    enabled: options.recordWork,
  })
  ctx.on('session/event', (session, event) => recorder.observe(session, event))
  ctx.on('session/disposed', (session) => recorder.drop(session))

  /** Resolve the workspace directory of the agent executing one tool call. */
  const workspaceDirFor = async (exec) => {
    const agent = exec?.agent
    if (agent === undefined) throw new Error('memory tools require a live session agent')
    return ctx.workingDirectory.ensure(agent, exec.signal)
  }

  /** Resolve the memory folder of the agent executing one tool call, self-healing migration. */
  const memoryDirFor = async (exec) => {
    const cwd = await workspaceDirFor(exec)
    const dir = store.dirFor(cwd)
    try {
      await store.prepare(dir, cwd)
    } catch (error) {
      warn(`cannot prepare the memory folder (${String(error)})`)
    }
    return dir
  }

  const tools = [
    {
      name: 'memory_save',
      description: SAVE_DESCRIPTION,
      parameters: SAVE_PARAMETERS,
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderSave(value) },
      presentCall: args => present('Save memory', typeof args?.title === 'string' ? args.title : undefined),
      async execute(args, exec) {
        const dir = await memoryDirFor(exec)
        const result = await store.save(dir, args)
        return {
          id: result.entry.id,
          title: result.entry.title,
          created: result.created,
          status: result.entry.status,
          pruned: result.pruned,
          total: result.total,
        }
      },
    },
    {
      name: 'memory_search',
      description: SEARCH_DESCRIPTION,
      parameters: SEARCH_PARAMETERS,
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderSearch(value) },
      presentCall: args => present('Search memory', typeof args?.query === 'string' && args.query !== '' ? args.query : undefined),
      async execute(args, exec) {
        const dir = await memoryDirFor(exec)
        const result = await store.search(dir, args?.query, {
          tags: args?.tags,
          kind: args?.kind,
          status: args?.status,
          limit: args?.limit,
        })
        return {
          query: result.query,
          total: result.total,
          returned: result.entries.length,
          entries: result.entries,
        }
      },
    },
    {
      name: 'memory_read',
      description: READ_DESCRIPTION,
      parameters: READ_PARAMETERS,
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderRead(value) },
      presentCall: args => present('Read memory', typeof args?.id === 'string' ? args.id : undefined),
      async execute(args, exec) {
        const dir = await memoryDirFor(exec)
        const entry = await store.read(dir, args?.id)
        return fullView(entry)
      },
    },
    {
      name: 'memory_forget',
      description: FORGET_DESCRIPTION,
      parameters: FORGET_PARAMETERS,
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderForget(value) },
      presentCall: args => present('Forget memory', typeof args?.id === 'string' ? args.id : undefined),
      async execute(args, exec) {
        const dir = await memoryDirFor(exec)
        const result = await store.forget(dir, args?.id)
        return { id: result.entry.id, title: result.entry.title, total: result.total }
      },
    },
    {
      name: 'memory_import',
      description: IMPORT_DESCRIPTION,
      parameters: IMPORT_PARAMETERS,
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderImport(value) },
      presentCall: args => present(
        'Import chat history',
        typeof args?.path === 'string' ? path.basename(args.path) : undefined,
      ),
      async execute(args, exec) {
        const cwd = await workspaceDirFor(exec)
        const source = typeof args?.path === 'string' ? args.path.trim() : ''
        const offset = clampInt(args?.offset, 0, 0, 1_000_000)
        const max = clampInt(args?.max_conversations, 10, 1, 50)
        const format = typeof args?.format === 'string' ? args.format : 'auto'
        const includeCurrent = args?.include_current === true
        const allWorkspaces = args?.scope === 'all'
        const currentSessionId = typeof exec?.agent?.id === 'string' ? exec.agent.id : undefined
        let loaded
        if (source === '') {
          loaded = await loadDshSessionHistory({
            cwd: allWorkspaces ? undefined : cwd,
            offset,
            max,
            includeCurrent,
            currentSessionId,
          })
        } else {
          const fullPath = path.isAbsolute(source) ? source : path.join(cwd, source)
          const info = await stat(fullPath).catch(() => undefined)
          if (info === undefined) throw new Error(`找不到文件或目录：${fullPath}`)
          const sessionSource = info.isDirectory() || isSessionLogName(path.basename(fullPath))
          if (format === 'dsh-sessions' || sessionSource) {
            loaded = await loadDshSessionHistory({ root: fullPath, offset, max, includeCurrent, currentSessionId })
          } else {
            loaded = await loadConversationFile(fullPath, { offset, max, format })
          }
        }
        const digest = buildDigest(loaded.conversations, clampInt(args?.max_chars, 12000, 1000, 20000))
        const processed = digest.rendered
        const nextOffset = offset + processed
        return {
          format: loaded.format,
          source: source === '' ? '本工作区历史 DSH 会话' : source,
          total: loaded.total,
          offset,
          processed,
          nextOffset,
          truncated: digest.truncated,
          skipped: loaded.skipped.length,
          digestChars: digest.chars,
          digest: digest.digest,
        }
      },
    },
  ]

  for (const definition of tools) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  /**
   * Install the memory index section on one agent's own context, so it belongs
   * to that conversation only and disappears when the agent is disposed.
   */
  const installSection = async (agent, signal) => {
    if (fibers.has(agent)) return
    let cwd
    try {
      cwd = await ctx.workingDirectory.ensure(agent, signal)
    } catch (error) {
      warn(`cannot resolve the workspace directory (${String(error)}); using the default`)
      cwd = ctx.workingDirectory.defaultDirectory
    }
    const dir = store.dirFor(cwd)
    try {
      await store.prepare(dir, cwd)
    } catch (error) {
      warn(`cannot prepare the memory folder (${String(error)})`)
    }
    // When the session directory could not be confirmed, still try the deployment default
    // workspace for a legacy `.dsh-memory` folder so older entries are not lost.
    const fallbackWorkspace = ctx.workingDirectory.defaultDirectory
    if (typeof fallbackWorkspace === 'string' && fallbackWorkspace !== '' && fallbackWorkspace !== cwd) {
      try {
        await store.migrateWorkspaceFolder(dir, fallbackWorkspace)
      } catch (error) {
        warn(`cannot migrate the legacy memory folder (${String(error)})`)
      }
    }
    // The agent may have been disposed while the filesystem work above ran.
    if (ctx.agents.get(agent.id) !== agent || fibers.has(agent)) return
    const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
      scope.systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        // Rebuilt from the folder cache on each assembly; only a changed file is re-read.
        text: () => store.sectionText(dir),
      })
    })
    fibers.set(agent, fiber)
  }

  const disposeSection = (agent) => {
    const fiber = fibers.get(agent)
    if (fiber === undefined) return
    fibers.delete(agent)
    try {
      const pending = fiber.dispose?.()
      if (pending !== undefined && typeof pending.catch === 'function') {
        pending.catch(error => warn(`prompt cleanup failed: ${String(error)}`))
      }
    } catch (error) {
      warn(`prompt cleanup failed: ${String(error)}`)
    }
  }

  ctx.on('agent/created', async ({ agent, signal }) => {
    try {
      await installSection(agent, signal)
    } catch (error) {
      warn(`cannot install the memory index: ${String(error)}`)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => disposeSection(agent))

  // Agents that already exist when this plugin loads (for example after an update).
  for (const agent of ctx.agents.list()) {
    installSection(agent).catch(error => warn(`cannot install the memory index: ${String(error)}`))
  }

  ctx.effect(() => () => {
    for (const agent of [...fibers.keys()]) disposeSection(agent)
  })
}
