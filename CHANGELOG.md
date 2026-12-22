# Changelog

## dsh-radar

### 1.1.1 — 2026-12-22

- **修复：启用后下一条消息报 `session event "system/message" carries non-JSON-serializable data`，DSH 看起来直接不可用。** `system-prompt/assemble` 里追加的 section 只有 `name` / `text`，缺少必需的有限数值 `order`；DSH 0.3.0-rc.4 把它写入 Session 时无法无损 JSON 序列化。现注入完整 `AssembledSection`（`order: 20000`、`interpolate: false`、`complete: false`），并过滤同名 section。完整原因、代码与自救步骤见根目录 [TROUBLESHOOTING.md](TROUBLESHOOTING.md)。
- `textOf()` 在检索前剥离 DSH 附加的 `<system-reminder>…</system-reminder>` 包裹，记忆命中不再被系统提醒冲淡（示例 `N-J90 键盘 逆向`：0 → 1 条，0.89）。
- `cordis.patch.yml` 收紧延迟预算：`budgetMs` 10000 → 5000、`maxRounds` 4 → 3、`web.searchTimeoutMs` 4000、`fetchTimeoutMs` 3500、`maxFetches` 5、`searchMaxResults` 4、`fetchRound1` 3、`fetchLater` 1。检索发生在提示词组装阶段，最多多等 5 秒。
- 已在 DSH 0.3.0-rc.4 的隔离 headless profile + 本地假模型上回归：修复前 exit 1 复现；修复后首轮、多轮/替换、`雷达轨迹`、记忆命中均 exit 0。

### 1.1.0 — 2026-12-02

- **记忆优先**：每次提问先用本机持久记忆检索一遍；回忆型问题（"上次…""弄好了吗"）命中且分数 ≥ `memory.skipWebAt` 时直接跳过联网。
- **序码检索**：新增 `codes.js`，用 `Intl.Segmenter` 分词、32 位词码组成有序序列，按槽位覆盖、相邻对覆盖、最长公共子序列计算结构分；品牌/型号/数字/英文/引号术语作为主体槽位硬约束。
- 打分加入结构分，普通与实体两套校准重新分配权重；每轮记录序码签名、主体槽位、槽位淘汰数。
- 轨迹面板显示记忆命中、序码签名、主体槽位、是否跳过联网。
- `/dsh-radar/state` 增加 `memory*` 设置项。
- 文档：README、`docs/DETAIL.md` 更新；新增 `docs/功能介绍.md`（含编码形式说明）。

### 1.0.0 — 2026-11

- 首个版本：关键词 + 词法向量 + SimHash 粗筛码，联网采集、四轮收窄、静默注入、轨迹面板。

## dsh-memory

### 1.3.0 — 2026-11-21

- 记忆改为全局存储（`%DSH_HOME%\memory`），删对话/删工作区不丢；旧版工作区 `.dsh-memory/` 自动迁移一次。
- 自动工作记录：每轮实事的请求、操作、状态、结果、原因。
- 历史导入：DSH 旧会话、DSH 日志、DeepSeek 导出 ZIP、ChatGPT/Claude `conversations.json`、纯文本。
- `memory_save` / `memory_search` / `memory_read` / `memory_forget` / `memory_import` 五个工具。
- 提示词索引：关键事实 + 最近工作记录，带字符预算。

### 更早版本

1.0.0 工作区存储；1.1.0 加入历史导入；1.2.0 过渡版本。详细变更未在本仓库保留。
