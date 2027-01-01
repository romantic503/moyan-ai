# 墨研 AI（MOYAN AI）

An open-source Chinese AI writing diagnosis assistant.

一个开源的**中文写作诊断助手**：只给建议、不代写全文，帮助写作者从清晰度、节奏感、画面/感官、对话张力、用词变化五个维度认识自己的文字。

## 功能（v0.1.0）

- **写作编辑器**：标题 + 正文，实时字数统计，草稿自动保存在浏览器，刷新不丢失
- **诊断这段文字**：输出五维评分、文本统计和针对性修改建议
  - 未配置 API Key 时使用**离线基础诊断**（规则引擎）
  - 配置后自动切换为**大模型诊断**（OpenAI 或任何 OpenAI 兼容接口）
- **作品管理**：保存、更新、打开、删除作品，数据持久化在服务端 `data/` 目录
- **七日训练**：7 个写作小练习（观察、动作、对话、节奏、细节、感官、修改），可记录每日心得，进度保存在服务端
- **响应式界面**：手机和电脑浏览器都能使用

## 快速开始

需要 Node.js 18 及以上版本。

```bash
npm install
npm start
```

启动后打开 <http://localhost:3000>。

> 国内网络如果 `npm install` 很慢，可以临时切换镜像：
> `npm install --registry=https://registry.npmmirror.com`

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

AI 调用失败时，系统会自动降级为离线基础诊断，并在结果页给出提示。

## 项目结构

```text
moyan-ai
├── package.json
├── server.js          # Express 服务端：诊断、作品、训练 API
├── .env.example       # 环境变量示例（复制为 .env 使用）
├── README.md
├── public
│   ├── index.html
│   ├── style.css
│   └── app.js
└── data/              # 运行时生成的持久化数据（不提交到 Git）
```

## HTTP API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 服务与 AI 引擎状态 |
| POST | `/api/diagnose` | 诊断文字，返回评分与建议 |
| GET / POST | `/api/works` | 作品列表 / 新建作品 |
| PUT / DELETE | `/api/works/:id` | 更新 / 删除作品 |
| GET | `/api/training` | 七日训练记录 |
| POST | `/api/training/checkin` | 记录某一天的练习 |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务端口 |
| `OPENAI_API_KEY` | 空 | 配置后启用 AI 诊断 |
| `OPENAI_MODEL` | `gpt-4o-mini` | 模型名 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容接口地址 |
| `OPENAI_PROXY` | 空 | 访问模型接口时使用的 HTTP 代理 |

## 路线图（2.0）

- 逐句分析小说和散文
- 只建议、不代写的诊断模式
- 更完整的作品创建、编辑和管理
- 手机访问与安装（PWA）
- 接入本地模型（llama.cpp）

## 许可协议

[MIT](./LICENSE)
