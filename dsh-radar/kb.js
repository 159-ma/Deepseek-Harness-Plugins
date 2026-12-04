/**
 * kb.js — an in-memory material index built from whatever the plugin reads
 * after a question: web-search snippets, fetched page text, and any local
 * material a collector adds.
 *
 * There is no pre-built knowledge base and nothing is persisted. Each turn
 * creates a fresh index, adds the collected documents, and scores them with
 * TF-IDF plus a 64-bit SimHash coarse code. The similarity is calibrated
 * (there is no embedding model in this environment), so the panel labels the
 * mode as a lexical fallback.
 */

const HAN_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g
const LATIN_TOKEN = /[a-z0-9][a-z0-9._+#-]*/g
const HAN_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

import { encodeText, sequenceSimilarity } from './codes.js'

/** Common Chinese function words; they are not keyword candidates. */
const STOP_TERMS = new Set([
  '的', '了', '是', '在', '和', '与', '也', '就', '都', '而', '及', '着', '或',
  '我', '你', '他', '她', '它', '我们', '你们', '他们', '这', '那', '这个', '那个',
  '这些', '那些', '一个', '一下', '什么', '怎么', '怎样', '如何', '为什么', '哪些',
  '哪个', '哪里', '多少', '请问', '麻烦', '帮我', '帮忙', '可以', '需要', '现在',
  '已经', '然后', '但是', '因为', '所以', '如果', '虽然', '或者', '并且', '就是',
  '不是', '没有', '还是', '还有', '以及', '对于', '关于', '通过', '进行', '能够',
  '可能', '应该', '告诉', '我们', '吗', '呢', '吧', '啊', '呀', '哦', '的话',
  '继续', '只有', '不用', '列出', '列举', '有什', '都有', '是不是', '这个', '需要',
  '搜一', '查一', '官方', '支持',
])

/** NFKC + lowercase; shared by indexing and querying. */
export function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
}

/** Split text into scoring tokens: Latin runs, numbers, Chinese n-grams. */
export function tokenize(value) {
  const text = normalizeText(value)
  const tokens = []
  for (const match of text.matchAll(LATIN_TOKEN)) {
    const token = match[0].replace(/[._+#-]+$/, '')
    if (token.length < 2) continue
    tokens.push(token)
  }
  for (const match of text.matchAll(HAN_RUN)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let index = 0; index + 2 <= run.length; index += 1) tokens.push(run.slice(index, index + 2))
    for (let index = 0; index + 3 <= run.length; index += 1) tokens.push(run.slice(index, index + 3))
    for (let index = 0; index + 4 <= run.length; index += 1) tokens.push(run.slice(index, index + 4))
  }
  return tokens
}

/** True for a Chinese candidate that only repeats function words. */
export function isStopTerm(term) {
  if (term.length === 0) return true
  if (STOP_TERMS.has(term)) return true
  for (const char of term) if (!STOP_TERMS.has(char) && !/[，。！？、；：""''（）：]/.test(char)) return false
  return true
}

/** FNV-style 64-bit hash rendered as 16 hex characters. */
function hash64(value) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (h2 ^ (code + index)) >>> 0
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  const hi = (h1 >>> 0).toString(16).padStart(8, '0')
  const lo = ((h2 ^ (h1 >>> 3)) >>> 0).toString(16).padStart(8, '0')
  return hi + lo
}

/** Weighted 64-bit SimHash code as 16 hex characters. */
function simhash(weights) {
  const bits = new Float64Array(64)
  for (const [token, weight] of weights) {
    const code = hash64(token)
    for (let bit = 0; bit < 64; bit += 1) {
      const nibble = parseInt(code[bit >> 2], 16)
      const on = (nibble >> (3 - (bit & 3))) & 1
      bits[bit] += on === 1 ? weight : -weight
    }
  }
  let out = ''
  for (let nibble = 0; nibble < 16; nibble += 1) {
    let value = 0
    for (let bit = 0; bit < 4; bit += 1) value = (value << 1) | (bits[nibble * 4 + bit] >= 0 ? 1 : 0)
    out += value.toString(16)
  }
  return out
}

/** Prefix comparison used by the coarse-code filter. */
export function coarsePrefixMatch(left, right, hexChars = 4) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return left.slice(0, hexChars) === right.slice(0, hexChars)
}

/** Keep a number in [0, 1]. */
function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** Collapse whitespace so snippets and keyword matching stay predictable. */
export function cleanText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim()
}

