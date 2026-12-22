# DSH Plugins · 雷达式迭代检索 + 持久记忆

给 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）写的两个本地插件：

- **雷达式迭代检索**：提问时先查记忆、再按需联网，逐轮匹配收窄，把最相关的资料静默交给模型。
- **持久记忆**：跨对话记住关键事实，并自动记录每一轮"做了什么、成没成、怎么成的、为什么没成"。

两个插件都不依赖第三方库、不需要构建，装上即用；所有数据留在本机。

> **⚠️ 更新 dsh-radar 后客户端报错？** 请使用 **1.1.1**。1.1.0 在 DSH 0.3.0-rc.4 上启用后，下一条消息会报 `session event "system/message" carries non-JSON-serializable data`；在插件页**关闭雷达**即可恢复。原因、修复代码与完整自救步骤见 **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)**。

## 插件一览

| 插件 | 版本 | 一句话 | 文档 |
| --- | --- | --- | --- |
| [dsh-radar](dsh-radar/) | 1.1.1 | 记忆优先 + 序码检索的联网资料员 | [README](dsh-radar/README.md) · [原理](dsh-radar/docs/DETAIL.md) · [中文介绍](dsh-radar/docs/功能介绍.md) |
| [dsh-memory](dsh-memory/) | 1.3.0 | 跨对话的长期记忆与工作留档 | [README](dsh-memory/README.md) · [中文介绍](dsh-memory/docs/功能介绍.md) |

### 雷达式迭代检索

每句话先编译成一串"序码"（如 `小米17主摄参数 → 1f4t2if-n17-1ma6th6-1im2lnz`），再用同一套编码去比对记忆条目和网页。共享词再多也不能冒充主体：品牌、型号、数字、英文、引号术语是**主体槽位**，材料缺一个就淘汰。

流程：记忆优先 → 编译（关键词 + 序码签名 + 主体槽位）→ 联网搜索/抓取 → 逐轮匹配、过滤、收窄（最多 4 轮）→ 静默注入。说"雷达轨迹"或点侧边栏图标可以看每一轮的检索词、来源、相似度和停止原因。

### 持久记忆

三种能力：

1. **关键事实**：偏好、决定、约束、项目背景，值得长期保留时才记；
2. **工作记录**：每轮真做了事的对话自动留档，含请求、操作、状态、结果、原因；
3. **历史导入**：DSH 旧会话、DeepSeek 导出 ZIP、ChatGPT/Claude 的 `conversations.json`、纯文本。

记忆存在 `%DSH_HOME%\memory`（默认 `~/.dsh/memory`），是纯文本 JSONL，删对话、删工作区都不丢。

## 安装

要求：**DSH 桌面版或 Web 版**；1.1.1 已在 DSH **0.3.0-rc.4** 上实测，更早版本未实测。雷达插件还需要 DSH 的联网服务（桌面版自带）。两个插件都没有第三方依赖、不需要构建，Windows / macOS / Linux 通用。

### 方式一：图形界面（推荐）

1. 下载或 `git clone` 本仓库；
2. 打开 DSH → **设置 → 插件（Plugins）→ 添加插件 / Add plugin**；
3. 选择仓库里的 `dsh-radar` 或 `dsh-memory` 文件夹；
4. 确认插件列表里对应条目已启用。

### 方式二：命令行

在 DSH 会话里让 agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填插件文件夹的绝对路径，例如：

```text
C:\Users\<你>\dsh-plugins\dsh-radar
```

### 验证

- 记忆：新开对话问"你的记忆里有什么？"
- 雷达：问一个带型号或英文名的具体问题，再说"雷达轨迹"看面板。

## 故障排查

**更新雷达插件后 DSH 客户端报错、下一条消息直接失败？** 这是 `dsh-radar` 1.1.0 的已知问题，已在 **1.1.1** 修复。

