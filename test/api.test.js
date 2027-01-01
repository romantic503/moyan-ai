const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp, buildOfflineDiagnosis } = require('../server.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'moyan-test-'));
}

function startApp(options) {
  const app = createApp(options);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function startMockOpenAI(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        requests.push({ method: req.method, url: req.url, headers: req.headers, body });
        handler(req, res, body);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        requests,
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      });
    });
  });
}

function postJson(url, data) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

const SAMPLE_TEXT =
  '那天的雨来得很突然。她站在公交站牌下，手里攥着一封没寄出的信，纸角被雨水洇湿，字迹慢慢晕开。车一辆辆过去，她始终没有上车。远处有人在喊她的名字，声音被雨声切碎，她却没有回头。';

/* ---------------- 基础与离线诊断 ---------------- */
test('GET /api/status 返回版本与离线状态', async (t) => {
  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: '' },
  });
  t.after(() => server.close());

  const res = await fetch(`${base}/api/status`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.name, '墨研 AI');
  assert.equal(body.version, '0.2.0');
  assert.equal(body.aiConfigured, false);
  assert.equal(body.engine, '离线基础诊断');
});

test('POST /api/diagnose 离线模式返回完整的 2.0 诊断结构', async (t) => {
  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: '' },
  });
  t.after(() => server.close());

  const res = await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT });
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.mode, 'offline');
  assert.equal(typeof data.summary, 'string');
  assert.ok(data.summary.length > 0);

  // 五个维度：清晰度、节奏感、画面感、情绪感染力、对话张力
  assert.deepEqual(Object.keys(data.scores).sort(), ['clarity', 'dialogue', 'emotion', 'imagery', 'rhythm']);
  for (const key of Object.keys(data.scores)) {
    const s = data.scores[key];
    assert.equal(typeof s.label, 'string');
    assert.ok(Number.isInteger(s.value) && s.value >= 0 && s.value <= 100, `${key} 分数应在 0-100`);
  }

  // 逐句分析
  assert.ok(Array.isArray(data.sentences));
  assert.ok(data.sentences.length > 0);
  for (const s of data.sentences) {
    assert.ok(Number.isInteger(s.index) && s.index >= 1);
    assert.equal(typeof s.text, 'string');
    assert.equal(typeof s.issue, 'string');
    assert.equal(typeof s.reason, 'string');
    assert.equal(typeof s.suggestion, 'string');
  }

  // 意象 / 潜台词 / 语言风格
  assert.ok(Array.isArray(data.imagery.items));
  assert.equal(typeof data.imagery.comment, 'string');
  assert.equal(typeof data.subtext.note, 'string');
  assert.ok(Array.isArray(data.style.tags));
  assert.equal(typeof data.style.comment, 'string');

  // 总体建议与统计
  assert.ok(Array.isArray(data.suggestions) && data.suggestions.length > 0);
  assert.equal(data.stats.chars, SAMPLE_TEXT.replace(/\s/g, '').length);
  assert.ok(data.stats.sentences > 0);
});

test('离线诊断：问题句能被标出原因与建议，且不改写原文', async () => {
  const longSentence =
    '那天的雨来得很突然而且非常大，她站在公交站牌下面手里紧紧攥着一封从来没有寄出去的信，纸角早已经被雨水洇湿了，上面的字迹也慢慢晕开变得模糊起来。';
  const result = buildOfflineDiagnosis(longSentence);

  const warned = result.sentences.find((s) => s.issue.length > 0);
  assert.ok(warned, '应至少有一句被标出问题');
  assert.ok(warned.issue.includes('句子过长'));
  assert.ok(warned.reason.includes('45'));
  assert.ok(warned.suggestion.length > 0);
  // 句子摘录来自原文，诊断不会产生改写结果字段
  assert.ok(longSentence.includes(warned.text.replace(/…$/, '')));
  assert.equal(result.rewritten, undefined);
});