/** Coarse HTML-to-text for fetched pages (no parser dependency). */
export function htmlToText(html) {
  let text = String(html ?? '')
  text = text.replace(/<!--[\s\S]*?-->/g, ' ')
  text = text.replace(/<(script|style|noscript|template|svg|canvas)[\s\S]*?<\/\1>/gi, ' ')
  text = text.replace(/<head[\s\S]*?<\/head>/gi, ' ')
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|pre)>/gi, '\n')
  text = text.replace(/<[^>]+>/g, ' ')
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  text = text.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n')
  return text.trim()
}

/** Split one document body into paragraph-sized chunks. */
export function chunkText(text, maxChars) {
  const paragraphs = cleanText(text).split(/\n{2,}/)
  const chunks = []
  let current = ''
  const flush = () => {
    if (current !== '') chunks.push(current)
    current = ''
  }
  for (const raw of paragraphs) {
    const paragraph = raw.trim()
    if (paragraph === '') continue
    if (paragraph.length > maxChars * 2) {
      for (let start = 0; start < paragraph.length; start += maxChars) {
        chunks.push(paragraph.slice(start, start + maxChars))
      }
      continue
    }
    const candidate = current === '' ? paragraph : `${current}\n\n${paragraph}`
    if (candidate.length > maxChars) {
      flush()
      current = paragraph
    } else {
      current = candidate
    }
  }
  flush()
  return chunks
}

/** A short host label for one URL. */
export function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** Documents from one web-search result set. */
export function searchDocs({ query, sources, content, maxSnippetChars = 1200 }) {
  const docs = []
  if (typeof content === 'string' && content.trim() !== '') {
    const text = cleanText(content).slice(0, 6000)
    docs.push({
      id: `search:${hash64(normalizeText(query)).slice(0, 8)}`,
      title: `搜索摘要：${query}`,
      source: '联网搜索',
      url: '',
      kind: 'snippet',
      text,
    })
  }
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index]
    if (source === null || typeof source !== 'object') continue
    const url = typeof source.url === 'string' ? source.url : ''
    const title = cleanText(source.title ?? '') || (url === '' ? '搜索结果' : url)
    const body = [title, cleanText(source.snippet ?? ''), cleanText(source.summary ?? '')]
      .filter(item => item !== '')
      .join('\n')
      .slice(0, maxSnippetChars)
    if (body === '') continue
    docs.push({
      id: `snippet:${url !== '' ? url : hash64(`${query}:${index}`)}`,
      title,
      source: hostOf(url) || '联网搜索',
      url,
      kind: 'snippet',
      text: body,
    })
  }
  return docs
}

/** Documents from one fetched page body. */
export function pageDocs({ url, title, text, chunkChars, maxPageChars }) {
  const body = cleanText(text).slice(0, maxPageChars)
  if (body === '') return []
  const chunks = chunkText(body, chunkChars)
  const pageTitle = cleanText(title) || hostOf(url) || url
  return chunks.map((chunk, index) => ({
    id: `page:${url}#${index}`,
    title: chunks.length > 1 ? `${pageTitle} · 第 ${index + 1} 段` : pageTitle,
    source: hostOf(url) || '网页',
    url,
    kind: 'page',
    text: chunk,
  }))
}

/** Highest-weight tokens of one document, used for pulse refinement. */
function topTermsOf(weights, count) {
  const entries = [...weights.entries()].sort((left, right) => right[1] - left[1])
  const terms = []
  for (const [token] of entries) {
    if (HAN_CHAR.test(token)) {
      if (token.length < 2) continue
    } else if (token.length < 2) {
      continue
    }
    terms.push(token)
    if (terms.length >= count) break
  }
  return terms
}

/** One in-memory material index for one research run. */
export class MaterialIndex {
  constructor(options) {
    const source = options && typeof options === 'object' ? options : {}
    this.maxDocs = Number.isFinite(source.maxDocs) ? Math.max(1, Math.trunc(source.maxDocs)) : 160
    this.maxChars = Number.isFinite(source.maxChars) ? Math.max(1000, Math.trunc(source.maxChars)) : 500_000
    this.docs = []
    this.idfMap = new Map()
    this.truncated = false
  }

  /** IdF for one token; unknown tokens get the maximum weight. */
  idf(token) {
    const known = this.idfMap.get(token)
    if (known !== undefined) return known
    return Math.log(this.docs.length + 2) + 1
  }

  /** Whether a token exists anywhere in the current material. */
  has(token) {
    return this.idfMap.has(token)
  }

