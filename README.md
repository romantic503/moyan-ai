# 墨研 AI（MOYAN AI）

An open-source Chinese AI writing diagnosis assistant.

一个开源的**中文文学写作诊断助手**：只给建议、不代写，尊重作者的原文、语气、节奏和个人风格。帮助写作者从清晰度、节奏感、画面感、情绪感染力、对话张力五个维度认识自己的文字。

## 功能（v0.2.0）

- **AI 深度诊断**（配置模型后启用）
  - 五维评分：清晰度、节奏感、画面感、情绪感染力、对话张力
  - **逐句分析**：标出句子序号、原文摘录、问题类型、原因与改进方向
  - **意象分析**、**潜台词分析**、**语言风格分析**
  - 严格「只建议、不代写」：只描述修改方向，不输出改写后的句子或段落
  - API 调用只在服务端进行，密钥不会出现在前端代码中
  - 余额不足、密钥无效、网络不可达、模型返回异常等情况有明确中文提示，并自动降级为离线诊断
- **离线基础诊断**（未配置 API Key 时的默认引擎，规则引擎，本地即时出结果）
- **写作编辑器**
  - 标题 + 正文、实时字数统计
  - 草稿自动保存到浏览器（刷新不丢失）
  - 已保存的作品在编辑时自动保存到服务端
- **作品管理**：创建、保存、编辑、删除；按标题或正文搜索；保留标题、正文与更新时间；服务端 `data/` 持久化
- **七日训练**：7 个写作小练习（观察、动作、对话、节奏、细节、感官、修改），记录每日心得，进度保存在服务端
- **响应式界面**：手机与电脑浏览器均可使用，沿用纸墨风格

## 快速开始

需要 Node.js 18 及以上版本。

```bash
npm install
npm start
```

启动后打开 <http://localhost:3000>。

> 国内网络如果 `npm install` 很慢，可以临时切换镜像：
> `npm install --registry=https://registry.npmmirror.com`

## 运行测试

```bash
npm test
```

测试使用 Node.js 内置测试运行器（`node --test`），不访问真实模型接口：
- 离线诊断结构与内容检查
- 作品增删改查、搜索与持久化
- 七日训练打卡
- 通过本地 mock 服务验证 AI 诊断成功、余额不足（429）、密钥无效（401）、网络不可达、返回格式异常
- 自动保存调度器（`public/autosave.js`）：去抖、保存在途期间的新改动补存、失败重试、取消
- 静态资源可访问且前端代码不含 API Key

## 接入大模型（可选）

在项目根目录新建 `.env` 文件（已在 `.gitignore` 中，不会被提交）：

```dotenv
OPENAI_API_KEY=你的密钥
OPENAI_MODEL=gpt-4o-mini
# 可选：自定义接口地址（例如代理或本地服务）
# OPENAI_BASE_URL=https://api.openai.com/v1
# 可选：通过本地 HTTP 代理访问 OpenAI
# OPENAI_PROXY=http://127.0.0.1:7897
```

重启服务后生效，页面右上角会显示「已接入 AI」。

### 兼容 llama.cpp 等本地模型

任何兼容 OpenAI `/v1/chat/completions` 的服务都可以直接接入：

```dotenv
OPENAI_API_KEY=local
OPENAI_BASE_URL=http://127.0.0.1:8080/v1
OPENAI_MODEL=你的本地模型名
```

AI 调用失败（余额不足 / 密钥错误 / 网络错误 / 返回格式异常等）时，系统会给出对应提示并自动降级为离线基础诊断。

> **验证状态说明（如实说明）**：AI 诊断的「成功路径」目前仅通过本地 mock 接口的自动化测试验证；「错误路径」已针对真实接口验证过余额不足（429）等提示。由于开发时账户 API 余额为 0，**在线大模型的真实端到端诊断效果尚未经过真实额度验证**，接入自己的密钥并充值后，建议先用一小段文字试跑确认效果。

## 项目结构

```text
moyan-ai
├── package.json
├── server.js          # Express 服务端：诊断、作品、训练 API
├── .env.example       # 环境变量示例（复制为 .env 使用）
├── README.md
├── LICENSE
├── public
│   ├── index.html
│   ├── style.css
│   ├── autosave.js    # 自动保存调度器（去抖/排队/重试，可单测）
│   └── app.js
├── test
│   ├── api.test.js     # API 基础测试（node --test）
│   └── autosave.test.js # 自动保存调度器测试
└── data/              # 运行时生成的持久化数据（不提交到 Git）
```

## HTTP API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 服务版本与 AI 引擎状态 |
| POST | `/api/diagnose` | 诊断文字（单次最多 12000 字），返回评分与分区诊断 |
| GET | `/api/works?q=关键词` | 作品列表，可按标题/正文搜索 |
| POST | `/api/works` | 新建作品 |
| PUT | `/api/works/:id` | 更新作品 |
| DELETE | `/api/works/:id` | 删除作品 |
| GET | `/api/training` | 七日训练记录 |
| POST | `/api/training/checkin` | 记录某一天的练习 |

`POST /api/diagnose` 响应主要字段：

| 字段 | 说明 |
| --- | --- |
| `mode` | `ai` 或 `offline` |
| `notice` | 仅在 AI 调用失败降级时出现，说明原因 |
| `summary` | 总体评价 |
| `scores` | `clarity` / `rhythm` / `imagery` / `emotion` / `dialogue`，各含 `label`、`value`(0-100) |
| `stats` | 字数、句数、段数、平均句长、对白占比等本地统计 |
| `sentences` | 逐句分析：`index`、`text`、`issue`、`reason`、`suggestion` |
| `imagery` | `items`（意象词）、`comment`（意象分析） |
| `subtext` | `note`（潜台词分析） |
| `style` | `tags`（风格标签）、`comment`（语言风格分析） |
| `suggestions` | 总体修改建议：`title`、`detail` |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务端口 |
| `OPENAI_API_KEY` | 空 | 配置后启用 AI 诊断，只保存在服务端 |
| `OPENAI_MODEL` | `gpt-4o-mini` | 模型名 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容接口地址 |
| `OPENAI_PROXY` | 空 | 访问模型接口时使用的 HTTP 代理 |
| `MOYAN_DATA_DIR` | `./data` | 作品/训练数据保存目录 |

## 路线图

- 优化中文文学深度诊断（更细的意象、叙事视角分析）
- 更完整的作品版本历史与导出
- 手机安装（PWA）
- 接入本地模型（llama.cpp）的开箱即用配置
- 持续补充测试与文档

## 许可协议

[MIT](./LICENSE)
