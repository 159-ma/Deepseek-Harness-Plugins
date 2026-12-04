# 上传到 GitHub

这个文件夹已经是一个可以整包上传的仓库：根目录有 README、LICENSE、`.gitignore`，两个插件各在自己的子文件夹里。下面按"一个仓库放两个插件"来写；想把它们拆成两个独立仓库，见文末。

---

## 0. 先确认三件事

1. 电脑上装了 Git：命令行执行 `git --version`，能显示版本即可。没装去 <https://git-scm.com/download/win> 下载，或 `winget install Git.Git`。
2. 有 GitHub 账号，并已登录网页版。
3. **推送前没把私人数据带进去**。这个仓库默认已排除 `memory.jsonl`、`MEMORY.md`、壁纸、zip 包；再自查一遍：

```powershell
cd "C:\Users\<你>\Desktop\dsh-plugins"
git status
```

确认列表里只有代码、文档、`icon.svg`、`locale` 这些文件。看到 `.mp4`、`.jpg`、`memory.jsonl` 就说明放错位置了，删掉再继续。

---

## 1. 在 GitHub 上建空仓库

1. 打开 <https://github.com/new>。
2. **Repository name**：`dsh-plugins`（想叫别的也行，后面地址跟着换）。
3. **Description**（可选）：`Two local plugins for DeepSeek Harness: memory-first radar retrieval and persistent memory.`
4. 选 **Public** 或 **Private**。
5. 下面的 **Add a README file / Add .gitignore / Choose a license 全部不要勾** —— 我们本地已经有了，勾了会在推送时冲突。
6. 点 **Create repository**，先停在出现的空仓库页面。

---

## 2. 配置 Git 身份（只做一次）

```powershell
git config --global user.name "你的名字或 GitHub 昵称"
git config --global user.email "你的 GitHub 邮箱"
```

邮箱建议用 GitHub 的 `xxxx@users.noreply.github.com`，避免把真实邮箱写进提交记录（可在 GitHub → Settings → Emails 里找到）。

---

## 3. 初始化并推送

```powershell
cd "C:\Users\<你>\Desktop\dsh-plugins"
git init -b main
git add .
git commit -m "Initial commit: dsh-radar 1.1.0 + dsh-memory 1.3.0"
git remote add origin https://github.com/<你的用户名>/dsh-plugins.git
git push -u origin main
```

推送时如果弹出登录窗口，按下面任选一种方式通过验证。

### 方式 A：HTTPS + 个人访问令牌（最常见）

GitHub 从 2021 年起不再接受账号密码，要用 **Personal Access Token**：

1. 打开 <https://github.com/settings/tokens>；
2. **Fine-grained tokens → Generate new token**；
3. Repository access 选 `Only select repositories`，勾上刚建的 `dsh-plugins`；
4. Permissions → Repository permissions → **Contents: Read and write**（推送必需）；
5. 生成后复制令牌（只显示一次）；
6. 回到命令行，用户名填 GitHub 用户名，**密码位置粘贴令牌**。

也可以让 Git Credential Manager 弹浏览器登录，按提示授权即可。

### 方式 B：SSH 密钥

```powershell
ssh-keygen -t ed25519 -C "你的邮箱"
# 一路回车，默认存到 C:\Users\<你>\.ssh\id_ed25519
Get-Content "$env:USERPROFILE\.ssh\id_ed25519.pub"
```

把输出的整行公钥粘贴到 <https://github.com/settings/keys> → **New SSH key**，然后：

```powershell
git remote set-url origin git@github.com:<你的用户名>/dsh-plugins.git
git push -u origin main
```

### 方式 C：GitHub Desktop（不想碰命令行）