  /** Every URL already represented in the index. */
  urls() {
    const urls = new Set()
    for (const doc of this.docs) if (doc.url) urls.add(doc.url)
    return urls
  }

  /** Whether the index holds anything to search. */
  get empty() {
    return this.docs.length === 0
  }

  /** Total characters of indexed text. */
  get chars() {
    let total = 0
    for (const doc of this.docs) total += doc.text.length
    return total
  }

  /**
   * Add documents and rebuild term statistics. Documents are deduplicated by
   * id; `maxDocs` and `maxChars` bound one run's memory.
   */
  merge(input) {
    const known = new Set(this.docs.map(doc => doc.id))
    let added = 0
    for (const doc of input) {
      if (doc === null || typeof doc !== 'object') continue
      if (typeof doc.id !== 'string' || typeof doc.text !== 'string') continue
      if (doc.text.trim() === '') continue
      if (known.has(doc.id)) continue
      if (this.docs.length >= this.maxDocs || this.chars >= this.maxChars) {
        this.truncated = true
        break
      }
      known.add(doc.id)
      this.docs.push(doc)
      added += 1
    }
    if (added > 0) this.rebuild()
    return added
  }

  /** Recompute term frequencies, idf, weights, norms and coarse codes. */
  rebuild() {
    const df = new Map()
    const tokenized = []
    for (const doc of this.docs) {
      const counts = new Map()
      for (const token of tokenize(`${doc.title}\n${doc.text}`)) counts.set(token, (counts.get(token) ?? 0) + 1)
      for (const token of counts.keys()) df.set(token, (df.get(token) ?? 0) + 1)
      tokenized.push({ doc, counts })
    }
    const total = this.docs.length
    this.idfMap = new Map()
    for (const [token, count] of df) this.idfMap.set(token, Math.log((total + 1) / (count + 0.5)) + 1)
    const built = []
    for (const { doc, counts } of tokenized) {
      const weights = new Map()
      let sumSquares = 0
      for (const [token, count] of counts) {
        const weight = (1 + Math.log(count)) * (this.idfMap.get(token) ?? 1)
        weights.set(token, weight)
        sumSquares += weight * weight
      }
      // Positional code sequence: the ordered word codes a query is compared
      // against, plus their adjacent pairs for order evidence.
      const encoded = encodeText(`${doc.title}\n${doc.text}`)
      built.push({
        id: doc.id,
        title: doc.title,
        source: doc.source,
        url: doc.url,
        kind: doc.kind,
        text: doc.text,
        searchText: normalizeText(`${doc.title}\n${doc.text}`),
        weights,
        norm: Math.sqrt(sumSquares),
        code: simhash(weights),
        codes: encoded.codes,
        codeSet: new Set(encoded.codes),
        pairSet: new Set(encoded.pairs),
        signature: encoded.signature,
      })
    }
    this.docs = built
  }

