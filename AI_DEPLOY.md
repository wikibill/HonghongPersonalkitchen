# AI Agent 一键部署指南（AI_DEPLOY.md）

本文档面向 AI 编程助手（Claude Code / Cursor / Codex / Antigravity 等）编写，包含完整的结构化部署步骤、CLI 命令模板、人工暂停点与关键避坑项。

---

## 0. 核心铁律（MUST FOLLOW）

1. **严禁点击「提交审核」或「发布」**：本项目仅使用微信小程序「体验版」供个人/家庭使用。发布上线会导致免费云开发环境提前到期计费，且个人主体审核难通过。
2. **严禁越过人工确认点**：遇到微信扫码登录、开通云开发环境、填写小程序基本信息、确认隐私指引联系方式、添加家人微信号时，**必须暂停等待用户确认或亲自操作**。
3. **严禁提交真实隐私信息到 Git**：真实 `appid` 仅在本地开发/上传时使用；真实 `ENV_ID` 必须写在 `.gitignore` 忽略的 `miniprogram/config.local.js` 中，绝不提交到代码库。
4. **严禁删除云端已有业务数据**：开发者工具与体验版直连同一套云环境。

---

## 1. 环境与工具前置检查

```bash
# 1. 检查系统架构（macOS Apple Silicon 优先）
uname -m

# 2. 安装微信开发者工具稳定版（如未安装）
brew install --cask wechatwebdevtools

# 3. 启动微信开发者工具（随后暂停，等待用户微信扫码登录）
open -a /Applications/wechatwebdevtools.app
```

> **提速建议**：提醒用户在微信开发者工具顶部菜单 **「设置 → 安全设置」** 中打开 **「服务端口」**，开启后后续步骤（打开项目、部署云函数、上传代码）均可直接通过官方 CLI 自动执行。

---

## 2. 写入本地 AppID 与导入项目

1. 从小程序后台（`https://mp.weixin.qq.com` → 开发管理 → 开发设置）读取用户的 `AppID`（形如 `wx...`）。
2. 将 `project.config.json` 中的 `"appid": "YOUR_WECHAT_MINIPROGRAM_APPID"` 替换为用户的真实 `AppID`（注意：推送到 Git 仓库前请还原或不要提交该改动）。
3. 通过 CLI 打开项目（若未开服务端口，请用户手动在开发者工具点「导入」选择项目目录）：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/cli open --project "<PROJECT_ABSOLUTE_PATH>"
```

---

## 3. 开通免费云开发环境（关键避坑）

* 引导用户在微信开发者工具顶部「云开发」或小程序后台「开发与服务 → 云服务 → 云开发」开通免费 **「体验套餐」**。
* **关键避坑 #1（数据库类型不可切换）**：创建环境时必须选择 **「文档数据库（NoSQL）」**，**严禁选择 PostgreSQL / SQL 数据库**。
* 开通后使用 CLI 查询环境 ID：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/cli cloud env list --project "<PROJECT_ABSOLUTE_PATH>"
```

* 将查询到的 `<ENV_ID>` 写入本地未入库文件 `miniprogram/config.local.js`：

```js
module.exports = {
  ENV_ID: "<ENV_ID>",
};
```

---

## 4. 部署 `api` 云函数（关键避坑）

* **关键避坑 #2（避免 Node.js 16.13 报 `145 code exit unexpected`）**：
  * 使用 CLI 直接首次创建云函数时，平台可能默认创建老旧的 `Node.js 16.13` 运行时，在新版体验环境中初始化 `runtime.js` 会触发 `145` 崩溃，且**运行时创建后不支持原地修改**。
  * **标准做法**：先在腾讯云 CloudBase 控制台（`https://tcb.cloud.tencent.com/dev`）选择对应环境 →「云函数 → 新建云函数 → 普通云函数」，名称填 `api`，运行环境选 **`Node.js 20.19`**，执行方法 `index.main`，待状态变为「正常」后，再执行 CLI 云端安装依赖部署：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/cli cloud functions deploy \
  --env "<ENV_ID>" \
  --names api \
  --remote-npm-install \
  --project "<PROJECT_ABSOLUTE_PATH>"
```

* **验证运行时与状态**：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/cli cloud functions info \
  --env "<ENV_ID>" \
  --names api \
  --project "<PROJECT_ABSOLUTE_PATH>"
```

确认输出中 `status: 'Active'` 且 `runtime: 'Nodejs20.19'`。

---

## 5. 创建 7 个数据库集合并锁定权限

在云开发控制台「文档型数据库」中创建以下 **7 个集合**（已存在则跳过）：

* `users`
* `books`
* `categories`
* `dishes`
* `plans`
* `cook_logs`
* `meals`

将这 **7 个集合的数据权限全部设置为「所有用户不可读写（无权限 / ADMINONLY）」**，确保所有读写仅通过云函数 `api` 鉴权后进行。

---

## 6. 配置用户隐私保护指引（体验版必需）

登录 `https://mp.weixin.qq.com` →「设置 → 基本设置 → 服务内容声明 → 用户隐私保护指引」（新小程序需先填完名称、简称、头像、介绍以解锁该入口，保存基本信息不会提交代码审核）：

声明以下 3 项（保存后约 5 分钟生效，**无需提交审核**）：

| 隐私权限项 | 用途说明 |
| :--- | :--- |
| 选中的照片或视频信息 | 给菜品、做菜步骤和做菜记录添加照片 |
| 选中的文件 | 导入菜谱数据文件 |
| 剪切板 | 复制买菜清单；复制、粘贴菜谱数据（导入导出） |

> 表单中的「你的权益（联系方式）」与「信息的使用规则（告知方式，如 `弹窗`）」需向用户确认后再提交。

---

## 7. 连通性验证

1. 在 CloudBase 控制台对云函数 `api` 执行云端测试，输入：
   ```json
   { "action": "check" }
   ```
   预期返回 `{ "ok": true, "data": { "collections": [ ...7 项均为 ok: true... ] } }`。
2. 在微信开发者工具点击「编译」，进入「私厨 → 检查云开发状态」，确认云函数、7 个集合正常且数据库权限显示 `[已锁定]`。

---

## 8. 发布体验版与添加体验成员（严禁提交审核）

1. 通过 CLI 上传开发版本（版本号如 `1.0.0`）：

```bash
/Applications/wechatwebdevtools.app/Contents/MacOS/cli upload \
  --project "<PROJECT_ABSOLUTE_PATH>" \
  --version "1.0.0" \
  --desc "鸿鸿小私厨初始体验版"
```

2. 前往 `https://mp.weixin.qq.com` →「管理 → 版本管理」，在「开发版本」中点击 **「选为体验版」**，获取体验版二维码交给用户。
3. **暂停并向用户索要家人微信号名单**，随后前往「管理 → 成员管理 → 体验成员」添加成员（个人小程序最多 15 人）。
4. **再次确认**：全程绝不点击「提交审核」或「发布」。