1. 安装 [GitHub Desktop](https://desktop.github.com/) 并登录；
2. **File → Add local repository**，选 `C:\Users\<你>\Desktop\dsh-plugins`；
3. 它会提示这不是仓库，点 **create a repository**；
4. 左下角填提交信息 → **Commit to main**；
5. 右上角 **Publish repository**，确认名字和 Public/Private，发布。

### 方式 D：GitHub CLI

```powershell
winget install GitHub.cli
gh auth login
cd "C:\Users\<你>\Desktop\dsh-plugins"
git init -b main
git add .
git commit -m "Initial commit: dsh-radar 1.1.0 + dsh-memory 1.3.0"
gh repo create dsh-plugins --public --source=. --remote=origin --push
```

---

## 4. 推送后补几样东西

- **About 栏**（仓库首页右上角齿轮）：填 Description、Website（可留空），Topics 建议：
  `deepseek-harness`, `dsh`, `plugin`, `retrieval`, `rag`, `memory`, `chinese-nlp`
- **Releases**（可选）：右侧 Releases → Draft a new release，Tag 填 `v1.1.0`，标题写"雷达 1.1.0 / 记忆 1.3.0"，正文贴 CHANGELOG 对应段。
- **截图**：把面板截图放进 `screenshots/`，在根 README 的插件表下面加一行图片引用，例如：
  `![雷达轨迹面板](screenshots/radar-panel.png)`
- 想置顶仓库：个人主页 → Customize your pins。

---

## 5. 以后怎么更新

```powershell
cd "C:\Users\<你>\Desktop\dsh-plugins"
git add -A
git commit -m "radar: 修复 xxx"
git push
```

改了插件源码后，记得把改动从 `C:\Users\<你>\.harness\plugins\dsh-radar`（实际运行的位置）同步回这个仓库，或者在仓库里改完再覆盖过去——两边别各改各的。

---

## 6. 想拆成两个独立仓库

两个子文件夹本身就是完整的插件包（各带 `package.json`、`README`、`docs`、`locale`、`icon.svg`），拆开很直接。

### 做法一：复制出去分别建仓（最简单）

```powershell
Copy-Item "C:\Users\<你>\Desktop\dsh-plugins\dsh-radar"   "C:\Users\<你>\Desktop\dsh-radar"   -Recurse
Copy-Item "C:\Users\<你>\Desktop\dsh-plugins\dsh-memory"  "C:\Users\<你>\Desktop\dsh-memory"  -Recurse
```

然后分别：

```powershell
cd "C:\Users\<你>\Desktop\dsh-radar"
git init -b main
git add .
git commit -m "dsh-radar 1.1.0"
git remote add origin https://github.com/<你的用户名>/dsh-radar.git
git push -u origin main
```

`dsh-memory` 同理。仓库名建议就叫 `dsh-radar` 和 `dsh-memory`，和 `package.json` 里的名字对应。

### 做法二：从现有提交里拆（保留历史）

如果 monorepo 已经推上去、想要保留提交历史：

```powershell
cd "C:\Users\<你>\Desktop\dsh-plugins"
git subtree split -P dsh-radar -b radar-only
git push https://github.com/<你的用户名>/dsh-radar.git radar-only:main
```

记忆插件同理把 `-P dsh-memory` 和分支名换掉。拆完两个仓库各自补一份根 README 即可。

> 拆仓后，各自仓库里的相对链接会失效（比如根 README 指向 `dsh-radar/docs/...`）。每个子文件夹自己的 README 是完整的，不受影响；根 README 可以不带过去。

---

## 7. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `remote origin already exists` | 已经加过远程：`git remote set-url origin <新地址>` |
| `Authentication failed` | HTTPS 不能用账号密码，改用令牌（方式 A）或 SSH（方式 B） |
| `Updates were rejected` | 远程有你本地没有的提交（建仓时勾了 README 等）。`git pull --rebase origin main` 后再推 |
| 中文文件名乱码 | 设置 `git config --global core.quotepath false` |
| 换行符警告 | 仓库已带 `.gitattributes`（统一 LF），一般不用管 |
| 推送很慢/失败 | 网络问题，可试 SSH 或配置代理；不要把令牌写进 remote 地址后提交到公开仓库 |