  /** Build the weighted query vector for one variant text. */
  vectorFor(text, options) {
    const knownOnly = options !== undefined && options !== null && options.knownOnly === true
    const counts = new Map()
    for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + 1)
    const weights = new Map()
    let sumSquares = 0
    let weightSum = 0
    for (const [token, count] of counts) {
      // Callers that want query terms proven by the corpus (the memory pass)
      // drop terms that occur nowhere: they cannot be matched evidence.
      if (knownOnly && !this.idfMap.has(token)) continue
      const weight = (1 + Math.log(count)) * this.idf(token)
      weights.set(token, weight)
      sumSquares += weight * weight
      weightSum += weight
    }
    return { weights, norm: Math.sqrt(sumSquares), weightSum }
  }

  /** Index statistics for the trajectory panel. */
  stats() {
    return {
      docs: this.docs.length,
      chars: this.chars,
      truncated: this.truncated,
      urls: this.urls().size,
    }
  }

  /**
   * Score every document against one query variant.
   *
   * Entity-bearing queries use `ENTITY_CALIBRATION`: a page that never mentions
   * the subject cannot pass on surrounding prose alone. Queries without an
   * entity keep the plain lexical calibration. Both calibrations include the
   * positional `structure` term, so a page that has the right words in the
   * wrong order (or with the wrong subject in the same slot) loses points.
   */
  scoreText(text, keywords, options) {
    const limit = options && Number.isFinite(options.limit) ? Math.max(1, Math.trunc(options.limit)) : 60
    const terms = Array.isArray(keywords) ? keywords : []
    const slots = options && Array.isArray(options.slots) ? options.slots : []
    const entities = options && Array.isArray(options.entities) ? options.entities : []
    const subjectTerms = slots.length > 0 ? slots.map(slot => slot.text) : entities
    const calibration = subjectTerms.length > 0 ? ENTITY_CALIBRATION : CALIBRATION
    const sequence = options && options.sequence && Array.isArray(options.sequence.codes) ? options.sequence : null
    const knownOnly = options !== undefined && options !== null && options.knownOnly === true
    const { weights, norm, weightSum } = this.vectorFor(text, { knownOnly })
    if (weights.size === 0) return []
    const scored = []
    for (const doc of this.docs) {
      let dot = 0
      let present = 0
      for (const [token, weight] of weights) {
        const docWeight = doc.weights.get(token)
        if (docWeight === undefined) continue
        dot += weight * docWeight
        present += weight
      }
      const cosine = doc.norm > 0 ? dot / (norm * doc.norm) : 0
      const containment = weightSum > 0 ? present / weightSum : 0
      let hitCount = 0
      const hits = []
      for (const term of terms) {
        if (doc.searchText.includes(term)) {
          hitCount += 1
          hits.push(term)
        }
      }
      let slotHits = 0
      const slotHitTerms = []
      let hardMiss = 0
      for (const slot of slots) {
        if (doc.codeSet.has(slot.code) || doc.searchText.includes(slot.text)) {
          slotHits += 1
          slotHitTerms.push(slot.text)
        } else {
          hardMiss += 1
        }
      }
      let entityHits = 0
      const entityHitTerms = []
      for (const term of subjectTerms) {
        if (doc.searchText.includes(term)) {
          entityHits += 1
          entityHitTerms.push(term)
        }
      }
      const coverage = terms.length > 0 ? hitCount / terms.length : 0
      const entityCoverage = subjectTerms.length > 0 ? entityHits / subjectTerms.length : 0
      const structure = sequence === null
        ? { slotCoverage: 1, orderCoverage: 1, lcsRatio: 1, structure: 1 }
        : sequenceSimilarity(sequence, doc)
      const raw = subjectTerms.length > 0
        ? ENTITY_CALIBRATION.cosine * clamp01(cosine)
          + ENTITY_CALIBRATION.containment * clamp01(containment)
          + ENTITY_CALIBRATION.coverage * coverage
          + ENTITY_CALIBRATION.entity * entityCoverage
          + ENTITY_CALIBRATION.structure * structure.structure
        : CALIBRATION.cosine * clamp01(cosine)
          + CALIBRATION.containment * clamp01(containment)
          + CALIBRATION.coverage * coverage
          + CALIBRATION.structure * structure.structure
      const sim = Math.min(0.99, clamp01((raw - calibration.floor) / calibration.span))
      scored.push({
        id: doc.id,
        title: doc.title,
        source: doc.source,
        url: doc.url,
        kind: doc.kind,
        text: doc.text,
        searchText: doc.searchText,
        code: doc.code,
        codes: doc.codes.slice(0, 8).map(code => code),
        sim,
        precise: raw,
        cosine: clamp01(cosine),
        containment: clamp01(containment),
        coverage,
        hitCount,
        hits,
        slotHits,
        slotHitTerms,
        slotMiss: hardMiss,
        entityHits,
        entityCoverage,
        entityHitTerms,
        structure: Math.round(structure.structure * 1000) / 1000,
        slotCoverage: Math.round(structure.slotCoverage * 1000) / 1000,
        orderCoverage: Math.round(structure.orderCoverage * 1000) / 1000,
        topTerms: topTermsOf(doc.weights, 8),
      })
    }
    scored.sort((left, right) => right.sim - left.sim)
    return scored.slice(0, limit)
  }
}

/** Calibration constants for the lexical (degraded) similarity. */
export const CALIBRATION = Object.freeze({
  cosine: 0.30,
  containment: 0.22,
  coverage: 0.26,
  structure: 0.22,
  floor: 0.06,
  span: 0.62,
})

/**
 * Entity-bearing queries get their own calibration: the presence of the
 * subject (model number, proper noun, quoted term) matters far more than
 * generic word overlap, so a page that never mentions it cannot pass on
 * surrounding prose alone.
 */
export const ENTITY_CALIBRATION = Object.freeze({
  cosine: 0.20,
  containment: 0.14,
  coverage: 0.16,
  entity: 0.24,
  structure: 0.26,
  floor: 0.06,
  span: 0.62,
})

/** Coarse code of an already weighted map (used by the query pulse). */
export function simhashOfWeights(weights) {
  return simhash(weights)
}
