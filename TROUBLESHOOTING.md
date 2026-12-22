# 故障排查：更新插件后 DSH 客户端不可用

> 适用于 **dsh-radar 1.1.0 → 1.1.1**。一句话：1.1.0 注入系统提示词时漏了 `order` 字段，DSH 写入会话时序列化失败；升级到 1.1.1 即可；已经中招的话先在插件页**关闭雷达**就恢复。

## 出问题就两步：先关插件，再让 DSH 自己修

不用手动改 JSON，也不需要重装整个 DSH——**让 DSH 自己修**。

1. **先关插件**：DSH → 设置 → 插件（Plugins）→ 关闭“雷达式迭代检索 / Radar iterative retrieval”（行 id `radar`）。客户端立刻恢复对话；如果界面进不去，见下文[第 1 步的手动移除方法](#第-1-步停用雷达立刻恢复)。
2. **让 DSH 自己修**：新开一个 DSH 会话，把下面整段提示词原样发给它。它会自己读源码、确认根因、修复 `AssembledSection`、做隔离回归，确认通过后才重新挂载。

```text
你正在修复 DeepSeek Harness（DSH，当前为 0.3.0-rc.4）profile 中的一个插件故障。用户已按提示禁用 dsh-radar；在完成隔离验证之前，不要重新挂载它。

【故障背景，仅作线索，须自行核实】
- 插件：@local/dsh-radar 1.1.0；源码仓库 https://github.com/159-ma/Deepseek-Harness-Plugins，本地通常位于 %DSH_HOME%\plugin-sources\Deepseek-Harness-Plugins\dsh-radar。
- 启用后当前消息可正常返回，但下一条人类消息在 system-prompt/assemble 之后失败，约 10 秒（雷达 budgetMs）后抛错：
  session event "system/message" carries non-JSON-serializable data
- 怀疑根因：插件在 system-prompt/assemble waterfall 中向 sections 追加了 {name, text}，缺少 AssembledSection 要求的有限数值 order；DSH 的 assembleSystemAdmission → appendSection → Session.append('system/message') → snapshotJsonValue 无损 JSON 序列化校验因此失败。

【任务】
1. 读取当前 DSH 版本、profile 的 package.json / cordis.patch.yml、插件 index.js / radar-core.js 与 DSH 的 system-prompt、session-store 源码，独立确认根因，不要只相信上述怀疑。
2. 修复：使注入的 section 成为完整、可无损 JSON 序列化的 AssembledSection（建议 order=20000、interpolate=false、complete=false；按 name 去重；不得含 undefined 字段）。同时检查 textOf() 是否把 DSH 附加的 <system-reminder>…</system-reminder> 文本带入检索 query；若是，剥离后只使用人类正文。核对 cordis.patch.yml 的 budgetMs≤5000、web 超时与抓取预算是否合理。
3. 在独立 DSH_HOME（临时目录，不污染日常 profile）与 headless profile 下做回归：本地启动 Anthropic Messages 兼容的 SSE 假模型服务，设置 DEEPSEEK_API_KEY 占位值与 DEEPSEEK_BASE_URL。需覆盖：修复前能复现该报错；修复后首轮雷达注入、同会话多轮、system/message 的替换更新（The following replaces the earlier instructions from context:dsh-radar.）、"雷达轨迹" 触发、记忆命中均 exit 0 且 stderr 无异常。
4. 验证通过后再挂载：plugin_manager set_bundle target=@local/dsh-radar enabled=true；确认 application=applied、list_plugins 中 include:radar 为 active；确认未认证 GET /dsh-radar/state 返回 401（路由存在、鉴权正常）。
5. 更新仓库文档 README / CHANGELOG / TROUBLESHOOTING.md（根因、修复、完整自救与回滚步骤），注明已在 DSH 0.3.0-rc.4 实测。
6. 汇报：根因证据、改动文件、验证命令与输出摘要、回滚方法（Settings → Plugins 关闭雷达，或从 dsh.profile.bundles 移除 @local/dsh-radar）。

【约束】
- 不要删除用户的会话或记忆数据。
- 未通过隔离验证前，不要把有风险的 Host 代码挂到日常 profile。
- 不确定之处先做最小、可验证、可回滚的修改。
```

> 提示词里的关键术语：`system-prompt/assemble` waterfall、`AssembledSection`、有限数值 `order`、`Session.append('system/message')`、`snapshotJsonValue` 无损 JSON 序列化、独立 `DSH_HOME`、`headless` profile、Anthropic Messages 兼容 SSE 假模型端点、`plugin_manager set_bundle`。

下面是更详细的人工步骤与原因说明，供复查或 DSH 不可用时使用。

## 现象

- 安装 / 更新并启用 `dsh-radar` 1.1.0 后，**当前这条消息还能正常回复**；但**下一条人类消息**发出后，约 10 秒（雷达的检索预算跑完）整轮突然结束。
- 报错原文（会话日志 / 终端）：

  ```text
  session event "system/message" carries non-JSON-serializable data
  ```

- 之后同一会话继续发消息仍然失败；界面看起来就像“DSH 直接不好用了”。
- 与网络好坏无关：即使联网检索一条都没拿到（status=miss）也会触发。
- 根因在插件这一侧的提示词注入结构，不在账号、模型、网络或会话数据。

## 根因

DSH 的 `system-prompt/assemble` 钩子返回的 `sections` 是 `AssembledSection[]`，每一项需要：

| 字段 | 要求 |
| --- | --- |
| `name` | 唯一、非空，如 `context:dsh-radar` |
| `order` | **有限数值**；决定段落相对顺序（内置段落最大到约 10200） |
| `text` | 字符串 |
| `interpolate` | 可选布尔；为 `false` 时不按 `{{变量}}` 展开 |
| `complete` | 可选布尔 |

`dsh-radar 1.1.0` 的 `index.js` 在注入时只追加了：

```js
return { ...base, sections: [...sections, { name: 'context:dsh-radar', text }] }
```

缺少 `order`。DSH 0.3.0-rc.4 把段落写入 Session 时，`assembleSystemAdmission()` → `appendSection()` 会复制 `order: section.order`（即 `undefined`）到 `system/message` 的 `source.sections`；`Session.append('system/message', …)` 用 `snapshotJsonValue()` 做无损 JSON 快照，含 `undefined` 属性的对象无法无损还原 → 返回 `undefined` → 抛出上面的错误。于是**下一条消息在开始前就失败**，看起来像客户端坏了。

顺带的第二个问题：`textOf()` 会把用户消息里的所有 text 块拼在一起，包括 DSH 自动附加的 `<system-reminder>…</system-reminder>`（工作目录、时间、技能提示等）。这些提醒会把检索 query 冲淡：同一句 `N-J90 键盘 逆向` 原本能命中 1 条记忆（相似度 0.89），带提醒后变成 0 条。

## 完整修复（已包含在 1.1.1）

### 1. 注入完整的 `AssembledSection`

`dsh-radar/index.js`：

```js
const RADAR_SECTION_NAME = 'context:dsh-radar'
const RADAR_SECTION_ORDER = 20000

const sections = Array.isArray(base.sections)
  ? base.sections.filter(section => section?.name !== RADAR_SECTION_NAME)
  : []
const section = {
  name: RADAR_SECTION_NAME,
  order: RADAR_SECTION_ORDER,          // 必须是有限数值，放在内置段落之后
  text: typeof text === 'string' ? text : String(text),
  interpolate: false,                  // 网页文本里的 {{...}} 不能当提示词变量解析
  complete: false,
}
return { ...base, sections: [...sections, section] }
```

- `order: 20000` 让雷达段落排在内置段落之后（内置最大约 10200）。
- `interpolate: false` 防止抓取到的网页正文里出现 `{{...}}` 时被当成未知提示词变量而报错。
- 过滤同名段落，避免重复 `name` 触发 `duplicate assembled prompt section`。

### 2. 剥离 `<system-reminder>` 再检索

`dsh-radar/index.js`：

```js
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gi

const text = block.text.replace(SYSTEM_REMINDER, '').trim()
if (text !== '') parts.push(text)
```

检索、记忆匹配只用真正的人类提问文字，不再被系统提醒稀释。

### 3. 收紧延迟预算（性能）

检索发生在 `system-prompt/assemble` 里，会挡住这一轮模型请求，所以 `dsh-radar/cordis.patch.yml` 的仓库配置调紧了：

| 参数 | 代码默认 | 1.1.1 仓库配置 |
| --- | --- | --- |
| `budgetMs` | 10000 | **5000** |
| `maxRounds` | 4 | **3** |
| `web.searchTimeoutMs` | 8000 | **4000** |
| `web.fetchTimeoutMs` | 7000 | **3500** |
| `web.fetchRound1` | 4 | **3** |
| `web.fetchLater` | 2 | **1** |
| `web.maxFetches` | 8 | **5** |
| `web.searchMaxResults` | 5 | **4** |

触发雷达的提问最多多等 5 秒（之前是 10 秒），抓取量也更少。想更保守可继续降 `budgetMs`，想检索更充分可把它调回 10000（在 profile 的 `cordis.patch.yml` 里按 id `radar` 覆盖 config 即可）。

### 4. 版本与文档

- `dsh-radar/package.json`：`1.1.0` → `1.1.1`。
- `CHANGELOG.md` 记录本次修复；本文件随仓库发布。

## 已经被 1.1.0 弄坏了？按这个顺序处理

先恢复客户端，再更新插件，最后验证。

### 第 1 步：停用雷达（立刻恢复）

打开 DSH → **设置 → 插件（Plugins）** → 找到“雷达式迭代检索 / Radar iterative retrieval”（行 id `radar`，模块 `@local/dsh-radar`）→ **关闭 / Disable**。

界面进不去或无效时，手动把它从 profile 的 bundle 选择里去掉（先退出 DSH，备份文件）：

1. 打开 `%DSH_HOME%\profiles\<profile>\package.json`（桌面版通常 profile 是 `desktop`：`C:\Users\<你>\.dsh\profiles\desktop\package.json`）；
2. 在 `dsh.profile.bundles` 这个数组里删掉 `"@local/dsh-radar"` 这一项（`dependencies` 里的那行可以留着，不影响）；
3. 保存并启动 DSH；
4. 打开原来的会话再发一句，应该已经正常。出错的旧 turn 记录仍留在日志里，但不再阻塞后续对话。

> 只是想让雷达暂时闭嘴的话，也可以把 `radar` 行的 `config.enabled` 设为 `false`；不过在客户端已经进不去的情况下，上面“从 bundles 移除”最直接。

### 第 2 步：升级到 1.1.1

按你的安装方式任选其一：

- **链接的本地仓库 / git clone**：在仓库目录执行 `git pull`（仓库现在已是 1.1.1）；
- **插件页添加的文件夹**：在 Settings → Plugins → Add plugin 重新选择 `dsh-radar/` 文件夹（或在插件页更新 / 重新启用）；
- **让 agent 处理**：`plugin_manager` → `install_bundle`，`target` 填 `dsh-radar` 文件夹的绝对路径。

升级后把雷达重新启用；如果是本地链接源码，更新后先在插件页关闭再启用（或重启 DSH）让新的 Host 代码生效。

### 第 3 步：验证真的好了

1. **新开一个会话**（旧会话也可以再试）；
2. 发一句会触发检索的问题，例如 `帮我查一下小米17主摄参数`：
   - 修复前：约 10 秒后 `session event "system/message" carries non-JSON-serializable data`；
   - 修复后：正常回复，即使检索没命中也能正常回答；
3. 再发 `雷达轨迹`，侧边栏应打开轨迹面板；
4. 回看会话日志，不再出现上述错误；
5. 在插件页确认版本是 **1.1.1**（或者看 `dsh-radar/package.json` 的 `"version"`）。

### 第 4 步：如果还是不行（彻底移除雷达）

- 插件页里移除该插件（或 `plugin_manager` 的 `remove_bundle`，`target: "@local/dsh-radar"`）；
- 确认 `dsh.profile.bundles` 里没有 `@local/dsh-radar`；
- 重启 DSH。

## 维护者回归验证（怎么证明修好了）

用**独立 `DSH_HOME`**（不要用日常 profile）和 `headless` profile 跑真实 DSH 0.3.0-rc.4，再起一个本地假的 Anthropic Messages 兼容服务（发 SSE 返回固定文本）作为 `DEEPSEEK_BASE_URL`：

1. 不装雷达：`dsh --profile headless "你好"` → exit 0，打印固定回复；
2. 装上有问题的 1.1.0 并启用：发 `帮我查一下小米17主摄参数` → exit 1 + 上面那条错误（复现）；
3. 换成 1.1.1：同样提问 → exit 0；抓到的模型请求 system 里出现 `<radar-retrieval status="miss" ...>...</radar-retrieval>`；
4. 用 `--json` 拿到 sessionId，`--session-id` 再发一句 → exit 0；雷达结果不同时，请求 messages 里出现 `system` 角色的 `The following replaces the earlier instructions from context:dsh-radar.` 更新；
5. 发 `雷达轨迹` → exit 0，产生 `radar-trajectory` 注入；
6. 问 `N-J90 键盘 逆向` → 注入里的 `memory="1"` 命中（提醒文字已被剥离）。

只有以上通过后，才把插件重新挂到日常 profile（`plugin_manager` → `set_bundle`，`enabled: true`）并确认 `application: applied`。

## 以后怎么避免同类问题

- 任何插件往 `system-prompt/assemble` 加 section，必须返回字段完整的 `AssembledSection`（至少 `name`、有限数值 `order`、字符串 `text`），且对象里不要留 `undefined` 字段。DSH 会把它写进会话日志并做无损 JSON 序列化校验。
- 改 Host 代码后先在隔离 `DSH_HOME` 里验证再挂载；不要只看内存里的检索函数测试结果。
- 更新插件后如果 DSH 异常：先看错误原文 → 禁用最近更新的插件 → 新建会话复测 → 再排查插件代码。

## English TL;DR

Enabling `dsh-radar` 1.1.0 makes the **next** prompt fail in DSH 0.3.0-rc.4 with `session event "system/message" carries non-JSON-serializable data`. Cause: the injected prompt section had only `{name, text}` and no finite `order`, so DSH could not losslessly JSON-serialize the persisted system message. **Fix (1.1.1):** inject a complete `AssembledSection` (`order: 20000`, `interpolate: false`, `complete: false`), strip `<system-reminder>` envelopes from the retrieval query, and tighten the retrieval budget (`budgetMs: 5000`). **If you are stuck:** Settings → Plugins → disable "Radar iterative retrieval", start a new chat, pull/update to 1.1.1, re-enable, then ask a concrete question to verify.
