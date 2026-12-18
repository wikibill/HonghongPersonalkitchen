# 鸿鸿小私厨

一款基于**新中式极简美学**（宋代宣纸画册 × Apple HIG 极简规范）打造的家庭私房菜微信小程序。

支持个人「大厨」膳谱与多人共享家庭膳谱，集成点菜画册翻页、卡片飞入点选、中式竖版「点菜笺」与落印动效、买菜清单合并、分步计时做菜、做饭食记日历及菜谱照片打包备份。全部读写经由微信云开发云函数 `api` 鉴权，**零自建服务器，仅使用体验版分发给家人**。

> **AI Agent 一键部署**：如果你正在使用 Claude Code、Cursor、Codex、Antigravity 等 AI 编程助手，直接让它阅读并执行 [AI_DEPLOY.md](./AI_DEPLOY.md) 即可完成全自动部署。

---

## 视觉与交互特色

* **新中式低饱和色板**（统一由 `miniprogram/app.wxss` CSS 变量驱动）
  * 宣纸米白底色 `#F7F4EE`、极浅暖白卡片 `#FCFBF8 / #FFFFFF`
  * 徽墨黑主文字 `#24211E`、暖灰褐辅助文字 `#8C857B`、极细 `1rpx` 米灰线 `#EAE4D8`
  * 极克制低饱和朱砂红 `#A8382B`（仅用于核心主操作、数量角标、分类选中竖条与小方印）
* **书卷气字体层级**：厨房名、分类标题、菜名、点菜笺笺尾使用衬线体（`Songti SC / Noto Serif SC`），说明与按钮使用无衬线体（`PingFang SC`）。
* **沉浸式点菜体验**：
  * **膳谱分页翻阅**：点击左侧分类触发 3D 书页翻页切换，点进菜品详情页自带书页展开动效。
  * **单次点选与飞入动效**：菜品卡片单次点击 `+` 选中，卡片分身平滑缩小飞入右下角「点好了」主按钮；未点菜时底部静驻「尚未点菜」胶囊栏。
  * **仪式感点菜笺**：下单后呈现中式双线宣纸竖版点菜笺，带纯 CSS 朱砂方印「大厨已接」落印动效，并支持 Canvas 2D 一键绘制高清点菜笺长图保存或发送微信。
* **极简细线图标体系**：全新重绘「膳谱 · 点笺 · 食记 · 私厨」四组单色细线 TabBar 图标，全站零 Emoji 与杂乱符号。

---

## 目录结构

```text
miniprogram/
├── app.json / app.wxss        全局导航、TabBar 与新中式设计变量系统
├── config.js                  云开发环境 ID 入口（自动优先读取未入库的 config.local.js）
├── config.local.example.js    本地环境 ID 配置模板
├── templates/                 菜品画册卡片与按顿记录模板
├── components/                cloud-image（私有云图换链）、dish-picker、book-sheet
├── pages/
│   ├── menu/                  膳谱（极简双栏翻页点菜、搜索、飞入动效）
│   ├── dish-detail/           菜品详情（翻页展开、原料、步骤与食记）
│   ├── checkout/              确认点菜单（餐别、口味、点菜人与掌勺）
│   ├── order-note/            下单成功「点菜笺」（双线宣纸笺、落印动效、Canvas 存图）
│   ├── today/                 点笺（进行中点菜单、买菜清单与库存对比）
│   ├── cook/                  分步做菜（大字一屏一步、多菜独立倒计时）
│   ├── logs/ / stats/         食记（月历打卡）与做饭总结
│   ├── mine/ / book/          私厨（「大厨」私人膳谱与家庭膳谱管理）
│   └── backup/ / export/ / import/  整本菜谱与照片打包备份/导入
├── services/                  数据与云函数调用层（全部经由 api 云函数鉴权）
└── utils/                     菜谱规范化、买菜清单合并、点菜笺绘图与弹窗封装
cloudfunctions/
└── api/                       唯一云端读写入口（成员权限校验 + 管理员身份读写库与照片）
design/                        全新新中式极简细线图标 SVG 源文件
docs/                          中文菜谱批量导入模板
```

---

## 快速手动部署（体验版）

详细自动化说明及避坑指南见 [AI_DEPLOY.md](./AI_DEPLOY.md)，核心步骤如下：

1. **配置本地密钥（不入库）**：
   * 在 [project.config.json](./project.config.json) 中将 `appid` 替换为你自己的个人小程序 AppID。
   * 复制 `miniprogram/config.local.example.js` 为 `miniprogram/config.local.js`，填入你的云开发环境 ID。
2. **开通免费云开发环境**：在微信小程序后台「开发与服务 → 云服务 → 云开发」或微信开发者工具中开通免费「体验套餐」，数据库类型务必选择 **文档数据库（不要选 PostgreSQL）**。
3. **创建并部署 `api` 云函数**：在云开发控制台使用 **`Node.js 20.19`** 运行时创建名为 `api` 的普通云函数，再在开发者工具中右键 `cloudfunctions/api` 选择「上传并部署：云端安装依赖」。
4. **新建 7 个集合并收紧权限**：在文档型数据库中新建 `users`、`books`、`categories`、`dishes`、`plans`、`cook_logs`、`meals`，全部设为 **「所有用户不可读写（ADMINONLY）」**。
5. **声明用户隐私保护指引**：在小程序后台「设置 → 基本设置 → 服务内容声明 → 用户隐私保护指引」声明「选中的照片或视频信息」「选中的文件」「剪切板」三项（保存约 5 分钟生效，无需提交审核）。
6. **发布体验版**：在开发者工具右上角「上传」代码（如 `1.0.0`），在小程序后台「管理 → 版本管理」将其 **选为体验版**，并在「成员管理 → 体验成员」添加家人微信号。

> **重要提醒**：**不要点击「提交审核」或「发布」**，个人家庭使用体验版即可（最多支持 15 位体验成员）。

---

## 隐私与安全约定

* `project.config.json` 中不包含真实 AppID；`miniprogram/config.local.js`、`project.private.config.json` 与 `imports/` 均已在 `.gitignore` 中排除。
* 所有 7 个数据库集合均为「所有用户不可读写」，小程序通过云函数 `api` 校验 `OPENID` 成员归属后读写数据与私有云存储照片。

## 致谢与许可证

本项目基于开源项目 [lazul1te/Xiaoliang_Kitchen](https://github.com/lazul1te/Xiaoliang_Kitchen) 二次设计与重构，遵循 [MIT License](./LICENSE)。
