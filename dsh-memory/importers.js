/**
 * Conversation-export readers for the dsh-memory plugin.
 *
 * Turns a chat export file into a bounded plain-text digest that the agent
 * distills into durable memory entries. Supported inputs:
 * - DeepSeek website export ZIP (`deepseek_data-*.zip`, export_format_version 3)
 * - ChatGPT export `conversations.json`
 * - Claude export `conversations.json`
 * - Plain text / Markdown / JSONL transcripts
 *
 * Everything is local: no network, no cookies, no login. The file is only read.
 */

import { readFile, stat } from 'node:fs/promises'
import { open, readdir } from 'node:fs/promises'
import { inflateRawSync, zstdDecompressSync, constants as zlibConstants } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'

/** Refuse files larger than this to keep Host memory bounded. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024
/** Refuse single ZIP entries larger than this. */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024
/** Per-message excerpt caps inside the digest. */
const LIMITS = { userChars: 700, assistantChars: 260, titleChars: 120 }

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function truncate(value, max) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return normalizeText(parts.join('\n'))
}

function formatDate(time) {
  if (!Number.isFinite(time) || time <= 0) return ''
  try {
    return new Date(time).toISOString().slice(0, 10)
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------------- */
/* Minimal ZIP reader (stored + deflated entries, no ZIP64)                   */
/* ------------------------------------------------------------------------- */

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

function findEndOfCentralDirectory(buffer) {
  const lowest = Math.max(0, buffer.length - 22 - 0xffff)
  for (let position = buffer.length - 22; position >= lowest; position -= 1) {
    if (buffer.readUInt32LE(position) === EOCD_SIGNATURE) return position
  }
  throw new Error('不是可读取的 ZIP 文件')
}

/** Read the central directory into a name → entry map. */
function readZipDirectory(buffer) {
  const end = findEndOfCentralDirectory(buffer)
  const count = buffer.readUInt16LE(end + 10)
  let offset = buffer.readUInt32LE(end + 16)
  const entries = new Map()
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('ZIP 中央目录已损坏')
    }
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const size = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength).replace(/\\/g, '/')
    if (size === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 格式的导出包，请在导出时选择较小的包')
    }
    entries.set(name, { name, method, compressedSize, size, localOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** Decompress one entry by name; undefined when absent. */
function readZipEntry(buffer, directory, name) {
  const entry = directory.get(name)
  if (entry === undefined) return undefined
  if (entry.size > MAX_ENTRY_BYTES) throw new Error(`压缩包条目 ${entry.name} 过大`)
  const local = entry.localOffset
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) {
    throw new Error(`ZIP 条目 ${entry.name} 已损坏`)
  }
  const nameLength = buffer.readUInt16LE(local + 26)
  const extraLength = buffer.readUInt16LE(local + 28)
  const start = local + 30 + nameLength + extraLength
  const data = buffer.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return Buffer.from(data)
  if (entry.method === 8) return inflateRawSync(data)
  throw new Error(`不支持的 ZIP 压缩方式：${entry.method}`)
}

function readZipJson(buffer, directory, name) {
  const bytes = readZipEntry(buffer, directory, name)
  if (bytes === undefined) return undefined
  return JSON.parse(bytes.toString('utf8'))
}

/* ------------------------------------------------------------------------- */
/* DeepSeek website export (ZIP)                                              */
/* ------------------------------------------------------------------------- */

function deepseekFragmentsText(fragments, wants) {
  if (!Array.isArray(fragments)) return ''
  const parts = []
  for (const fragment of fragments) {
    if (!isRecord(fragment)) continue
    if (!wants.has(fragment.type)) continue
    if (typeof fragment.content === 'string' && fragment.content.trim() !== '') parts.push(fragment.content)
  }
  return normalizeText(parts.join('\n'))
}

/** Pick the exported branch (mirrors the DSH importer) and keep readable turns. */
function convertDeepseekConversation(file, fallbackTitle) {
  const messages = Array.isArray(file?.messages) ? file.messages : []
  const byId = new Map()
  let newest
  for (const message of messages) {
    if (!isRecord(message) || typeof message.id !== 'number') continue
    byId.set(message.id, message)
    if (newest === undefined || message.id > newest.id) newest = message
  }
  const title = typeof file?.title === 'string' && file.title.trim() !== ''
    ? file.title.trim()
    : fallbackTitle
  if (newest === undefined) return { title, date: 0, messages: [] }
  const current = typeof file?.current_message_id === 'number' ? byId.get(file.current_message_id) : undefined
  const chain = []
  for (let message = current ?? newest, guard = 0; ; guard += 1) {
    if (guard > byId.size) throw new Error('消息父链存在环，跳过')
    chain.push(message)
    if (typeof message.parent_id !== 'number') break
    const parent = byId.get(message.parent_id)
    if (parent === undefined) break
    message = parent
  }
  chain.reverse()
  const turns = []
  for (const message of chain) {
    if (message.role === 'USER') {
      const text = deepseekFragmentsText(message.fragments, new Set(['REQUEST']))
      if (text !== '') turns.push({ role: 'user', text })
    } else if (message.role === 'ASSISTANT' && message.status !== 'CONTENT_FILTER') {
      const text = deepseekFragmentsText(message.fragments, new Set(['RESPONSE']))
      if (text !== '') turns.push({ role: 'assistant', text })
    }
  }
  return { title, date: timeOf(file?.inserted_at), messages: turns }
}

function extractDeepseekExport(buffer, options) {
  const directory = readZipDirectory(buffer)
  const index = readZipJson(buffer, directory, 'chat_session_index.json')
  let rows = Array.isArray(index)
    ? index.filter(row => isRecord(row) && typeof row.id === 'string' && row.id !== '')
    : []
  if (rows.length === 0) {
    rows = [...directory.keys()]
      .filter(name => /^chat_sessions\/[^/]+\.json$/.test(name))
      .map(name => ({ id: name.slice('chat_sessions/'.length, -'.json'.length) }))
  }
  rows = [...rows].sort((left, right) =>
    timeOf(right.updated_at) - timeOf(left.updated_at) || timeOf(right.inserted_at) - timeOf(left.inserted_at))
  const selected = rows.slice(options.offset, options.offset + options.max)
  const conversations = []
  const skipped = []
  for (const row of selected) {
    try {
      const file = readZipJson(buffer, directory, `chat_sessions/${row.id}.json`)
      if (!isRecord(file)) {
        skipped.push(`${row.id}: 缺少会话文件`)
        continue
      }
      conversations.push(convertDeepseekConversation(file, row.title ?? '（无标题）'))
    } catch (error) {
      skipped.push(`${row.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { format: 'deepseek-export', total: rows.length, conversations, skipped }
}

/* ------------------------------------------------------------------------- */
/* ChatGPT export (conversations.json)                                       */
/* ------------------------------------------------------------------------- */

function chatGptMessageText(content) {
  if (!isRecord(content)) return ''
  if (Array.isArray(content.parts)) {
    return normalizeText(content.parts.filter(part => typeof part === 'string').join('\n'))
  }
  if (typeof content.text === 'string') return normalizeText(content.text)
  return ''
}

function convertChatGptConversation(conversation) {
  const mapping = isRecord(conversation?.mapping) ? conversation.mapping : {}
  const nodes = []
  for (const [id, node] of Object.entries(mapping)) {
    if (isRecord(node)) nodes.push({ id, node })
  }
  const byId = new Map(nodes.map(item => [item.id, item.node]))
  const childrenOf = new Map()
  for (const { node } of nodes) {
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (typeof child === 'string') childrenOf.set(child, true)
      }
    }
  }
  const leaves = nodes.filter(({ id }) => !childrenOf.has(id) && isRecord(byId.get(id)?.message))
  let start
  if (typeof conversation?.current_node === 'string' && byId.has(conversation.current_node)) {
    start = byId.get(conversation.current_node)
  } else if (leaves.length > 0) {
    leaves.sort((left, right) =>
      timeOf(right.node.message?.create_time) - timeOf(left.node.message?.create_time))
    start = leaves[0].node
  }
  const chain = []
  for (let node = start, guard = 0; node !== undefined; guard += 1) {
    if (guard > byId.size) break
    chain.push(node)
    node = typeof node.parent === 'string' ? byId.get(node.parent) : undefined
  }
  chain.reverse()
  const turns = []
  for (const node of chain) {
    const message = node?.message
    if (!isRecord(message)) continue
    const role = message.author?.role
    const text = chatGptMessageText(message.content)
    if (text === '') continue
    if (role === 'user') turns.push({ role: 'user', text })
    else if (role === 'assistant') turns.push({ role: 'assistant', text })
  }
  const title = typeof conversation?.title === 'string' && conversation.title.trim() !== ''
    ? conversation.title.trim()
    : '（无标题）'
  return { title, date: timeOf(conversation?.create_time) * 1000, messages: turns }
}

function extractChatGptExport(list, options) {
  const rows = list.filter(isRecord)
  rows.sort((left, right) =>
    timeOf(right.update_time) - timeOf(left.update_time) || timeOf(right.create_time) - timeOf(left.create_time))
  const selected = rows.slice(options.offset, options.offset + options.max)
  const conversations = []
  const skipped = []
  for (const item of selected) {
    try {
      const conversation = convertChatGptConversation(item)
      if (conversation.messages.length > 0) conversations.push(conversation)
      else skipped.push(`${conversation.title}: 没有可读文本`)
    } catch (error) {
      skipped.push(String(error))
    }
  }
  return { format: 'chatgpt-export', total: rows.length, conversations, skipped }
}

/* ------------------------------------------------------------------------- */
/* Claude export (conversations.json)                                        */
/* ------------------------------------------------------------------------- */

function claudeMessageText(message) {
  if (typeof message?.text === 'string' && message.text.trim() !== '') return normalizeText(message.text)
  if (Array.isArray(message?.content)) {
    return normalizeText(message.content
      .map(block => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
      .filter(text => text !== '')
      .join('\n'))
  }
  return ''
}

function convertClaudeConversation(conversation) {
  const messages = Array.isArray(conversation?.chat_messages) ? conversation.chat_messages : []
  const turns = []
  for (const message of messages) {
    if (!isRecord(message)) continue
    const role = message.sender === 'human' ? 'user' : message.sender === 'assistant' ? 'assistant' : ''
    if (role === '') continue
    const text = claudeMessageText(message)
    if (text !== '') turns.push({ role, text })
  }
  const title = typeof conversation?.name === 'string' && conversation.name.trim() !== ''
    ? conversation.name.trim()
    : typeof conversation?.title === 'string' && conversation.title.trim() !== ''
      ? conversation.title.trim()
      : '（无标题）'
  return { title, date: timeOf(conversation?.created_at ?? conversation?.updated_at), messages: turns }
}

function extractClaudeExport(list, options) {
  const rows = list.filter(isRecord)
  rows.sort((left, right) =>
    timeOf(right.updated_at ?? right.created_at) - timeOf(left.updated_at ?? left.created_at))
  const selected = rows.slice(options.offset, options.offset + options.max)
  const conversations = []
  const skipped = []
  for (const item of selected) {
    try {
      const conversation = convertClaudeConversation(item)
      if (conversation.messages.length > 0) conversations.push(conversation)
      else skipped.push(`${conversation.title}: 没有可读文本`)
    } catch (error) {
      skipped.push(String(error))
    }
  }
  return { format: 'claude-export', total: rows.length, conversations, skipped }
}

/* ------------------------------------------------------------------------- */
/* DSH session history (this app's own past conversations)                   */
/* ------------------------------------------------------------------------- */

const ZSTD_MAGIC = 0xfd2fb528
const MAX_SESSION_BYTES = 128 * 1024 * 1024
const MAX_SESSION_FILES = 300
const MAX_TURNS_PER_SESSION = 400

function isZstdBuffer(buffer) {
  return buffer.length >= 4 && buffer.readUInt32LE(0) === ZSTD_MAGIC
}

/** Locate complete Zstandard frames in a concatenated-frame session log. */
function scanZstdFrames(buffer, maxFrames = Number.POSITIVE_INFINITY) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`会话日志损坏：第 ${offset} 字节不是 Zstandard 帧头`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) throw new Error('会话日志损坏：Zstandard 帧头保留位被设置')
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) throw new Error('会话日志损坏：Zstandard 块类型保留值')
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
    if (frames.length === maxFrames) return { frames }
  }
  return { frames }
}

/** Decode a concatenated-frame session log into one plaintext chunk per frame. */
function* decodeZstdFrames(buffer) {
  const { frames, tornStart } = scanZstdFrames(buffer)
  for (const frame of frames) yield zstdDecompressSync(buffer.subarray(frame.start, frame.end))
  if (tornStart !== undefined) {
    try {
      yield zstdDecompressSync(buffer.subarray(tornStart), { finishFlush: zlibConstants.ZSTD_e_flush })
    } catch {
      // A torn final append is dropped rather than failing the whole session.
    }
  }
}

/** Plaintext chunks of one session log, compressed or not. */
function* sessionTextChunks(buffer) {
  if (!isZstdBuffer(buffer)) {
    yield buffer
    return
  }
  yield* decodeZstdFrames(buffer)
}

/** The first line of a session log is its header. */
function readSessionHeader(buffer) {
  try {
    const chunks = sessionTextChunks(buffer)
    const first = chunks.next()
    if (first.done === true) return undefined
    const line = first.value.toString('utf8').split('\n')[0]
    const event = JSON.parse(line)
    return isRecord(event) && event.type === 'session' && typeof event.id === 'string' ? event : undefined
  } catch {
    return undefined
  }
}

/** Extract the user/assistant turns of one session log. */
function parseSessionTurns(buffer) {
  const turns = []
  for (const chunk of sessionTextChunks(buffer)) {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim() === '' || turns.length >= MAX_TURNS_PER_SESSION) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (!isRecord(event)) continue
      if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
        const text = textOfContent(event.data.content)
        if (text !== '') turns.push({ role: 'user', text })
      } else if (event.type === 'assistant/message') {
        const content = event.data?.message?.content
        const text = textOfContent(content)
        if (text !== '') turns.push({ role: 'assistant', text: truncate(text, 320) })
      }
    }
    if (turns.length >= MAX_TURNS_PER_SESSION) break
  }
  return turns
}

async function readFileHead(file, bytes) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

function isSessionFileName(name) {
  return /^session.*\.jsonl(\.zstd)?$/.test(name)
}

async function findSessionFiles(root) {
  const files = []
  async function walk(directory, depth) {
    if (depth > 3 || files.length >= MAX_SESSION_FILES) return
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_SESSION_FILES) return
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(full, depth + 1)
      else if (entry.isFile() && isSessionFileName(entry.name)) files.push(full)
    }
  }
  await walk(root, 0)
  return files
}

function defaultDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

function normalizePathForCompare(value) {
  try {
    return path.resolve(String(value)).toLowerCase().replace(/[\\/]+$/, '')
  } catch {
    return String(value).toLowerCase()
  }
}

function sessionIdMatches(headerId, currentSessionId) {
  if (currentSessionId === undefined) return false
  const strip = value => String(value).replace(/^session-/, '')
  return strip(headerId) === strip(currentSessionId)
}

function sessionTitle(turns, header) {
  const firstUser = turns.find(turn => turn.role === 'user')
  if (firstUser !== undefined) {
    const line = firstUser.text.split('\n')[0].trim()
    if (line !== '') return truncate(line, 60)
  }
  return `旧对话 ${String(header.id ?? '').replace(/^session-/, '').slice(0, 8)}`
}

/**
 * Read DSH's own past sessions (this app's session store).
 * @param {{ root?: string, cwd?: string, offset?: number, max?: number, includeCurrent?: boolean, currentSessionId?: string }} [options]
 */
export async function loadDshSessionHistory(options = {}) {
  const offset = Number.isFinite(options.offset) && options.offset > 0 ? Math.trunc(options.offset) : 0
  const max = Number.isFinite(options.max) && options.max > 0 ? Math.trunc(options.max) : 10
  const includeCurrent = options.includeCurrent === true
  const currentSessionId = typeof options.currentSessionId === 'string' ? options.currentSessionId : undefined
  const explicit = typeof options.root === 'string' && options.root.trim() !== ''
  const root = path.resolve(explicit ? options.root.trim() : path.join(defaultDshHome(), 'sessions'))
  const rootInfo = await stat(root)
  const files = []
  if (rootInfo.isFile()) {
    if (!isSessionFileName(path.basename(root))) {
      throw new Error('这个文件不是 DSH 会话日志（应形如 session.v4.jsonl.zstd）')
    }
    files.push(root)
  } else if (rootInfo.isDirectory()) {
    files.push(...await findSessionFiles(root))
  } else {
    throw new Error('导入路径既不是文件也不是目录')
  }
  const skipped = []
  const candidates = []
  for (const file of files) {
    try {
      const header = readSessionHeader(await readFileHead(file, 64 * 1024))
      if (header === undefined) {
        skipped.push(`${path.basename(path.dirname(file))}: 无法读取会话头`)
        continue
      }
      if (!includeCurrent && sessionIdMatches(header.id, currentSessionId)) continue
      if (Number(header.delegationDepth ?? 0) > 0) continue
      candidates.push({ file, header, cwd: typeof header.cwd === 'string' ? header.cwd : '' })
    } catch (error) {
      skipped.push(`${path.basename(path.dirname(file))}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  let filtered = candidates
  if (!explicit && typeof options.cwd === 'string' && options.cwd.trim() !== '') {
    const wanted = normalizePathForCompare(options.cwd)
    filtered = candidates.filter(item => item.cwd === '' || normalizePathForCompare(item.cwd) === wanted)
  }
  filtered.sort((left, right) => timeOf(right.header.createdAt) - timeOf(left.header.createdAt))
  const selected = filtered.slice(offset, offset + max)
  const conversations = []
  for (const item of selected) {
    try {
      const info = await stat(item.file)
      if (info.size > MAX_SESSION_BYTES) {
        skipped.push(`${path.basename(path.dirname(item.file))}: 会话日志过大`)
        continue
      }
      const turns = parseSessionTurns(await readFile(item.file))
      if (turns.length === 0) continue
      conversations.push({ title: sessionTitle(turns, item.header), date: timeOf(item.header.createdAt), messages: turns })
    } catch (error) {
      skipped.push(`${path.basename(path.dirname(item.file))}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { format: 'dsh-sessions', total: filtered.length, conversations, skipped }
}

/* ------------------------------------------------------------------------- */
/* Plain text / Markdown / JSONL                                             */
/* ------------------------------------------------------------------------- */

function extractTextExport(text, filePath) {
  return {
    format: 'text',
    total: 1,
    skipped: [],
    conversations: [{
      title: path.basename(filePath),
      date: 0,
      messages: [{ role: 'user', text: normalizeText(text) }],
    }],
  }
}

function detectJsonShape(data) {
  if (Array.isArray(data)) {
    const items = data.filter(isRecord)
    if (items.length === 0) return 'unknown'
    if (items.some(item => isRecord(item.mapping))) return 'chatgpt'
    if (items.some(item => Array.isArray(item.chat_messages))) return 'claude'
    return 'unknown'
  }
  if (isRecord(data) && Array.isArray(data.conversations)) return detectJsonShape(data.conversations)
  return 'unknown'
}

/**
 * Load one export file and return its conversations without a digest cap.
 * @param {string} filePath absolute path of the export file
 * @param {{ offset?: number, max?: number, format?: string }} [options]
 */
export async function loadConversationFile(filePath, options = {}) {
  const offset = Number.isFinite(options.offset) && options.offset > 0 ? Math.trunc(options.offset) : 0
  const max = Number.isFinite(options.max) && options.max > 0 ? Math.trunc(options.max) : 10
  const wanted = typeof options.format === 'string' ? options.format : 'auto'
  const info = await stat(filePath)
  if (!info.isFile()) throw new Error('导入路径不是文件')
  if (info.size > MAX_FILE_BYTES) {
    throw new Error(`文件 ${info.size} 字节，超过 ${MAX_FILE_BYTES} 字节上限；请缩小导出包或先拆分再导入`)
  }
  const buffer = await readFile(filePath)
  const isZip = buffer.length >= 4
    && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04
  if (wanted === 'auto' && isZip) return extractDeepseekExport(buffer, { offset, max })
  if (wanted === 'deepseek-export') {
    if (!isZip) throw new Error('该文件不是 ZIP 导出包')
    return extractDeepseekExport(buffer, { offset, max })
  }
  const text = buffer.toString('utf8')
  if (wanted === 'text') return extractTextExport(text, filePath)
  if (wanted === 'auto' && !text.trimStart().startsWith('{') && !text.trimStart().startsWith('[')) {
    return extractTextExport(text, filePath)
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw new Error(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.conversations) ? data.conversations : undefined
  const shape = wanted !== 'auto' ? wanted : detectJsonShape(data)
  if (shape === 'chatgpt') {
    if (list === undefined) throw new Error('未找到 conversations.json 中的对话数组')
    return extractChatGptExport(list, { offset, max })
  }
  if (shape === 'claude') {
    if (list === undefined) throw new Error('未找到 Claude 导出中的对话数组')
    return extractClaudeExport(list, { offset, max })
  }
  if (wanted !== 'auto') throw new Error(`无法按指定格式 ${wanted} 读取这个文件`)
  throw new Error('无法识别的导出格式：支持 DeepSeek 官网 ZIP、ChatGPT 导出 JSON、Claude 导出 JSON 或纯文本')
}

/**
 * Build a bounded digest of the selected conversations.
 * @param {{ title: string, date: number, messages: { role: string, text: string }[] }[]} conversations
 * @param {number} maxChars
 */
export function buildDigest(conversations, maxChars = 12000) {
  const blocks = []
  let used = 0
  let rendered = 0
  let truncated = false
  for (const conversation of conversations) {
    const remaining = maxChars - used
    if (remaining <= 80) {
      truncated = true
      break
    }
    const date = formatDate(conversation.date)
    const lines = [`### ${rendered + 1}. ${truncate(conversation.title, LIMITS.titleChars)}${date === '' ? '' : ` — ${date}`}`]
    let blockChars = lines[0].length
    const budget = Math.min(3000, remaining)
    for (const message of conversation.messages) {
      const text = truncate(message.text, message.role === 'user' ? LIMITS.userChars : LIMITS.assistantChars)
      if (text === '') continue
      const line = `- ${message.role === 'user' ? '用户' : '助手'}: ${text}`
      if (blockChars + line.length + 1 > budget) {
        lines.push('- …（该对话其余内容已截断）')
        truncated = true
        break
      }
      lines.push(line)
      blockChars += line.length + 1
    }
    if (lines.length === 1) {
      rendered += 1
      continue
    }
    let block = lines.join('\n')
    if (used + block.length > maxChars) {
      block = block.slice(0, Math.max(0, maxChars - used))
      truncated = true
      blocks.push(block)
      rendered += 1
      break
    }
    blocks.push(block)
    used += block.length + 2
    rendered += 1
  }
  return { digest: blocks.join('\n\n'), rendered, truncated, chars: used }
}
