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

const MAX_INPUT_CHARS = 12000;
const SCORE_LABELS = {
  clarity: '清晰度',
  rhythm: '节奏感',
  imagery: '画面感',
  emotion: '情绪感染力',
  dialogue: '对话张力',
};

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/* ---------------- 离线基础诊断（规则引擎） ---------------- */
const FUNCTION_WORDS = new Set(['的', '了', '是', '在', '我', '你', '他', '她', '它', '和', '与', '也', '就', '都', '很', '不', '有', '着', '过', '把', '被', '让', '给', '对', '从', '到', '向', '于', '之', '其', '此', '这', '那', '么', '吗', '呢', '啊', '吧', '一', '个', '们', '而', '及', '或', '但', '却', '又', '再', '还', '更', '最', '太', '将', '会', '能', '要', '可', '以', '为', '所', '上', '下', '中', '里', '外', '来', '去', '说', '道', '地', '得', '并', '且', '如', '若', '因']);
const WEAK_WORDS = ['非常', '十分', '很', '特别', '真的', '其实', '可能', '似乎', '仿佛', '好像', '然后', '于是', '突然', '忽然', '一下子', '简直', '无比', '极其', '相当', '比较', '有点', '有些', '一些', '各种', '许多', '很多'];
const SENSORY_WORDS = ['看', '听', '闻', '尝', '触', '摸', '光', '影', '色', '亮', '暗', '声', '响', '音', '味', '香', '臭', '甜', '苦', '酸', '辣', '冷', '热', '暖', '凉', '疼', '痛', '风', '雨', '雪', '雾', '烟', '气味', '冰凉', '滚烫', '潮湿', '干燥', '柔软', '粗糙'];
const EMOTION_WORDS = ['爱', '恨', '悲', '喜', '怒', '哀', '痛', '哭', '笑', '怕', '惊', '泪', '孤独', '寂寞', '颤', '慌', '焦虑', '忧', '愁', '温柔', '愤怒', '绝望', '希望', '沉默', '心跳', '呼吸', '思念', '委屈', '难过', '开心', '心疼', '害怕', '紧张', '不安', '释然'];
const IMAGERY_WORDS = ['雨', '雪', '风', '光', '灯', '窗', '门', '站牌', '信', '纸', '街', '路', '树', '花', '海', '山', '月光', '阳光', '影子', '烟', '酒', '茶', '咖啡', '钟', '车', '桥', '河', '湖', '星', '夜', '黄昏', '清晨', '雾', '火', '灰', '水面', '天空', '手', '眼睛', '伞', '台阶', '走廊'];
const EMOTION_MARK_STYLE = new Set(['哭', '笑', '泪', '颤', '沉默', '心跳', '呼吸']);

