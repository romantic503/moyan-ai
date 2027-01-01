const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 读取项目根目录的 .env（密钥不写入代码、不提交到 Git）
const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)$/);
    if (!m || line.trim().startsWith('#')) continue;
    const val = m[2].trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  }
}

// 可选：通过本地代理访问 OpenAI（国内直连 api.openai.com 通常不可达）
if (process.env.OPENAI_PROXY) {
  try {
    const { ProxyAgent, setGlobalDispatcher } = require('undici');
    setGlobalDispatcher(new ProxyAgent(process.env.OPENAI_PROXY));
  } catch (err) {
    console.warn('代理初始化失败：', err.message);
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const WORKS_FILE = path.join(DATA_DIR, 'works.json');
const TRAINING_FILE = path.join(DATA_DIR, 'training.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------------- AI 配置状态 ---------------- */
function aiConfig() {
  const apiKey = process.env.OPENAI_API_KEY || '';
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  return { apiKey, baseUrl, model, configured: Boolean(apiKey) };
}

app.get('/api/status', (req, res) => {
  const cfg = aiConfig();
  res.json({
    name: '墨研 AI',
    aiConfigured: cfg.configured,
    model: cfg.configured ? cfg.model : null,
    engine: cfg.configured ? 'OpenAI 兼容接口' : '离线基础诊断',
  });
});

/* ---------------- 作品管理 ---------------- */
app.get('/api/works', (req, res) => {
  const works = readJson(WORKS_FILE, []);
  res.json(works);
});

app.post('/api/works', (req, res) => {
  const { title, content } = req.body || {};
  if (typeof content !== 'string') return res.status(400).json({ error: 'content 必须为字符串' });
  const works = readJson(WORKS_FILE, []);
  const now = new Date().toISOString();
  const work = {
    id: crypto.randomUUID(),
    title: (title || '').trim() || '未命名作品',
    content,
    createdAt: now,
    updatedAt: now,
  };
  works.unshift(work);
  writeJson(WORKS_FILE, works);
  res.status(201).json(work);
});

app.put('/api/works/:id', (req, res) => {
  const works = readJson(WORKS_FILE, []);
  const idx = works.findIndex((w) => w.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '作品不存在' });
  const { title, content } = req.body || {};
  if (typeof title === 'string') works[idx].title = title.trim() || '未命名作品';
  if (typeof content === 'string') works[idx].content = content;
  works[idx].updatedAt = new Date().toISOString();
  writeJson(WORKS_FILE, works);
  res.json(works[idx]);
});

app.delete('/api/works/:id', (req, res) => {
  const works = readJson(WORKS_FILE, []);
  const next = works.filter((w) => w.id !== req.params.id);
  if (next.length === works.length) return res.status(404).json({ error: '作品不存在' });
  writeJson(WORKS_FILE, next);
  res.json({ ok: true });
});

/* ---------------- 七日训练 ---------------- */
app.get('/api/training', (req, res) => {
  res.json(readJson(TRAINING_FILE, {}));
});

app.post('/api/training/checkin', (req, res) => {
  const day = Number(req.body && req.body.day);
  const note = typeof (req.body && req.body.note) === 'string' ? req.body.note.slice(0, 2000) : '';
  if (!Number.isInteger(day) || day < 1 || day > 7) return res.status(400).json({ error: 'day 必须为 1-7' });
  const data = readJson(TRAINING_FILE, {});
  data[day] = { done: true, note, date: new Date().toISOString() };
  writeJson(TRAINING_FILE, data);
  res.json(data);
});

/* ---------------- 离线基础诊断 ---------------- */
const FUNCTION_WORDS = new Set(['的', '了', '是', '在', '我', '你', '他', '她', '它', '和', '与', '也', '就', '都', '很', '不', '有', '着', '过', '把', '被', '让', '给', '对', '从', '到', '向', '于', '之', '其', '此', '这', '那', '么', '吗', '呢', '啊', '吧', '一', '个', '们', '而', '及', '或', '但', '却', '又', '再', '还', '更', '最', '太', '将', '会', '能', '要', '可', '以', '为', '所', '上', '下', '中', '里', '外', '来', '去', '说', '道', '地', '得', '并', '且', '如', '若', '因', '所']);
const WEAK_WORDS = ['非常', '十分', '很', '特别', '真的', '其实', '可能', '似乎', '仿佛', '好像', '然后', '于是', '突然', '忽然', '一下子', '仿佛', '简直', '无比', '极其', '相当', '比较', '有点', '有些', '一些', '各种', '许多', '很多'];
const SENSORY_WORDS = ['看', '听', '闻', '尝', '触', '摸', '光', '影', '色', '亮', '暗', '声', '响', '音', '味', '香', '臭', '甜', '苦', '酸', '辣', '冷', '热', '暖', '凉', '疼', '痛', '风', '雨', '雪', '雾', '烟', '气味', '冰凉', '滚烫', '潮湿', '干燥', '柔软', '粗糙'];

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

function buildOfflineDiagnosis(rawText) {
  const text = String(rawText || '').trim();
  const plain = text.replace(/\s+/g, '');
  const chars = plain.length;
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const sentences = text.split(/[。！？!?…\n]+/).map((s) => s.trim()).filter((s) => s.length > 0);
  const sentenceLens = sentences.map((s) => s.replace(/\s+/g, '').length).filter((n) => n > 0);
  const avgLen = sentenceLens.length ? sentenceLens.reduce((a, b) => a + b, 0) / sentenceLens.length : 0;
  const longSentences = sentenceLens.filter((n) => n > 45).length;
  const shortSentences = sentenceLens.filter((n) => n <= 12).length;
  const variance = sentenceLens.length
    ? sentenceLens.reduce((a, n) => a + (n - avgLen) ** 2, 0) / sentenceLens.length
    : 0;

  const dialogueChars = (text.match(/[「“"][^」”"]+[」”"]/g) || []).join('').replace(/[「」“”"]/g, '').length;
  const dialogueRatio = chars ? dialogueChars / chars : 0;

  const weakCounts = {};
  let weakTotal = 0;
  for (const w of WEAK_WORDS) {
    const c = text.split(w).length - 1;
    if (c > 0) {
      weakCounts[w] = c;
      weakTotal += c;
    }
  }
  const weakTop = Object.entries(weakCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);

  let sensoryHits = 0;
  for (const w of SENSORY_WORDS) {
    if (text.includes(w)) sensoryHits += 1;
  }

  const deCount = text.split('的').length - 1;
  const deDensity = chars ? deCount / chars : 0;

  // 重复短语：2-3 字片段出现 >= 4 次，排除常见虚词
  const gramCount = {};
  for (let size = 2; size <= 3; size++) {
    for (let i = 0; i + size <= plain.length; i++) {
      const g = plain.slice(i, i + size);
      if ([...g].some((ch) => FUNCTION_WORDS.has(ch))) continue;
      if (!/^[\u4e00-\u9fa5]+$/.test(g)) continue;
      gramCount[g] = (gramCount[g] || 0) + 1;
    }
  }
  const repeated = Object.entries(gramCount)
    .filter(([, c]) => c >= 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([g, c]) => ({ phrase: g, count: c }));

  const uniqueRatio = plain ? new Set(plain).size / plain.length : 0;

  // 各项评分
  let clarity = 78;
  clarity -= Math.min(30, longSentences * 6);
  clarity += shortSentences >= 2 ? 6 : 0;
  clarity -= Math.min(15, Math.floor(weakTotal / 3) * 2);
  clarity -= Math.min(12, Math.floor(deDensity * 300));
  clarity = clampScore(clarity);

  let rhythm = 55;
  if (avgLen >= 12 && avgLen <= 28) rhythm += 15;
  if (variance >= 60) rhythm += 18;
  if (shortSentences >= 2 && longSentences >= 1) rhythm += 12;
  if (sentenceLens.length <= 1) rhythm = 40;
  rhythm = clampScore(rhythm);

  let sensory = clampScore(35 + sensoryHits * 9 - (weakTotal >= 6 ? 8 : 0));
  let dialogue = clampScore(40 + dialogueRatio * 160);
  if (dialogueRatio === 0) dialogue = chars > 200 ? 45 : 55;

  let variety = clampScore(60 + uniqueRatio * 60 - repeated.length * 6);
  variety = clampScore(variety);

  const scores = {
    clarity: { label: '清晰度', value: clarity },
    rhythm: { label: '节奏感', value: rhythm },
    sensory: { label: '画面/感官', value: sensory },
    dialogue: { label: '对话张力', value: dialogue },
    variety: { label: '用词变化', value: variety },
  };

  const suggestions = [];
  if (chars < 60) {
    suggestions.push({ title: '篇幅偏短，样本不足', detail: `当前约 ${chars} 字，建议至少写 100 字再诊断，结果会更准确。` });
  }
  if (longSentences > 0) {
    suggestions.push({ title: '长句偏多，可以拆开', detail: `有 ${longSentences} 句超过 45 字。挑一句在最关键的转折处断成两句，读者会更容易跟上。` });
  }
  if (weakTotal >= 3) {
    const list = weakTop.map(([w, c]) => `「${w}」×${c}`).join('、');
    suggestions.push({ title: '虚词/程度词可以换成细节', detail: `检测到 ${list}。试着把「非常冷」写成「呼出的气在窗上结了一层白」，只给画面、不下结论。` });
  }
  if (sensoryHits < 2) {
    suggestions.push({ title: '缺少具体感官', detail: '这段文字里视觉、听觉、触觉、气味等具体感受较少。挑一个场景补一笔声音或气味，画面会立刻立体起来。' });
  }
  if (dialogueRatio === 0 && chars > 60) {
    suggestions.push({ title: '可以试试用对话推进', detail: '目前没有对白。哪怕只加一句人物开口的话，也能让信息更有戏剧性。' });
  } else if (dialogueRatio > 0.6) {
    suggestions.push({ title: '对话占比偏高', detail: '对白之外可以补一两句动作或环境，让读者知道人物说话时是什么状态。' });
  }
  if (repeated.length > 0) {
    const list = repeated.map((r) => `「${r.phrase}」×${r.count}`).join('、');
    suggestions.push({ title: '有重复用词', detail: `重复出现：${list}。同义替换一部分，或让其中一两次用具体细节代替。` });
  }
  if (deDensity > 0.06) {
    suggestions.push({ title: '「的」字偏密', detail: '连续的「的」会让句子显得拖沓，可以把一部分修饰改成短句或直述动作。' });
  }
  if (suggestions.length === 0) {
    suggestions.push({ title: '整体平衡', detail: '句长、感官、用词都没有明显问题。下一步可以重点检查：每个场景是否都推动了人物或情节。' });
  }

  let summary;
  if (chars < 60) {
    summary = `这段文字约 ${chars} 字、${sentences.length} 句，样本较少。先把它扩到一段完整的场景，再做一次诊断。`;
  } else {
    summary = `这段文字约 ${chars} 字、${sentences.length} 句、${paragraphs.length} 段，平均句长 ${avgLen.toFixed(1)} 字。清晰度 ${clarity}、节奏感 ${rhythm}、感官画面 ${sensory}。以下是只提建议、不代写的诊断。`;
  }

  return {
    mode: 'offline',
    summary,
    stats: {
      chars,
      sentences: sentences.length,
      paragraphs: paragraphs.length,
      avgSentenceLen: Number(avgLen.toFixed(1)),
      longSentences,
      shortSentences,
      dialogueRatio: Number(dialogueRatio.toFixed(2)),
      sensoryHits,
      weakWords: weakTop.map(([w, c]) => ({ word: w, count: c })),
      repeated,
    },
    scores,
    suggestions,
  };
}

/* ---------------- AI 诊断 ---------------- */
async function buildAiDiagnosis(text, cfg) {
  const systemPrompt = [
    '你是中文写作诊断老师「墨研」。只做诊断和建议，不代替作者重写全文。',
    '请从清晰度、节奏感、画面/感官、对话张力、用词变化五个维度打分（0-100 的整数），并给出不超过 4 条具体、可操作的修改建议。',
    '只输出 JSON，不要输出 markdown 代码块或多余解释。JSON 格式：',
    '{"summary":"一两句总体评价","scores":{"clarity":0,"rhythm":0,"sensory":0,"dialogue":0,"variety":0},"suggestions":[{"title":"建议标题","detail":"具体建议，引用原文片段更好"}]}',
  ].join('\n');

  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `请诊断下面这段文字：\n\n${text}` },
      ],
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`AI 接口返回 ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const content = data.choices?.[0]?.message?.content || '';
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('AI 返回内容不是合法 JSON');
    parsed = JSON.parse(m[0]);
  }

  const base = buildOfflineDiagnosis(text);
  const labels = {
    clarity: '清晰度',
    rhythm: '节奏感',
    sensory: '画面/感官',
    dialogue: '对话张力',
    variety: '用词变化',
  };
  for (const key of Object.keys(labels)) {
    const v = parsed.scores && parsed.scores[key];
    base.scores[key] = {
      label: labels[key],
      value: clampScore(Number.isFinite(Number(v)) ? Number(v) : base.scores[key].value),
    };
  }
  if (typeof parsed.summary === 'string' && parsed.summary.trim()) base.summary = parsed.summary.trim();
  if (Array.isArray(parsed.suggestions) && parsed.suggestions.length) {
    base.suggestions = parsed.suggestions.slice(0, 4).map((s) => ({
      title: String((s && s.title) || '建议').slice(0, 40),
      detail: String((s && s.detail) || '').slice(0, 400),
    }));
  }
  base.mode = 'ai';
  return base;
}

app.post('/api/diagnose', async (req, res) => {
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: '请先输入要诊断的文字' });

  const cfg = aiConfig();
  if (cfg.configured) {
    try {
      const result = await buildAiDiagnosis(text, cfg);
      return res.json(result);
    } catch (err) {
      const fallback = buildOfflineDiagnosis(text);
      fallback.notice = `AI 诊断暂不可用（${err.message}），已自动降级为离线基础诊断。`;
      return res.json(fallback);
    }
  }
  const result = buildOfflineDiagnosis(text);
  return res.json(result);
});

app.listen(PORT, () => {
  console.log(`墨研 AI 已启动：http://localhost:${PORT}`);
  const cfg = aiConfig();
  console.log(cfg.configured ? `AI 引擎：${cfg.model}（${cfg.baseUrl}）` : 'AI 引擎：离线基础诊断（未配置 OPENAI_API_KEY）');
});