- 现象：启用 1.1.0 后，下一条消息约 10 秒后报 `session event "system/message" carries non-JSON-serializable data`；
- 原因：注入的 system prompt section 缺少数值 `order`，DSH 写入会话时无法无损序列化；
- 立即恢复：设置 → 插件 → 关闭“雷达式迭代检索”（或从 `dsh.profile.bundles` 移除 `@local/dsh-radar`）→ 重启 DSH / 新建会话；
- **懒人方案**：先在插件页关掉雷达，然后新开一个会话，把 **[TROUBLESHOOTING.md 里的 DSH 自助修复提示词](TROUBLESHOOTING.md#出问题就两步先关插件再让-dsh-自己修)** 整段发给 DSH，让它自己读源码、修复、验证后再挂载；
- 完整步骤（原因分析、修复代码、升级、验证、彻底卸载）：见 **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)**。

## 仓库结构

```text
dsh-plugins/
├─ dsh-radar/            雷达插件（Host + Web 客户端）
│  ├─ index.js           插件入口：claim 钩子、记忆读取、联网采集、注入
│  ├─ radar-core.js      编译、记忆优先、雷达循环、停止控制、注入文本
│  ├─ kb.js              材料索引、TF-IDF、SimHash 粗筛码、打分
│  ├─ codes.js           ICU 分词、词级序码、主体槽位、序列相似度
│  ├─ client.js          侧边栏「雷达轨迹」面板
│  └─ docs/
├─ dsh-memory/           记忆插件（纯 Host）
│  ├─ index.js           插件入口与提示词索引
│  ├─ memory-store.js    全局 JSONL 存储、检索、去重
│  ├─ worklog.js         工作记录自动提取
│  ├─ importers.js       历史导入（DSH / DeepSeek / ChatGPT / Claude / 文本）
│  └─ docs/
├─ screenshots/          面板截图（欢迎补充）
├─ TROUBLESHOOTING.md    更新插件后客户端报错的原因、修复与自救步骤
├─ PUSH-TO-GITHUB.md     上传到 GitHub 的完整步骤
└─ CHANGELOG.md
```

## 数据与隐私

- **记忆数据不在本仓库里**：运行时写到 `%DSH_HOME%\memory`，`.gitignore` 也排除了 `memory.jsonl`、`MEMORY.md`。
- **雷达不持久化**：网页正文、轨迹（最近 12 次）都在内存里，DSH 重启即清空；不保存页面内容，不上传任何数据。
- **无遥测、无第三方请求**：唯一的网络访问是 DSH 提供的搜索/抓取服务（`ctx.web`）。
- 仓库里没有密钥、账号信息或个人路径；安装说明中的 `C:\Users\你` 只是示例。

## 开发

两个插件都是普通 ESM 模块，没有构建步骤：

```powershell
node --check dsh-radar/index.js
node --check dsh-radar/radar-core.js
node --check dsh-radar/kb.js
node --check dsh-radar/codes.js
node --check dsh-radar/client.js
node --check dsh-memory/index.js
```

改完 Host 代码后，在 `plugin_manager` 里把插件关掉再打开（或重启 DSH）即可加载；改 `client.js` 需要刷新页面。

## 上传到 GitHub

见 [PUSH-TO-GITHUB.md](PUSH-TO-GITHUB.md)：包含"一个仓库装两个插件"和"拆成两个仓库"两种做法、HTTPS / SSH / GitHub Desktop / GitHub CLI 四种推送方式，以及推送前的检查清单。

## License

[MIT](LICENSE)。如果不想以 MIT 开源，删掉 `LICENSE` 换成你需要的协议即可。

---

## English

Two local plugins for DeepSeek Harness (DSH), no dependencies and no build step:

- **dsh-radar** — memory-first, code-sequence retrieval: compiles each prompt into an ordered word-code signature, searches persistent memory first, then the web, and narrows results round by round. Injections stay silent; say "radar trajectory" to inspect.
- **dsh-memory** — cross-conversation memory: key facts plus automatically recorded work logs (request, actions, status, outcome, cause), stored as plain JSONL outside any workspace.

Install: DSH → Settings → Plugins → Add plugin → pick `dsh-radar/` or `dsh-memory/`. Requires DSH 0.2.2-rc.5+ (desktop or web); radar needs DSH's web provider. All data stays local. MIT licensed.