function splitSentences(text) {
  return text
    .split(/[。！？!?…\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function buildOfflineDiagnosis(rawText) {
  const text = String(rawText || '').trim();
  const plain = text.replace(/\s+/g, '');
  const chars = plain.length;
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const sentences = splitSentences(text);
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
  for (const w of SENSORY_WORDS) if (text.includes(w)) sensoryHits += 1;

  const emotionHits = EMOTION_WORDS.filter((w) => text.includes(w));
  const emotionDirect = emotionHits.filter((w) => !EMOTION_MARK_STYLE.has(w));
  const exclamCount = (text.match(/[！!]/g) || []).length;
  const questionCount = (text.match(/[？?]/g) || []).length;

  const deCount = text.split('的').length - 1;
  const deDensity = chars ? deCount / chars : 0;

  // 意象词（离线只做词表匹配，接入 AI 后由模型判断）
  const imageryItems = IMAGERY_WORDS.filter((w) => text.includes(w));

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
  const repeatedPhrases = new Set(repeated.map((r) => r.phrase));

  const uniqueRatio = plain ? new Set(plain).size / plain.length : 0;

  /* ---- 评分 ---- */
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

  let imagery = clampScore(35 + imageryItems.length * 8 + Math.min(12, sensoryHits * 3));
  let emotion = clampScore(42 + emotionHits.length * 6 + Math.min(8, exclamCount * 2) + Math.min(4, questionCount));
  if (emotionDirect.length >= 4 && emotionHits.length - emotionDirect.length <= 1) {
    emotion = clampScore(emotion - 6);
  }
  let dialogue = clampScore(40 + dialogueRatio * 160);
  if (dialogueRatio === 0) dialogue = chars > 200 ? 45 : 55;

  const scores = {
    clarity: { label: SCORE_LABELS.clarity, value: clarity },
    rhythm: { label: SCORE_LABELS.rhythm, value: rhythm },
    imagery: { label: SCORE_LABELS.imagery, value: imagery },
    emotion: { label: SCORE_LABELS.emotion, value: emotion },
    dialogue: { label: SCORE_LABELS.dialogue, value: dialogue },
  };

  /* ---- 逐句分析（只指出问题与方向，不改写原句） ---- */
  const sentenceAnalysis = sentences.slice(0, 30).map((s, i) => {
    const clean = s.replace(/\s+/g, '');
    const len = clean.length;
    const issues = [];
    const why = [];
    const how = [];
    const weakInSentence = WEAK_WORDS.filter((w) => s.includes(w));
    const deInSentence = s.split('的').length - 1;

    if (len > 45) {
      issues.push('句子过长');
      why.push(`共 ${len} 字，超过 45 字的建议上限，信息量偏大`);
      how.push('在转折或并列处断成两句，把核心动作放在前面');
    }
    if (weakInSentence.length > 0) {
      issues.push('程度词偏多');
      why.push(`包含「${weakInSentence.slice(0, 2).join('」「')}」等程度/虚词`);
      how.push('尝试删掉程度词，用一个具体的动作或细节来替代');
    }
    if (deInSentence >= 4) {
      issues.push('「的」字偏多');
      why.push(`本句出现 ${deInSentence} 个「的」，修饰语叠加`);
      how.push('把部分修饰改成短句，或直接写动作');
    }
    const repeatedInSentence = [...repeatedPhrases].filter((p) => clean.includes(p));
    if (repeatedInSentence.length > 0) {
      issues.push('用词重复');
      why.push(`重复出现「${repeatedInSentence[0]}」`);
      how.push('其中一处可以换成更具体的细节或同义表达');
    }

    return {
      index: i + 1,
      text: s.length > 60 ? `${s.slice(0, 60)}…` : s,
      length: len,
      issue: issues.join('、'),
      reason: why.join('；'),
      suggestion: how.join('；'),
    };
  });

  /* ---- 意象分析 ---- */
  let imageryComment;
  if (imageryItems.length >= 3) {
    imageryComment = `检测到较多具体意象（${imageryItems.slice(0, 8).join('、')}），画面有层次；可留意这些意象是否围绕同一条情绪线。`;
  } else if (imageryItems.length > 0) {
    imageryComment = `出现了「${imageryItems.join('」「')}」等意象，数量偏少。可以围绕其中一个核心意象再补一笔细节，让它承担情绪。`;
  } else {
    imageryComment = '离线模式未检测到常见具体意象，文字偏抽象。可以加入一个可触摸的物件或场景细节；接入 AI 后可做更细的意象判断。';
  }

  /* ---- 潜台词分析 ---- */
  let subtextNote;
  if (dialogueRatio > 0 && emotionDirect.length > 0) {
    subtextNote = `文本既有对白也直接出现了情绪词（${emotionDirect.slice(0, 3).join('、')}）。留意人物说出来的话和真实情绪之间是否有落差——落差本身就是潜台词。`;
  } else if (dialogueRatio > 0) {
    subtextNote = '文本含有对白。离线模式只能提示：留意人物表面上说的话和真实意图之间的差距，这通常是潜台词所在。';
  } else if (emotionDirect.length > 0) {
    subtextNote = `没有对白，情绪主要靠叙述直接点明（如「${emotionDirect.slice(0, 3).join('」「')}」）。可以尝试让人物通过动作、停顿或回避来表达，让读者自己读出情绪。`;
  } else {
    subtextNote = '当前没有对白，也没有直接点明情绪。潜台词需要结合具体场景判断，接入 AI 大模型后会做更细的分析。';
  }

  /* ---- 语言风格分析 ---- */
  const styleTags = [];
  if (avgLen <= 15) styleTags.push('句子短促');
  else if (avgLen <= 30) styleTags.push('句长适中');
  else styleTags.push('长句绵密');
  styleTags.push(dialogueRatio > 0.25 ? '对白驱动' : '叙述为主');
  styleTags.push(weakTotal >= Math.max(3, chars * 0.02) ? '表达偏直白' : '表达克制');
  if (uniqueRatio >= 0.55) styleTags.push('用词较丰富');
  if (imageryItems.length >= 3) styleTags.push('画面感较强');

  const styleComment = `平均句长约 ${avgLen.toFixed(1)} 字，对白占比约 ${Math.round(dialogueRatio * 100)}%，共 ${paragraphs.length} 段。以上为离线统计得出的风格标签，仅供参考。`;

  /* ---- 总体建议 ---- */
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
  if (emotionDirect.length >= 3 && imageryItems.length < 2) {
    suggestions.push({ title: '情绪可以藏进细节里', detail: `文中直接写了不少情绪（${emotionDirect.slice(0, 3).join('、')}），但具体细节较少。试着用动作或环境来承载同样的情绪，把结论留给读者。` });
  }
  if (suggestions.length === 0) {
    suggestions.push({ title: '整体平衡', detail: '句长、感官、用词都没有明显问题。下一步可以重点检查：每个场景是否都推动了人物或情节。' });
  }

  const summary = chars < 60
    ? `这段文字约 ${chars} 字、${sentences.length} 句，样本较少。先把它扩到一段完整的场景，再做一次诊断。`
    : `这段文字约 ${chars} 字、${sentences.length} 句、${paragraphs.length} 段，平均句长 ${avgLen.toFixed(1)} 字。清晰度 ${clarity}、节奏感 ${rhythm}、画面感 ${imagery}、情绪感染力 ${emotion}、对话张力 ${dialogue}。以下是只提建议、不代写的诊断。`;

  return {
    mode: 'offline',
    summary,
    scores,
    stats: {
      chars,
      sentences: sentences.length,
      paragraphs: paragraphs.length,
      avgSentenceLen: Number(avgLen.toFixed(1)),
      longSentences,
      shortSentences,
      dialogueRatio: Number(dialogueRatio.toFixed(2)),
      sensoryHits,
      emotionHits: emotionHits.length,
      weakWords: weakTop.map(([w, c]) => ({ word: w, count: c })),
      repeated,
    },
    sentences: sentenceAnalysis,
    imagery: { items: imageryItems, comment: imageryComment },
    subtext: { note: subtextNote },
    style: { tags: styleTags, comment: styleComment },
    suggestions,
  };
}

/* ---------------- AI 深度诊断 ---------------- */
const AI_SYSTEM_PROMPT = [
  '你是中文文学写作诊断助手「墨研」。核心原则：只给建议、不代写，尊重作者的原文、语气、节奏和个人风格。',
  '绝对禁止输出改写后的整段或整篇文字，也禁止给出可以直接整句替换的成品句子；建议只描述方向和手法。',
  '请从清晰度、节奏感、画面感、情绪感染力、对话张力五个维度打分（0-100 的整数）。',
  '同时给出：逐句分析（每句标出序号、原样摘录原文片段、问题类型、原因和改进方向；没有明显问题的句子也保留，issue 留空）、意象分析、潜台词分析、语言风格分析，以及不超过 4 条总体建议。',
  '只输出 JSON，不要输出 markdown 代码块或任何多余解释。JSON 格式如下：',
  '{"summary":"2-3 句总体评价","scores":{"clarity":0,"rhythm":0,"imagery":0,"emotion":0,"dialogue":0},',
  '"sentences":[{"index":1,"excerpt":"原样引用的一句原文，不要改写","issue":"问题类型，没有明显问题则留空","reason":"原因","suggestion":"修改方向建议，不要代写"}],',
  '"imagery":{"items":["检测到的意象词"],"comment":"意象分析"},',
  '"subtext":{"note":"潜台词分析"},',
  '"style":{"tags":["风格标签"],"comment":"语言风格分析"},',
  '"suggestions":[{"title":"建议标题","detail":"具体可操作的修改建议，只讲方向，不代写"}]}',
].join('\n');

function classifyAiError(err) {
  const status = err && err.status;
  const body = String((err && err.bodyText) || '').toLowerCase();
  const msg = String((err && err.message) || '').toLowerCase();

  if (err && (err.name === 'TimeoutError' || err.name === 'AbortError' || msg.includes('timeout'))) {
    return '请求超时，请检查网络或 OPENAI_PROXY 代理设置后重试。';
  }
  if (status === 401 || status === 403) {
    return 'API 密钥无效或没有权限，请检查服务端 .env 中的 OPENAI_API_KEY 是否正确。';
  }
  if (status === 429) {
    if (body.includes('insufficient_quota') || body.includes('no credits') || body.includes('billing') || body.includes('quota')) {
      return 'API 账户余额不足或额度已用完，请充值，或在 .env 中更换有额度的密钥。';
    }
    return '请求过于频繁（触发限流），请稍等片刻再试。';
  }
  if (status === 404) {
    return '模型或接口地址不存在，请检查 .env 中的 OPENAI_MODEL 和 OPENAI_BASE_URL。';
  }
  if (status >= 500) {
    return 'AI 服务暂时不可用（服务器错误），请稍后重试。';
  }
  if (msg.includes('fetch failed') || msg.includes('econnrefused') || msg.includes('enotfound') || msg.includes('etimedout')) {
    return '无法连接到 AI 接口（网络不可达），请检查网络连接或 OPENAI_PROXY 代理设置。';
  }
  if (msg.includes('不是合法 json')) {
    return 'AI 返回的内容格式异常，无法解析为诊断结果。';
  }
  return `AI 诊断出错：${(err && err.message) || '未知错误'}`.slice(0, 180);
}

async function buildAiDiagnosis(text, cfg, dispatcher) {
  const requestInit = {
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
        { role: 'system', content: AI_SYSTEM_PROMPT },
        { role: 'user', content: `请诊断下面这段文字（只诊断，不要改写）：\n\n${text}` },
      ],
    }),
    signal: AbortSignal.timeout(60000),
  };
  if (dispatcher) requestInit.dispatcher = dispatcher;

  let resp;
  try {
    resp = await fetch(`${cfg.baseUrl}/chat/completions`, requestInit);
  } catch (err) {
    throw err;
  }

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    const err = new Error(`AI 接口返回 ${resp.status}`);
    err.status = resp.status;
    err.bodyText = bodyText;
    throw err;
  }

  const data = await resp.json();
  const content = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content || '' : '';
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('AI 返回内容不是合法 JSON');
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      throw new Error('AI 返回内容不是合法 JSON');
    }
  }

  const base = buildOfflineDiagnosis(text);

  if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
    base.summary = parsed.summary.trim().slice(0, 1000);
  }

  const rawScores = (parsed.scores && typeof parsed.scores === 'object') ? parsed.scores : {};
  for (const key of Object.keys(SCORE_LABELS)) {
    let v = rawScores[key];
    if (v === undefined && key === 'imagery') v = rawScores.sensory;
    if (v !== undefined && Number.isFinite(Number(v))) {
      base.scores[key] = { label: SCORE_LABELS[key], value: clampScore(Number(v)) };
    }
  }

  if (Array.isArray(parsed.sentences) && parsed.sentences.length) {
    base.sentences = parsed.sentences.slice(0, 60).map((s, i) => ({
      index: Number.isFinite(Number(s && s.index)) ? Number(s.index) : i + 1,
      text: String((s && (s.excerpt || s.text)) || '').slice(0, 120),
      length: Number.isFinite(Number(s && s.length)) ? Number(s.length) : undefined,
      issue: String((s && s.issue) || '').slice(0, 60),
      reason: String((s && s.reason) || '').slice(0, 240),
      suggestion: String((s && s.suggestion) || '').slice(0, 240),
    }));
  }

  if (parsed.imagery && typeof parsed.imagery === 'object') {
    const items = Array.isArray(parsed.imagery.items) ? parsed.imagery.items.slice(0, 12).map((x) => String(x).slice(0, 20)) : base.imagery.items;
    base.imagery = { items, comment: String(parsed.imagery.comment || base.imagery.comment).slice(0, 500) };
  } else if (typeof parsed.imagery === 'string' && parsed.imagery.trim()) {
    base.imagery = { items: base.imagery.items, comment: parsed.imagery.trim().slice(0, 500) };
  }

  if (parsed.subtext && typeof parsed.subtext === 'object' && parsed.subtext.note) {
    base.subtext = { note: String(parsed.subtext.note).slice(0, 600) };
  } else if (typeof parsed.subtext === 'string' && parsed.subtext.trim()) {
    base.subtext = { note: parsed.subtext.trim().slice(0, 600) };
  }

  if (parsed.style && typeof parsed.style === 'object') {
    const tags = Array.isArray(parsed.style.tags) ? parsed.style.tags.slice(0, 6).map((t) => String(t).slice(0, 16)) : base.style.tags;
    base.style = { tags, comment: String(parsed.style.comment || base.style.comment).slice(0, 500) };
  } else if (typeof parsed.style === 'string' && parsed.style.trim()) {
    base.style = { tags: base.style.tags, comment: parsed.style.trim().slice(0, 500) };
  }

  if (Array.isArray(parsed.suggestions) && parsed.suggestions.length) {
    base.suggestions = parsed.suggestions.slice(0, 4).map((s) => ({
      title: String((s && s.title) || '建议').slice(0, 50),
      detail: String((s && s.detail) || '').slice(0, 500),
    }));
  }

  base.mode = 'ai';
  return base;
}

