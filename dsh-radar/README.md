# @local/dsh-radar

Radar-style iterative retrieval for DeepSeek Harness.

**1.1.1 — memory first, then positional codes.** Each human prompt is turned
into an ordered *positional code* sequence (小米17主摄参数 → 小米=1f4t2if ·
17=n17 · 主摄=1ma6th6 · 参数=1im2lnz) and matched against the same encoding of
memory records and fetched pages. Matching happens on the code sequence, so two
sentences that share "17 / 主摄 / 参数" but name a different subject (小米 vs
苹果) are different sequences — shared words alone cannot carry the match. The
plugin searches the user's persistent memory first; when the question is a
recall question ("上次那个弄好了吗") and memory answers it, the web is skipped
entirely.

Pipeline per question:

1. **Memory pass** — read the memory store, encode the question and every
   record, keep the strongest memory hits. Local and instant.
2. **Compile** — keywords + lexical vector + code signature + subject slots
   (小米 / 17 / Ender-3 / quoted terms) + two rewrite variants.
3. **Collect** — unless memory already answered a recall question, emit the
   pulse to the web, fetch the most promising pages, build a per-question
   material index.
4. **Radar loop** — match → filter (threshold, keywords, subject slots,
   coarse code) → narrow → stop-or-requalify, at most four rounds.
5. **Inject** — memory hits first, then web candidates, as an extra
   system-prompt section during assembly (invisible in Chat).

Memory is read-only and never persisted by this plugin; the web corpus lives in
memory only.

The trajectory panel is registered as a sidebar entry (`雷达轨迹`) and stays
collapsed until the user opens it or says “雷达轨迹”.

- Host: `index.js` (claim hook, memory reader, web collector, async assembly injection, in-memory trajectory)
- Engine: `radar-core.js` (memory pass, compiler, async radar loop, stop controller, injection)
- Index: `kb.js` (material index, TF-IDF, SimHash coarse code, code-sequence scoring, HTML-to-text)
- Codes: `codes.js` (ICU word segmentation, stable word codes, subject slots, order-aware sequence similarity)
- Client: `client.js` (sidebar icon, trajectory panel with memory hits, sources, open watcher)

There is no embedding service in this environment, so retrieval runs in the
documented lexical + positional-code fallback mode. See `docs/DETAIL.md`
(Chinese) for usage, configuration, and limitations.

## ⚠️ 1.1.0 → 1.1.1: prompt-section serialization fix

Enabling 1.1.0 in DSH 0.3.0-rc.4 made the **next** prompt fail with
`session event "system/message" carries non-JSON-serializable data`. The
injected prompt section had only `{ name, text }` and no finite `order`, so DSH
could not losslessly JSON-serialize the persisted `system/message`.

1.1.1 injects a complete `AssembledSection` (`order: 20000`,
`interpolate: false`, `complete: false`), strips `<system-reminder>` envelopes
from the retrieval query, and tightens the retrieval budget in
`cordis.patch.yml` (`budgetMs: 5000`). **If you are already stuck:** disable
radar under Settings → Plugins, update to 1.1.1, re-enable it, then start a new
chat. Full guide (Chinese): [../TROUBLESHOOTING.md](../TROUBLESHOOTING.md).

## Install

A Host + Web client bundle with no dependencies and no build step.

1. In DSH open **Settings → Plugins → Add plugin** and select this folder.
2. Confirm the row "雷达式迭代检索 / Radar iterative retrieval" is enabled.
3. Ask a question with a concrete model number, brand, or English term; the
   retrieval runs silently. Say "雷达轨迹" or click the radar icon in the
   sidebar to see the trajectory panel.

The same steps work with `plugin_manager` `install_bundle` (target = absolute
path of this folder).

Requirements: search and page fetching go through DSH's `ctx.web` provider, so
the host must have a working web provider (the Desktop app ships one). The
plugin injects `agents`, `systemPrompt`, `web`; when a browser-facing `webServer`
exists it also registers the read-only `/dsh-radar/state` route. Without `web`
it stays inactive rather than failing. Memory-first search additionally reads
`$DSH_HOME/memory/memory.jsonl` (or `memory.dir` when configured); when that
file is absent the memory pass simply contributes nothing.
