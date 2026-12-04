/**
 * client.js — browser half of the radar plugin.
 *
 * Registers one sidebar panel entry ("雷达轨迹") that opens a read-only
 * trajectory view, and keeps a tiny watcher alive so the panel expands by
 * itself when the user asks for "雷达轨迹" in chat. Nothing here touches the
 * retrieval pipeline: the Host owns it and exposes read-only JSON.
 *
 * The watcher polls a tiny open-counter; the panel polls the trajectory only
 * while it is mounted.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-radar',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Translation namespace and Host route prefix. */
    const NS = 'radar'
    const ROUTE = '/dsh-radar'

    const zh = {
      'entry.label': '雷达轨迹',
      'panel.title': '雷达轨迹',
      'panel.subtitle': '按问题联网搜集资料并逐轮收窄 · 默认静默运行',
      'panel.mode': '记忆优先 · 序码检索（词法降级）',
      'panel.connected': '已连接',
      'panel.disconnected': '连接中断',
      'panel.refresh': '刷新',
      'panel.copy': '复制轨迹',
      'panel.copied': '已复制',
      'panel.loading': '正在读取轨迹…',
      'panel.error': '读取轨迹失败',
      'panel.retry': '重试',
      'panel.emptyTitle': '还没有检索记录',
      'panel.emptyBody': '发送一条实质性问题后，插件会联网搜集资料，这里会显示每一轮的检索词、抓到的来源、候选和停止原因。说“雷达轨迹”可以随时展开这个面板。',
      'panel.status.hit': '命中',
      'panel.status.miss': '未命中',
      'panel.rounds': '轮数',
      'panel.maxSim': '最高相似度',
      'panel.candidates': '候选',
      'panel.stop': '停止原因',
      'panel.duration': '耗时',
      'panel.query': '查询',
      'panel.round': '轮次',
      'panel.threshold': '阈值',
      'panel.newCandidates': '新增',
      'panel.variants': '查询变体',
      'panel.keywords': '关键词',
      'panel.noKeywords': '无',
      'panel.coarse': '粗筛码',
      'panel.coarseOn': '首轮启用',
      'panel.coarseOff': '未启用',
      'panel.coarseFallback': '首轮无匹配，已回退全量',
      'panel.signature': '序码',
      'panel.slots': '主体槽位',
      'panel.memory': '记忆优先',
      'panel.memoryHits': '记忆命中',
      'panel.memoryNone': '记忆里没有先命中，本次资料来自联网',
      'panel.memorySkip': '记忆已命中，跳过联网',
      'panel.edges': '边缘候选',
      'panel.delta': '提升',
      'panel.rollback': '已回退脉冲',
      'panel.best': '候选结果',
      'panel.source': '来源',
      'panel.hits': '命中关键词',
      'panel.history': '历史轨迹',
      'panel.kb': '知识库',
      'panel.docs': '段',
      'panel.sources': '来源',
      'panel.collection': '联网采集',
      'panel.searches': '搜索',
      'panel.results': '结果',
      'panel.fetched': '抓取',
      'panel.pages': '页',
      'panel.sourcesEmpty': '本次没有拿到可用来源',
      'panel.sourceFetched': '正文',
      'panel.sourceSnippet': '摘要',
      'panel.sourceFailed': '失败',
      'panel.webErrors': '采集异常',
      'panel.entities': '实体',
      'panel.missHint': '未命中：最高相似度低于命中线',
      'panel.missHintTail': '，已按“资料不足”处理，不会强行使用不相关内容。',
      'panel.settings': '参数',
      'panel.truncated': '知识库较大，只索引了前一部分',
      'panel.subagent': '子会话',
      'panel.stop.hit': '命中（相似度达到命中阈值且关键词全部命中）',
      'panel.stop.converged-count': '收益收敛（本轮新增候选 ≤ 1）',
      'panel.stop.converged-delta': '收益收敛（连续 2 轮提升 < 0.02）',
      'panel.stop.max-rounds': '达到轮上限',
      'panel.stop.budget': '时间预算用尽',
      'panel.stop.empty-kb': '知识库为空',
      'panel.stop.ended': '循环结束',
      'panel.stop.memory-hit': '记忆命中（跳过联网）',
      'panel.variant.base': '原始查询',
      'panel.variant.rewrite': '同义改写',
      'panel.variant.expand': '关键词扩展',
      'panel.disabled': '插件已停用：不会执行检索，可在插件配置里重新开启。',
    }

    const en = {
      'entry.label': 'Radar trajectory',
      'panel.title': 'Radar trajectory',
      'panel.subtitle': 'Collect material on the web, then narrow it round by round · silent by default',
      'panel.mode': 'Memory first · positional codes (lexical fallback)',
      'panel.connected': 'Connected',
      'panel.disconnected': 'Disconnected',
      'panel.refresh': 'Refresh',
      'panel.copy': 'Copy trajectory',
      'panel.copied': 'Copied',
      'panel.loading': 'Reading trajectory…',
      'panel.error': 'Could not read the trajectory',
      'panel.retry': 'Retry',
      'panel.emptyTitle': 'No retrieval yet',
      'panel.emptyBody': 'Ask a substantive question and the plugin collects material on the web; every round of queries, fetched sources, candidates and its stop reason appear here. Say “radar trajectory” to expand this panel.',
      'panel.status.hit': 'Hit',
      'panel.status.miss': 'Miss',
      'panel.rounds': 'Rounds',
      'panel.maxSim': 'Top similarity',
      'panel.candidates': 'Candidates',
      'panel.stop': 'Stop reason',
      'panel.duration': 'Duration',
      'panel.query': 'Query',
      'panel.round': 'Round',
      'panel.threshold': 'Threshold',
      'panel.newCandidates': 'New',
      'panel.variants': 'Query variants',
      'panel.keywords': 'Keywords',
      'panel.noKeywords': 'none',
      'panel.coarse': 'Coarse code',
      'panel.coarseOn': 'first round',
      'panel.coarseOff': 'off',
      'panel.coarseFallback': 'no first-round match, fell back to all documents',
      'panel.signature': 'Sequence code',
      'panel.slots': 'Subject slots',
      'panel.memory': 'Memory first',
      'panel.memoryHits': 'Memory hits',
      'panel.memoryNone': 'Nothing in memory matched first; material came from the web',
      'panel.memorySkip': 'Memory hit, web skipped',
      'panel.edges': 'Edge candidates',
      'panel.delta': 'Gain',
      'panel.rollback': 'Pulse rolled back',
      'panel.best': 'Candidates',
      'panel.source': 'Source',
      'panel.hits': 'Keyword hits',
      'panel.history': 'History',
      'panel.kb': 'Knowledge base',
      'panel.docs': 'chunks',
      'panel.sources': 'Sources',
      'panel.collection': 'Web collection',
      'panel.searches': 'Searches',
      'panel.results': 'Results',
      'panel.fetched': 'Fetched',
      'panel.pages': 'pages',
      'panel.sourcesEmpty': 'No usable source was collected',
      'panel.sourceFetched': 'Full text',
      'panel.sourceSnippet': 'Snippet',
      'panel.sourceFailed': 'Failed',
      'panel.webErrors': 'Collection errors',
      'panel.entities': 'Entities',
      'panel.missHint': 'Miss: the top similarity is below the return floor',
      'panel.missHintTail': '; the answer is told the material is insufficient instead of forcing unrelated pages.',
      'panel.settings': 'Settings',
      'panel.truncated': 'The knowledge base is large; only the first part was indexed',
      'panel.subagent': 'subagent',
      'panel.stop.hit': 'Hit (similarity reached the hit threshold and every keyword matched)',
      'panel.stop.converged-count': 'Converged (≤ 1 new candidate this round)',
      'panel.stop.converged-delta': 'Converged (two rounds under +0.02)',
      'panel.stop.max-rounds': 'Round limit reached',
      'panel.stop.budget': 'Time budget exhausted',
      'panel.stop.empty-kb': 'The knowledge base is empty',
      'panel.stop.ended': 'Loop finished',
      'panel.stop.memory-hit': 'Memory hit (web skipped)',
      'panel.variant.base': 'Original query',
      'panel.variant.rewrite': 'Synonym rewrite',
      'panel.variant.expand': 'Keyword expansion',
      'panel.disabled': 'The plugin is disabled: no retrieval runs. Re-enable it in the plugin configuration.',
    }

    let t = key => key
    let localeVersion = 0
    const localeListeners = new Set()
    const bumpLocale = () => {
      localeVersion += 1
      for (const listener of [...localeListeners]) {
        try {
          listener()
        } catch (error) {
          console.error('[radar] locale listener failed', error)
        }
      }
    }
    const subscribeLocale = listener => {
      localeListeners.add(listener)
      return () => {
        localeListeners.delete(listener)
      }
    }
    const getLocaleVersion = () => localeVersion
    const useLocaleTick = () => {
      React.useSyncExternalStore(subscribeLocale, getLocaleVersion, getLocaleVersion)
    }

    /** Radar glyph used by the sidebar entry. */
    function RadarIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 20
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        'aria-hidden': true,
        style: { display: 'block' },
      },
      h('circle', { cx: 12, cy: 12, r: 9.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, opacity: 0.45 }),
      h('circle', { cx: 12, cy: 12, r: 5.4, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, opacity: 0.7 }),
      h('path', { d: 'M12 12 L18.2 5.8', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
      h('circle', { cx: 16.6, cy: 7.4, r: 1.6, fill: 'currentColor' }),
      h('circle', { cx: 8.4, cy: 15.6, r: 1, fill: 'currentColor', opacity: 0.85 }))
    }

    /** Larger glyph for the empty and error states. */
    function RadarMark() {
      return h(RadarIcon, { size: 44 })
    }

    /** Translate one Host stop code, falling back to the recorded text. */
    function stopLabel(round, runStopCode) {
      const code = round?.stopCode ?? runStopCode
      if (typeof code === 'string' && code !== '') {
        const key = `panel.stop.${code}`
        const text = t(key)
        if (text !== key) return text
      }
      return round?.stop ?? ''
    }

    /** Localized variant label. */
    function variantLabel(variant) {
      const key = `panel.variant.${variant?.id ?? ''}`
      const text = t(key)
      return text === key ? String(variant?.label ?? '') : text
    }

    /** HH:MM:SS for one trajectory timestamp. */
    function clock(at) {
      const date = new Date(typeof at === 'number' ? at : Date.now())
      const pad = value => String(value).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** Score bar width without trusting untrusted numbers. */
    function scoreWidth(value) {
      const number = typeof value === 'number' && Number.isFinite(value) ? value : 0
      return `${Math.max(0, Math.min(100, number * 100))}%`
    }

    /** Format a possibly missing numeric score. */
    function fixed(value, digits = 2) {
      return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—'
    }

    /** Accept only absolute http(s) URLs as links. */
    function httpUrl(value) {
      if (typeof value !== 'string' || value === '') return undefined
      try {
        const url = new URL(value)
        return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined
      } catch {
        return undefined
      }
    }

    /** Localized badge text for one collected source. */
    function sourceStatusLabel(source) {
      if (source?.status === 'fetched') return t('panel.sourceFetched')
      if (source?.status === 'failed') return t('panel.sourceFailed')
      return t('panel.sourceSnippet')
    }

    /** The trajectory panel rendered in the `main` slot under key "radar". */
    function RadarPanel() {
      useLocaleTick()
      const [snapshot, setSnapshot] = React.useState(null)
      const [error, setError] = React.useState('')
      const [selectedId, setSelectedId] = React.useState(null)
      const [copied, setCopied] = React.useState(false)
      const alive = React.useRef(true)

      const load = React.useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/state`, { cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const data = await response.json()
          if (!alive.current) return
          setSnapshot(previous => (previous !== null && JSON.stringify(previous) === JSON.stringify(data) ? previous : data))
          setError('')
        } catch (failure) {
          if (!alive.current) return
          setError(String(failure?.message ?? failure))
        }
      }, [])

      React.useEffect(() => {
        alive.current = true
        load()
        const timer = window.setInterval(load, 2000)
        return () => {
          alive.current = false
          window.clearInterval(timer)
        }
      }, [load])

      const runs = Array.isArray(snapshot?.runs) ? snapshot.runs.filter(run => run && run.subagent !== true) : []
      const active = runs.find(run => run.id === selectedId) ?? runs[0] ?? null
      const settings = snapshot?.settings ?? {}
      const sources = active !== null && Array.isArray(active.sources) ? active.sources : []
      const disabled = snapshot !== null && snapshot.enabled === false
      const disabledNotice = disabled ? h('p', { className: 'dradar-alert' }, t('panel.disabled')) : null

      const copyJson = async () => {
        if (active === null) return
        try {
          await navigator.clipboard.writeText(JSON.stringify(active, null, 2))
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        } catch {
          setCopied(false)
        }
      }

      const statusBadge = active === null
        ? null
        : h('span', {
            className: `dradar-status-badge ${active.status === 'miss' ? 'is-miss' : 'is-hit'}`,
            title: stopLabel(active.rounds?.[active.rounds.length - 1], active.stopCode),
          },
          h('span', { className: 'dradar-status-dot' }),
          active.status === 'miss' ? t('panel.status.miss') : t('panel.status.hit'))

      const head = h('header', { className: 'dradar-head' },
        h('div', { className: 'dradar-title' },
          h('span', { className: 'dradar-title-icon' }, h(RadarMark)),
          h('div', null,
            h('h1', { className: 'dradar-h1' },
              t('panel.title'),
              statusBadge),
            h('p', { className: 'dradar-sub' },
              t('panel.subtitle'),
              ' · ',
              t('panel.mode'),
              active === null ? null : ` · ${t('panel.sources')} ${sources.length}`))),
        h('div', { className: 'dradar-head-actions' },
          h('span', { className: `dradar-dot ${error === '' ? 'is-good' : 'is-bad'}` }, error === '' ? t('panel.connected') : t('panel.disconnected')),
          h('button', { type: 'button', className: 'dradar-btn', onClick: load }, t('panel.refresh')),
          h('button', { type: 'button', className: 'dradar-btn', onClick: copyJson, disabled: active === null }, copied ? t('panel.copied') : t('panel.copy'))))

      if (snapshot === null) {
        return h('div', { className: 'dradar-root' }, head,
          h('div', { className: 'dradar-state' },
            error === ''
              ? h('p', null, t('panel.loading'))
              : h('div', { className: 'dradar-state-body' },
                  h('p', null, `${t('panel.error')}：${error}`),
                  h('button', { type: 'button', className: 'dradar-btn', onClick: load }, t('panel.retry')))))
      }

      if (active === null) {
        return h('div', { className: 'dradar-root' }, head,
          h('div', { className: 'dradar-empty' },
            h('div', { className: 'dradar-empty-mark' }, h(RadarMark)),
            h('h2', { className: 'dradar-empty-title' }, t('panel.emptyTitle')),
            h('p', { className: 'dradar-empty-body' }, t('panel.emptyBody')),
            disabledNotice,
            h('p', { className: 'dradar-hint' },
              `${t('panel.settings')}：${t('panel.threshold')} ${fixed(settings.thresholdBase)} → ${fixed(settings.thresholdCap)} · ${t('panel.maxSim')} ≥ ${fixed(settings.thresholdHit)} · ${t('panel.rounds')} ≤ ${settings.maxRounds ?? 4} · ${settings.budgetMs ?? 0} ms · ${t('panel.fetched')} ≤ ${(settings.fetchRound1 ?? 0) * (settings.collectRounds ?? 2)}`)))
      }

      const overview = h('section', { className: 'dradar-overview' },
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.query')),
          h('span', {
            className: 'dradar-stat-value dradar-query-value',
            title: typeof active.query === 'string' ? active.query : '',
          }, active.query ?? '—')),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.rounds')),
          h('span', { className: 'dradar-stat-value' }, String(active.rounds?.length ?? 0))),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.maxSim')),
          h('span', { className: 'dradar-stat-value' }, fixed(active.finalMax))),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.candidates')),
          h('span', { className: 'dradar-stat-value' }, String(active.candidateCount ?? 0))),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.sources')),
          h('span', { className: 'dradar-stat-value' }, String(sources.length))),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.duration')),
          h('span', { className: 'dradar-stat-value' }, `${active.durationMs ?? 0} ms`)),
        h('div', { className: 'dradar-stat' },
          h('span', { className: 'dradar-stat-label' }, t('panel.stop')),
          h('span', { className: `dradar-stat-value ${active.status === 'miss' ? 'is-warn' : 'is-good'}` },
            stopLabel(active.rounds?.[active.rounds.length - 1], active.stopCode))))

      const roundCards = (Array.isArray(active.rounds) ? active.rounds : []).map(round =>
        h('article', { className: 'dradar-round', key: `r${round.round}` },
          h('div', { className: 'dradar-round-head' },
            h('span', { className: 'dradar-round-no' }, `${t('panel.round')} ${round.round}`),
            h('span', { className: 'dradar-chip' }, `${t('panel.threshold')} ${fixed(round.threshold)}`),
            h('span', { className: 'dradar-chip' }, `${t('panel.candidates')} ${round.candidates ?? 0}`),
            h('span', { className: 'dradar-chip' }, `${t('panel.newCandidates')} ${round.newCandidates ?? 0}`),
            h('span', { className: 'dradar-chip dradar-chip-strong' }, `${t('panel.maxSim')} ${fixed(round.maxSim)}`),
            round.rollback ? h('span', { className: 'dradar-chip is-warn' }, t('panel.rollback')) : null),
          h('div', { className: 'dradar-bar' }, h('span', { style: { width: scoreWidth(round.maxSim) } })),
          h('div', { className: 'dradar-variants' },
            (Array.isArray(round.variants) ? round.variants : []).map((variant, index) =>
              h('span', { className: 'dradar-variant', key: `v${index}`, title: variant.text ?? '' },
                `${variantLabel(variant)} · ${variant.passed ?? 0}/${variant.scored ?? 0}`))),
          h('div', { className: 'dradar-meta' },
            h('span', null, `${t('panel.keywords')}：${Array.isArray(round.keywords) && round.keywords.length > 0 ? round.keywords.join(' / ') : t('panel.noKeywords')}`),
            Array.isArray(round.slots) && round.slots.length > 0
              ? h('span', null, `${t('panel.slots')}：${round.slots.join(' / ')}`)
              : null,
            typeof round.signature === 'string' && round.signature !== ''
              ? h('span', null, `${t('panel.signature')}：${round.signature}`)
              : null,
            Array.isArray(round.entities) && round.entities.length > 0
              ? h('span', null, `${t('panel.entities')}：${round.entities.join(' / ')}`)
              : null,
            h('span', null, `${t('panel.collection')}：${t('panel.searches')} ${round.collection?.searches ?? 0} · ${t('panel.results')} ${round.collection?.results ?? 0} · ${t('panel.fetched')} ${round.collection?.fetched ?? 0} ${t('panel.pages')} · +${round.collection?.added ?? 0}`),
            h('span', null, `${t('panel.coarse')}：${round.coarse?.enabled ? t('panel.coarseOn') : t('panel.coarseOff')}${round.coarse?.fellBack ? ` · ${t('panel.coarseFallback')}` : ''}`),
            h('span', null, `${t('panel.edges')} ${round.edges ?? 0}`),
            h('span', null, `${t('panel.delta')} ${round.delta === null || round.delta === undefined ? '—' : `${round.delta > 0 ? '+' : ''}${fixed(round.delta)}`}`)),
          round.stop ? h('p', { className: 'dradar-stop' }, `${t('panel.stop')}：${stopLabel(round, null)}`) : null))

      const bestList = (Array.isArray(active.best) ? active.best : []).map((item, index) => {
        const href = httpUrl(item.url)
        return h('li', { className: 'dradar-best-row', key: `b${index}` },
          h('div', { className: 'dradar-best-head' },
            h('span', { className: 'dradar-rank' }, String(index + 1)),
            h('strong', { className: 'dradar-best-title' }, item.title ?? ''),
            h('span', { className: 'dradar-score' }, fixed(item.sim))),
          h('p', { className: 'dradar-best-meta' },
            `${t('panel.source')}：${item.source ?? '—'}`,
            Array.isArray(item.hits) && item.hits.length > 0 ? ` · ${t('panel.hits')}：${item.hits.join('、')}` : ''),
          href !== undefined
            ? h('p', { className: 'dradar-best-meta' },
                h('a', { className: 'dradar-link', href, target: '_blank', rel: 'noreferrer noopener' }, item.url))
            : null,
          h('p', { className: 'dradar-snippet' }, item.snippet ?? ''))
      })

      const sourceItems = sources.slice(0, 12)
      const sourceSection = h('section', { className: 'dradar-section' },
        h('h2', { className: 'dradar-h2' }, `${t('panel.sources')}（${sources.length}）`),
        sourceItems.length === 0
          ? h('p', { className: 'dradar-hint' }, t('panel.sourcesEmpty'))
          : h('div', { className: 'dradar-sources' },
              sourceItems.map((source, index) => {
                const href = httpUrl(source.url)
                const title = source.title || source.url || '—'
                return h('div', { className: 'dradar-source', key: source.url || `s${index}` },
                  h('span', { className: `dradar-source-status ${source.status === 'fetched' ? 'is-fetched' : source.status === 'failed' ? 'is-failed' : ''}` }, sourceStatusLabel(source)),
                  href !== undefined
                    ? h('a', { className: 'dradar-source-title', href, target: '_blank', rel: 'noreferrer noopener', title: source.url }, title)
                    : h('span', { className: 'dradar-source-title' }, title),
                  h('span', { className: 'dradar-source-host' }, source.source ?? ''))
              })))
      const collectionErrors = active.collection && Array.isArray(active.collection.errors) ? active.collection.errors : []
      const collectionErrorHint = collectionErrors.length > 0
        ? h('p', { className: 'dradar-hint' }, `${t('panel.webErrors')}：${collectionErrors.slice(0, 2).join('；')}`)
        : null
      const missHint = active.status === 'miss'
        ? h('p', { className: 'dradar-hint' }, `${t('panel.missHint')} ${fixed(settings.returnFloor)}${t('panel.missHintTail')}`)
        : null

      const memory = active.memory && typeof active.memory === 'object' ? active.memory : null
      const memoryHits = memory !== null && Array.isArray(memory.hits) ? memory.hits : []
      const memorySection = memory === null || memory.enabled === false
        ? null
        : h('section', { className: 'dradar-section' },
            h('h2', { className: 'dradar-h2' }, `${t('panel.memory')}（${memoryHits.length}）`),
            memoryHits.length === 0
              ? h('p', { className: 'dradar-hint' }, t('panel.memoryNone'))
              : h('div', { className: 'dradar-sources' },
                  memoryHits.map((item, index) =>
                    h('div', { className: 'dradar-source', key: `m${index}` },
                      h('span', { className: 'dradar-source-status is-fetched' }, t('panel.memoryHits')),
                      h('span', { className: 'dradar-source-title' }, item.title ?? ''),
                      h('span', { className: 'dradar-source-host' }, fixed(item.sim))))),
            memory.skippedWeb ? h('p', { className: 'dradar-hint' }, t('panel.memorySkip')) : null)

      const history = runs.length > 1
        ? h('section', { className: 'dradar-history' },
            h('h2', { className: 'dradar-h2' }, t('panel.history')),
            h('div', { className: 'dradar-history-list' },
              runs.map(run =>
                h('button', {
                  type: 'button',
                  key: run.id,
                  className: `dradar-run ${run.id === active.id ? 'is-active' : ''}`,
                  'aria-current': run.id === active.id ? 'true' : undefined,
                  title: typeof run.query === 'string' ? run.query : '',
                  onClick: () => setSelectedId(run.id),
                },
                h('span', { className: `dradar-status ${run.status === 'miss' ? 'is-miss' : 'is-hit'}` },
                  run.status === 'miss' ? t('panel.status.miss') : t('panel.status.hit')),
                h('span', { className: 'dradar-run-query' }, run.query ?? ''),
                h('span', { className: 'dradar-run-time' }, clock(run.at))))))
        : null

      return h('div', { className: 'dradar-root' },
        head,
        h('div', { className: 'dradar-body' },
          error !== '' ? h('p', { className: 'dradar-alert' }, `${t('panel.error')}：${error}`) : null,
          disabledNotice,
          overview,
          missHint,
          memorySection,
          sourceSection,
          collectionErrorHint,
          h('section', { className: 'dradar-section' },
            h('h2', { className: 'dradar-h2' }, t('panel.variants')),
            h('div', { className: 'dradar-chips' },
              (Array.isArray(active.variants) ? active.variants : []).map((id, index) =>
                h('span', { className: 'dradar-chip', key: `ov${index}` }, variantLabel({ id }))))),
          h('section', { className: 'dradar-section' },
            h('h2', { className: 'dradar-h2' }, t('panel.rounds')),
            roundCards),
          bestList.length > 0
            ? h('section', { className: 'dradar-section' },
                h('h2', { className: 'dradar-h2' }, t('panel.best')),
                h('ol', { className: 'dradar-best-list' }, bestList))
            : null,
          history,
          h('p', { className: 'dradar-hint' },
            `${t('panel.settings')}：${t('panel.threshold')} ${fixed(settings.thresholdBase)} → ${fixed(settings.thresholdCap)}（+${fixed(settings.thresholdStep)}/轮） · ${t('panel.maxSim')} ≥ ${fixed(settings.thresholdHit)} · ${t('panel.rounds')} ≤ ${settings.maxRounds ?? 4} · ${settings.budgetMs ?? 0} ms`)))
    }

    const CSS = `
.dradar-root {
  height: 100%;
  min-height: 100%;
  overflow: auto;
  box-sizing: border-box;
  padding: 20px 28px 56px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 13px;
  line-height: 1.55;
}
.dradar-body, .dradar-head, .dradar-state, .dradar-empty { max-width: 980px; margin: 0 auto; }
.dradar-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-bottom: 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dradar-title { display: flex; align-items: center; gap: 12px; }
.dradar-title-icon { display: inline-flex; color: var(--dsw-alias-brand-primary); }
.dradar-h1 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: .2px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dradar-status-badge { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; padding: 1px 8px; font-size: 11px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dradar-status-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; background: var(--dsw-alias-state-idle-primary); }
.dradar-status-badge.is-hit .dradar-status-dot { background: var(--dsw-alias-state-success-primary); }
.dradar-status-badge.is-miss .dradar-status-dot { background: var(--dsw-alias-state-warn-primary); }
.dradar-sub { margin: 3px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dradar-dot { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-dot::before { content: '●'; margin-right: 5px; font-size: 9px; vertical-align: 1px; }
.dradar-dot.is-good::before { color: var(--dsw-alias-state-success-primary); }
.dradar-dot.is-bad::before { color: var(--dsw-alias-state-warn-primary); }
.dradar-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 5px 11px; font-size: 12px; cursor: pointer; font-family: inherit; }
.dradar-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
.dradar-btn:disabled { opacity: .5; cursor: default; }
.dradar-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 10px; margin: 18px 0 4px; }
.dradar-stat { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 9px 12px; min-width: 0; }
.dradar-stat-label { display: block; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.dradar-stat-value { display: block; margin-top: 2px; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dradar-query-value { font-weight: 500; font-size: 13px; }
.dradar-stat-value.is-good { color: var(--dsw-alias-state-success-primary); }
.dradar-stat-value.is-warn { color: var(--dsw-alias-state-warn-primary); }
.dradar-section { margin-top: 20px; }
.dradar-h2 { margin: 0 0 10px; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dradar-chips, .dradar-variants { display: flex; flex-wrap: wrap; gap: 6px; }
.dradar-chip { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 999px; padding: 2px 9px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-chip-strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dradar-chip.is-warn { color: var(--dsw-alias-state-warn-primary); }
.dradar-round { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; }
.dradar-round-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.dradar-round-no { font-weight: 600; margin-right: 2px; }
.dradar-bar { height: 6px; border-radius: 999px; background: transparent; border: 1px solid var(--dsw-alias-border-l2); box-sizing: border-box; margin: 10px 0; overflow: hidden; }
.dradar-bar > span { display: block; height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width .3s ease; }
.dradar-meta { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-top: 9px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-stop { margin: 9px 0 0; font-size: 12px; color: var(--dsw-alias-state-warn-primary); }
.dradar-best-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.dradar-best-row { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 12px; padding: 11px 14px; }
.dradar-best-head { display: flex; align-items: baseline; gap: 9px; }
.dradar-rank { width: 20px; height: 20px; border-radius: 50%; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.dradar-best-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.dradar-score { font-variant-numeric: tabular-nums; color: var(--dsw-alias-brand-primary); font-weight: 600; }
.dradar-best-meta { margin: 4px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-snippet { margin: 6px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
.dradar-history-list { display: flex; flex-direction: column; gap: 6px; }
.dradar-run { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 9px; padding: 7px 11px; font-size: 12px; cursor: pointer; font-family: inherit; }
.dradar-run:hover { border-color: var(--dsw-alias-brand-primary); }
.dradar-run.is-active { border-color: var(--dsw-alias-brand-primary); }
.dradar-btn:focus-visible, .dradar-run:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dradar-status { color: var(--dsw-alias-label-primary); flex: none; }
.dradar-status::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 1px; background: var(--dsw-alias-state-idle-primary); }
.dradar-status.is-hit::before { background: var(--dsw-alias-state-success-primary); }
.dradar-status.is-miss::before { background: var(--dsw-alias-state-warn-primary); }
.dradar-run-query { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dradar-run-time { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; flex: none; }
.dradar-hint { margin: 14px 0 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.dradar-sources { display: flex; flex-direction: column; gap: 6px; }
.dradar-source { display: flex; align-items: center; gap: 8px; min-width: 0; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 9px; padding: 7px 11px; font-size: 12px; }
.dradar-source-status { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; padding: 0 7px; }
.dradar-source-status.is-fetched { color: var(--dsw-alias-state-success-primary); }
.dradar-source-status.is-failed { color: var(--dsw-alias-state-warn-primary); }
.dradar-source-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); text-decoration: none; }
a.dradar-source-title:hover { text-decoration: underline; }
.dradar-source-host { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dradar-link { color: var(--dsw-alias-brand-primary); text-decoration: none; word-break: break-all; }
.dradar-link:hover { text-decoration: underline; }
.dradar-alert { margin: 16px 0 0; padding: 8px 12px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: 8px; font-size: 12px; color: var(--dsw-alias-state-warn-primary); }
.dradar-empty, .dradar-state { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 72px 20px; gap: 6px; }
.dradar-empty-mark { color: var(--dsw-alias-state-idle-primary); margin-bottom: 6px; }
.dradar-empty-title { margin: 0; font-size: 15px; font-weight: 600; }
.dradar-empty-body { margin: 0; max-width: 520px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dradar-state-body { display: flex; flex-direction: column; align-items: center; gap: 10px; }
@media (max-width: 860px) {
  .dradar-overview { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 560px) {
  .dradar-root { padding: 14px 14px 40px; }
  .dradar-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion: reduce) {
  .dradar-bar > span { transition: none; }
}
`

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'radar: dictionaries')
        ctx.effect(() => ctx.locale.subscribe(() => bumpLocale()), 'radar: locale tick')
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = '@local/dsh-radar'
          tag.dataset.pluginCss = '@local/dsh-radar/client.css'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'radar: stylesheet')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'radar',
          order: 20,
          label: () => t('entry.label'),
        }, RadarIcon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'radar',
        }, RadarPanel))

        // Watch the Host's panel-open counter so saying "雷达轨迹" expands the
        // panel without the user clicking the sidebar entry.
        ctx.effect(() => {
          let last = null
          let stopped = false
          const tick = async () => {
            if (stopped) return
            try {
              const response = await fetch(`${ROUTE}/open`, { cache: 'no-store' })
              if (!response.ok) return
              const data = await response.json()
              if (typeof data.rev !== 'number') return
              if (last === null) {
                last = data.rev
                return
              }
              if (data.rev > last) {
                last = data.rev
                ctx.layout.selectPanel('radar')
              }
            } catch {
              // The Host may restart; the next tick reconnects.
            }
          }
          tick()
          const timer = window.setInterval(tick, 1500)
          return () => {
            stopped = true
            window.clearInterval(timer)
          }
        }, 'radar: open watcher')
      },
    }
  },
})



