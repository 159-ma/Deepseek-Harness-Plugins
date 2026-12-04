/**
 * codes.js — the positional code ("序码") layer.
 *
 * A query and a document are both turned into an ordered sequence of stable
 * codes, one code per Chinese word / Latin term / number:
 *
 *   小米17主摄参数  →  小米=k3f2 · 17=#17 · 主摄=8a1c · 参数=p07q
 *   苹果17主摄参数  →  苹果=t51m · 17=#17 · 主摄=8a1c · 参数=p07q
 *
 * Codes are hashes of the *surface word*, so the same word always gets the
 * same code in a query and in a page; a different brand gets a different
 * code. Comparison then happens on the code sequence, not on a bag of
 * weighted terms: two sequences that share "17 / 主摄 / 参数" still differ in
 * the slot that carries the subject, and the matcher can see that.
 *
 * Segmentation uses the platform's ICU word segmenter (`Intl.Segmenter`,
 * Unicode UAX #29 + the bundled Chinese dictionary) instead of hand-written
 * rules. Consecutive single-character words are merged so a compound that the
 * dictionary does not know (e.g. 主摄) keeps one code.
 */

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const NUMBER = /^[0-9]+(?:[.,][0-9]+)?%?$/
const LATIN = /^[a-z][a-z0-9._+#-]*$/i

/** Function words that never become codes: they carry no subject. */
const STOP_WORDS = new Set([
  '的', '了', '是', '在', '和', '与', '也', '就', '都', '而', '及', '着', '或', '把', '被',
  '我', '你', '他', '她', '它', '这', '那', '其', '之', '于', '从', '到', '对', '为', '以',
  '一个', '一下', '这个', '那个', '这些', '那些', '什么', '怎么', '怎样', '如何', '哪些',
  '哪个', '哪里', '多少', '请问', '麻烦', '帮我', '帮忙', '可以', '需要', '现在', '已经',
  '然后', '但是', '因为', '所以', '如果', '虽然', '或者', '并且', '就是', '不是', '没有',
  '还是', '还有', '以及', '对于', '关于', '通过', '进行', '能够', '可能', '应该', '告诉',
  '继续', '只有', '不用', '列出', '列举', '以及', '来说', '方面', '情况', '问题', '时候',
  'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'vs', 'versus', 'is', 'are',
  'a', 'an', 'how', 'what', 'why', 'best', 'please', 'about', 'from', 'by', 'at', 'as',
])

/** Normalize before segmentation; shared with kb.js. */
export function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
}

let cachedSegmenter
/** The ICU word segmenter, or null where the runtime lacks it. */
function segmenter() {
  if (cachedSegmenter !== undefined) return cachedSegmenter
  try {
    cachedSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      : null
  } catch {
    cachedSegmenter = null
  }
  return cachedSegmenter
}

/** Classify one segment by script. */
function kindOf(text) {
  if (NUMBER.test(text)) return 'number'
  if (LATIN.test(text)) return 'latin'
  if (HAN.test(text)) return 'han'
  return 'other'
}

/** Stable 32-bit code for one surface word, rendered as base36. */
export function hashCode(text) {
  const value = normalize(text)
  if (value === '') return '0'
  if (NUMBER.test(value)) {
    const number = Number(value.replace(/%$/, ''))
    return Number.isFinite(number) ? `n${String(number).replace('.', '_')}` : 'n0'
  }
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(7, '0')
}

/** Keep one token unless it is punctuation, a function word, or empty. */
function keep(text) {
  const value = text.trim()
  if (value === '') return false
  if (kindOf(value) === 'other') return false
  if (value.length === 1 && STOP_WORDS.has(value)) return false
  if (STOP_WORDS.has(value)) return false
  return true
}

/**
 * Segment one string into ordered content tokens.
 * @returns {{text: string, code: string, kind: string, index: number}[]}
 */