test('POST /api/diagnose 空内容返回 400 与中文错误', async (t) => {
  const { server, base } = await startApp({ dataDir: tempDir(), aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  const res = await postJson(`${base}/api/diagnose`, { text: '   ' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, '请先输入要诊断的文字');
});

test('POST /api/diagnose 超长文本返回 400', async (t) => {
  const { server, base } = await startApp({ dataDir: tempDir(), aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  const res = await postJson(`${base}/api/diagnose`, { text: '字'.repeat(12001) });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.error.includes('文本过长'));
});

/* ---------------- 作品管理 ---------------- */
test('作品 CRUD 与搜索、持久化', async (t) => {
  const dataDir = tempDir();
  const { server, base } = await startApp({ dataDir, aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  // 初始为空
  let res = await fetch(`${base}/api/works`);
  assert.deepEqual(await res.json(), []);

  // 非法创建
  res = await postJson(`${base}/api/works`, { title: '无正文' });
  assert.equal(res.status, 400);

  // 创建两篇
  res = await postJson(`${base}/api/works`, { title: '雨夜', content: '雨下得很大，她站在站牌下。' });
  assert.equal(res.status, 201);
  const w1 = await res.json();
  assert.ok(w1.id);
  assert.equal(w1.title, '雨夜');
  assert.equal(typeof w1.updatedAt, 'string');

  res = await postJson(`${base}/api/works`, { title: '清晨', content: '阳光照进了窗户。' });
  const w2 = await res.json();

  // 列表（按更新时间倒序，新的在前）
  res = await fetch(`${base}/api/works`);
  let list = await res.json();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, w2.id);

  // 搜索：标题 / 正文
  res = await fetch(`${base}/api/works?q=${encodeURIComponent('站牌')}`);
  list = await res.json();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, w1.id);

  res = await fetch(`${base}/api/works?q=${encodeURIComponent('不存在关键词')}`);
  list = await res.json();
  assert.equal(list.length, 0);

  // 更新
  res = await fetch(`${base}/api/works/${w1.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '雨夜（改）', content: '更新后的正文。' }),
  });
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.title, '雨夜（改）');
  assert.equal(updated.content, '更新后的正文。');
  assert.equal(updated.createdAt, w1.createdAt);
  assert.ok(new Date(updated.updatedAt) >= new Date(w1.updatedAt));

  // 更新不存在作品
  res = await fetch(`${base}/api/works/not-exist`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'x' }),
  });
  assert.equal(res.status, 404);

  // 持久化文件
  const file = path.join(dataDir, 'works.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.length, 2);
  assert.equal(saved.find((w) => w.id === w1.id).title, '雨夜（改）');

  // 删除
  res = await fetch(`${base}/api/works/${w1.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/api/works/${w1.id}`, { method: 'DELETE' });
  assert.equal(res.status, 404);

  res = await fetch(`${base}/api/works`);
  list = await res.json();
  assert.equal(list.length, 1);
});

/* ---------------- 七日训练 ---------------- */
test('七日训练：非法 day 返回 400，正常打卡持久化', async (t) => {
  const dataDir = tempDir();
  const { server, base } = await startApp({ dataDir, aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/training`);
  assert.deepEqual(await res.json(), {});

  res = await postJson(`${base}/api/training/checkin`, { day: 8, note: 'x' });
  assert.equal(res.status, 400);
  res = await postJson(`${base}/api/training/checkin`, { day: 'a', note: 'x' });
  assert.equal(res.status, 400);

  res = await postJson(`${base}/api/training/checkin`, { day: 3, note: '对话练习心得' });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data['3'].done, true);
  assert.equal(data['3'].note, '对话练习心得');
  assert.equal(typeof data['3'].date, 'string');

  res = await fetch(`${base}/api/training`);
  const stored = await res.json();
  assert.equal(stored['3'].note, '对话练习心得');

  const file = JSON.parse(fs.readFileSync(path.join(dataDir, 'training.json'), 'utf8'));
  assert.equal(file['3'].done, true);
});

/* ---------------- AI 深度诊断（本地 mock，不访问真实模型） ---------------- */
test('AI 诊断：正常返回并归一化为 2.0 结构，密钥只在服务端请求头中', async (t) => {
  const aiPayload = {
    summary: '文字克制，画面集中。',
    scores: { clarity: 81, rhythm: 72, imagery: 66, emotion: 58, dialogue: 30 },
    sentences: [
      { index: 1, excerpt: '那天的雨来得很突然。', issue: '', reason: '', suggestion: '' },
      { index: 2, excerpt: '车一辆辆过去，她始终没有上车。', issue: '节奏稍平', reason: '连续动作缺少停顿', suggestion: '可在动作之间留一个停顿' },
    ],
    imagery: { items: ['雨', '站牌', '信'], comment: '意象统一在等待与错过。' },
    subtext: { note: '没有上车的动作，比直接写难过更有潜台词。' },
    style: { tags: ['克制', '叙述为主'], comment: '句子偏短，留白较多。' },
    suggestions: [{ title: '保留留白', detail: '结尾的回头可以再延迟半拍。' }],
  };
  const mock = await startMockOpenAI((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(aiPayload) } }] }));
  });
  t.after(() => mock.server.close());

  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: 'test-key-123', baseUrl: mock.baseUrl, model: 'mock-model' },
  });
  t.after(() => server.close());

  const res = await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT });
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.mode, 'ai');
  assert.equal(data.notice, undefined);
  assert.equal(data.summary, '文字克制，画面集中。');
  assert.equal(data.scores.clarity.value, 81);
  assert.equal(data.scores.emotion.value, 58);
  assert.equal(data.sentences.length, 2);
  assert.equal(data.sentences[1].issue, '节奏稍平');
  assert.deepEqual(data.imagery.items, ['雨', '站牌', '信']);
  assert.equal(data.subtext.note, '没有上车的动作，比直接写难过更有潜台词。');
  assert.deepEqual(data.style.tags, ['克制', '叙述为主']);
  assert.equal(data.suggestions[0].title, '保留留白');
  assert.ok(data.stats.chars > 0, '即使走 AI 诊断也保留本地统计');

  // 检查服务端如何调用模型接口
  assert.equal(mock.requests.length, 1);
  const r = mock.requests[0];
  assert.equal(r.url, '/v1/chat/completions');
  assert.equal(r.method, 'POST');
  assert.equal(r.headers.authorization, 'Bearer test-key-123');
  const sent = JSON.parse(r.body);
  assert.equal(sent.model, 'mock-model');
  assert.equal(sent.messages[0].role, 'system');
  assert.ok(sent.messages[0].content.includes('只给建议、不代写'));
  assert.ok(sent.messages[1].content.includes(SAMPLE_TEXT));
});