/* ---------------- 应用工厂 ---------------- */
function createApp(options) {
  const opts = options || {};
  const dataDir = opts.dataDir || process.env.MOYAN_DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const worksFile = path.join(dataDir, 'works.json');
  const trainingFile = path.join(dataDir, 'training.json');

  // AI 配置（测试可注入；密钥只存在服务端）
  let cfg;
  if (opts.aiConfig) {
    cfg = {
      apiKey: opts.aiConfig.apiKey || '',
      baseUrl: String(opts.aiConfig.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: opts.aiConfig.model || 'gpt-4o-mini',
      proxy: opts.aiConfig.proxy || '',
    };
  } else {
    cfg = {
      apiKey: process.env.OPENAI_API_KEY || '',
      baseUrl: String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      proxy: process.env.OPENAI_PROXY || '',
    };
  }
  cfg.configured = Boolean(cfg.apiKey);

  let dispatcher = null;
  if (cfg.proxy) {
    try {
      const { ProxyAgent } = require('undici');
      dispatcher = new ProxyAgent(cfg.proxy);
    } catch (err) {
      console.warn('代理初始化失败：', err.message);
    }
  }

  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  };
  const writeJson = (file, data) => {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  };

  const app = express();
  const port = opts.port || Number(process.env.PORT) || 3000;
  app.locals.port = port;
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/status', (req, res) => {
    res.json({
      name: '墨研 AI',
      version: require('./package.json').version,
      aiConfigured: cfg.configured,
      model: cfg.configured ? cfg.model : null,
      engine: cfg.configured ? 'OpenAI 兼容接口' : '离线基础诊断',
    });
  });

  /* ---- 作品管理 ---- */
  app.get('/api/works', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    let works = readJson(worksFile, []);
    if (q) {
      works = works.filter((w) => `${w.title || ''}\n${w.content || ''}`.toLowerCase().includes(q));
    }
    res.json(works);
  });

  app.post('/api/works', (req, res) => {
    const { title, content } = req.body || {};
    if (typeof content !== 'string') return res.status(400).json({ error: 'content 必须为字符串' });
    if (content.length > 200000) return res.status(400).json({ error: '作品内容过长' });
    const works = readJson(worksFile, []);
    const now = new Date().toISOString();
    const work = {
      id: crypto.randomUUID(),
      title: (typeof title === 'string' && title.trim()) || '未命名作品',
      content,
      createdAt: now,
      updatedAt: now,
    };
    works.unshift(work);
    writeJson(worksFile, works);
    res.status(201).json(work);
  });

  app.put('/api/works/:id', (req, res) => {
    const works = readJson(worksFile, []);
    const idx = works.findIndex((w) => w.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: '作品不存在' });
    const { title, content } = req.body || {};
    if (typeof title === 'string') works[idx].title = title.trim() || '未命名作品';
    if (typeof content === 'string') {
      if (content.length > 200000) return res.status(400).json({ error: '作品内容过长' });
      works[idx].content = content;
    }
    works[idx].updatedAt = new Date().toISOString();
    writeJson(worksFile, works);
    res.json(works[idx]);
  });

  app.delete('/api/works/:id', (req, res) => {
    const works = readJson(worksFile, []);
    const next = works.filter((w) => w.id !== req.params.id);
    if (next.length === works.length) return res.status(404).json({ error: '作品不存在' });
    writeJson(worksFile, next);
    res.json({ ok: true });
  });

  /* ---- 七日训练 ---- */
  app.get('/api/training', (req, res) => {
    res.json(readJson(trainingFile, {}));
  });

  app.post('/api/training/checkin', (req, res) => {
    const day = Number(req.body && req.body.day);
    const note = typeof (req.body && req.body.note) === 'string' ? req.body.note.slice(0, 2000) : '';
    if (!Number.isInteger(day) || day < 1 || day > 7) return res.status(400).json({ error: 'day 必须为 1-7' });
    const data = readJson(trainingFile, {});
    data[day] = { done: true, note, date: new Date().toISOString() };
    writeJson(trainingFile, data);
    res.json(data);
  });

  /* ---- 诊断 ---- */
  app.post('/api/diagnose', async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return res.status(400).json({ error: '请先输入要诊断的文字' });
    if (text.length > MAX_INPUT_CHARS) {
      return res.status(400).json({ error: `文本过长（当前 ${text.length} 字），请分段诊断，单次最多 ${MAX_INPUT_CHARS} 字` });
    }

    if (cfg.configured) {
      try {
        const result = await buildAiDiagnosis(text, cfg, dispatcher);
        return res.json(result);
      } catch (err) {
        const fallback = buildOfflineDiagnosis(text);
        fallback.notice = `${classifyAiError(err)}已自动降级为离线基础诊断。`;
        return res.json(fallback);
      }
    }
    return res.json(buildOfflineDiagnosis(text));
  });

  // 未匹配的 API 返回 JSON，而不是 HTML
  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

  // 请求体 JSON 解析失败等错误统一返回 JSON
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: '请求体不是合法的 JSON' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: '请求体过大' });
    }
    console.error('服务错误：', err && err.message);
    return res.status(500).json({ error: '服务器内部错误' });
  });

  return app;
}

module.exports = { createApp, buildOfflineDiagnosis };

if (require.main === module) {
  const app = createApp();
  app.listen(app.locals.port, () => {
    console.log(`墨研 AI 已启动：http://localhost:${app.locals.port}`);
    const configured = Boolean(process.env.OPENAI_API_KEY);
    console.log(configured
      ? `AI 引擎：${process.env.OPENAI_MODEL || 'gpt-4o-mini'}（${(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')}）`
      : 'AI 引擎：离线基础诊断（未配置 OPENAI_API_KEY）');
  });
}