export function segmentWords(value) {
  const text = normalize(value)
  const tokens = []
  const push = (word, kind, index) => {
    const clean = word.trim()
    if (!keep(clean)) return
    tokens.push({ text: clean, code: hashCode(clean), kind, index })
  }

  const engine = segmenter()
  if (engine === null) {
    // Fallback: Latin/number runs stay intact, Chinese runs become bigrams.
    for (const match of text.matchAll(/[a-z][a-z0-9._+#-]*|[0-9]+(?:[.,][0-9]+)?/g)) {
      push(match[0], kindOf(match[0]), match.index)
    }
    for (const match of text.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g)) {
      const run = match[0]
      if (run.length === 1) push(run, 'han', match.index)
      for (let at = 0; at + 2 <= run.length; at += 1) push(run.slice(at, at + 2), 'han', match.index + at)
    }
    return tokens
  }

  let pending = []
  let pendingAt = 0
  const flush = () => {
    if (pending.length === 1) push(pending[0], 'han', pendingAt)
    else if (pending.length > 1) {
      // Merge a short run of single characters into one compound word.
      for (let at = 0; at < pending.length; at += 3) {
        const word = pending.slice(at, at + 3).join('')
        if (word.length >= 2) push(word, 'han', pendingAt + at)
        else push(word, 'han', pendingAt + at)
      }
    }
    pending = []
  }

  for (const part of engine.segment(text)) {
    const word = part.segment.trim()
    if (word === '') continue
    if (!part.isWordLike) {
      flush()
      continue
    }
    const kind = kindOf(word)
    if (kind === 'han' && word.length === 1) {
      if (pending.length === 0) pendingAt = part.index
      pending.push(word)
      continue
    }
    flush()
    push(word, kind, part.index)
  }
  flush()
  return tokens
}

/** Encode one string into its ordered code sequence. */
export function encodeText(value) {
  const tokens = segmentWords(value)
  const codes = tokens.map(token => token.code)
  return {
    tokens,
    codes,
    signature: tokens.map(token => token.code).join('-'),
    pairs: pairsOf(codes),
  }
}

/** Adjacent-code pair keys ("a>b") — order evidence for the matcher. */
export function pairsOf(codes) {
  const pairs = []
  for (let index = 0; index + 1 < codes.length; index += 1) pairs.push(`${codes[index]}>${codes[index + 1]}`)
  return pairs
}

/** Readable signature for the panel, e.g. 小米=k3f2 · 17=n17. */
export function describeSignature(tokens, limit = 8) {
  return tokens.slice(0, limit).map(token => `${token.text}=${token.code}`).join(' · ')
}

/**
 * Subject slots: the words that identify *which* thing is meant — Latin
 * terms, quoted terms, numbers attached to a word (小米17, Ender-3), and the
 * word a number is attached to. A page that misses one of these is about a
 * different subject, however many surrounding words it shares.
 */
export function identifierSlots(value) {
  const text = normalize(value)
  const tokens = segmentWords(text)
  const slots = []
  const seen = new Set()
  const add = (word, kind, code) => {
    const clean = String(word ?? '').trim()
    if (clean.length === 0 || seen.has(clean)) return
    seen.add(clean)
    slots.push({ text: clean, kind, code: code ?? hashCode(clean) })
  }

  for (const match of text.matchAll(/[“"「『]([^”"」』]{1,30})[”"」』]/g)) add(match[1], 'quoted')

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    const next = tokens[index + 1]
    if (STOP_WORDS.has(token.text)) continue
    if (token.kind === 'latin' && token.text.length >= 2) add(token.text, 'latin', token.code)
    else if (token.kind === 'number') {
      // A number is a slot when it is glued to a preceding word (小米17,
      // iPhone 17) or is itself a model number with a decimal; a bare year in
      // "2026 机械原理" is context, not the subject.
      const previous = tokens[index - 1]
      const attached = previous !== undefined && (previous.kind === 'han' || previous.kind === 'latin')
      const modelNumber = token.text.length >= 2 && /[.,]/.test(token.text)
      if (attached || modelNumber) add(token.text, 'number', token.code)
    } else if (token.kind === 'han' && token.text.length >= 2) {
      const followsNumberOrLatin = next !== undefined && (next.kind === 'number' || next.kind === 'latin')
      if (followsNumberOrLatin) add(token.text, 'han', token.code)
    }
    if (slots.length >= 4) break
  }
  return slots.slice(0, 4)
}

/** Longest common subsequence length of two small code arrays. */
function lcsLength(left, right) {
  if (left.length === 0 || right.length === 0) return 0
  const rows = left.length + 1
  const cols = right.length + 1
  let previous = new Uint16Array(cols)
  let current = new Uint16Array(cols)
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      current[col] = left[row - 1] === right[col - 1]
        ? previous[col - 1] + 1
        : Math.max(previous[col], current[col - 1])
    }
    const swap = previous
    previous = current
    current = swap
    current.fill(0)
  }
  return previous[cols - 1]
}

/**
 * Compare a query code sequence against one document's code sequence.
 *
 * - slotCoverage: how many query codes appear anywhere in the document
 * - orderCoverage: how many adjacent query pairs appear adjacent in the doc
 * - lcsRatio: order-preserving alignment of the query inside the document
 *
 * `structure` is their weighted mix; it is highest when the document contains
 * the query's codes *in the same order*, which is exactly what a bag-of-words
 * score cannot express.
 */
export function sequenceSimilarity(query, document) {
  const codes = Array.isArray(query?.codes) ? query.codes : []
  const docCodes = Array.isArray(document?.codes) ? document.codes : []
  if (codes.length === 0) return { slotCoverage: 1, orderCoverage: 1, lcsRatio: 1, structure: 1 }
  if (docCodes.length === 0) return { slotCoverage: 0, orderCoverage: 0, lcsRatio: 0, structure: 0 }

  const docSet = document.codeSet instanceof Set ? document.codeSet : new Set(docCodes)
  const docPairs = document.pairSet instanceof Set ? document.pairSet : new Set(pairsOf(docCodes))
  let present = 0
  for (const code of codes) if (docSet.has(code)) present += 1
  const slotCoverage = present / codes.length

  const queryPairs = Array.isArray(query.pairs) ? query.pairs : pairsOf(codes)
  let pairHits = 0
  for (const pair of queryPairs) if (docPairs.has(pair)) pairHits += 1
  const orderCoverage = queryPairs.length > 0 ? pairHits / queryPairs.length : slotCoverage

  const querySet = new Set(codes)
  const filtered = []
  for (const code of docCodes) {
    if (!querySet.has(code)) continue
    filtered.push(code)
    if (filtered.length >= 200) break
  }
  const lcsRatio = filtered.length > 0 ? lcsLength(codes, filtered) / codes.length : 0

  const structure = 0.45 * slotCoverage + 0.30 * orderCoverage + 0.25 * lcsRatio
  return {
    slotCoverage: Math.min(1, slotCoverage),
    orderCoverage: Math.min(1, orderCoverage),
    lcsRatio: Math.min(1, lcsRatio),
    structure: Math.min(1, structure),
  }
}