test('AI 诊断：余额不足 429 时给出明确提示并降级离线', async (t) => {
  const mock = await startMockOpenAI((req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'You have no credits remaining.', type: 'insufficient_quota' } }));
  });
  t.after(() => mock.server.close());

  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: 'k', baseUrl: mock.baseUrl },
  });
  t.after(() => server.close());

  const res = await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.mode, 'offline');
  assert.ok(data.notice.includes('余额不足'), '应提示余额不足');
  assert.ok(data.notice.includes('已自动降级为离线基础诊断'));
  assert.ok(data.sentences.length > 0, '降级后仍返回完整的离线诊断');
});

test('AI 诊断：密钥无效 401 时给出明确提示并降级离线', async (t) => {
  const mock = await startMockOpenAI((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Incorrect API key provided.' } }));
  });
  t.after(() => mock.server.close());

  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: 'bad-key', baseUrl: mock.baseUrl },
  });
  t.after(() => server.close());

  const data = await (await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT })).json();
  assert.equal(data.mode, 'offline');
  assert.ok(data.notice.includes('密钥无效'));
});

test('AI 诊断：接口不可达（网络错误）时提示检查网络/代理并降级离线', async (t) => {
  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' },
  });
  t.after(() => server.close());

  const data = await (await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT })).json();
  assert.equal(data.mode, 'offline');
  assert.ok(
    data.notice.includes('无法连接') || data.notice.includes('网络'),
    `应提示网络/代理问题，实际：${data.notice}`
  );
});

test('AI 诊断：模型返回非 JSON 内容时提示格式异常并降级离线', async (t) => {
  const mock = await startMockOpenAI((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '抱歉，我无法输出 JSON' } }] }));
  });
  t.after(() => mock.server.close());

  const { server, base } = await startApp({
    dataDir: tempDir(),
    aiConfig: { apiKey: 'k', baseUrl: mock.baseUrl },
  });
  t.after(() => server.close());

  const data = await (await postJson(`${base}/api/diagnose`, { text: SAMPLE_TEXT })).json();
  assert.equal(data.mode, 'offline');
  assert.ok(data.notice.includes('格式异常'));
});

/* ---------------- 静态资源与错误处理 ---------------- */
test('首页可访问，前端代码中不包含任何 API Key', async (t) => {
  const { server, base } = await startApp({ dataDir: tempDir(), aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(html.includes('墨研 AI'));

  for (const file of ['app.js', 'autosave.js', 'style.css', 'index.html']) {
    const r = await fetch(`${base}/${file}`);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.ok(!/sk-(proj-)?[A-Za-z0-9_-]{20,}/.test(text), `${file} 不应包含 API Key`);
  }
});

test('未知 API 返回 JSON 404，非法 JSON 请求体返回 400', async (t) => {
  const { server, base } = await startApp({ dataDir: tempDir(), aiConfig: { apiKey: '' } });
  t.after(() => server.close());

  let res = await fetch(`${base}/api/not-exist`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, '接口不存在');

  res = await fetch(`${base}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json',
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, '请求体不是合法的 JSON');
});
