const $ = (sel) => document.querySelector(sel);

const DRAFT_KEY = 'moyan_draft_v1';
const AUTOSAVE_DELAY = 1800;

const TRAINING_DAYS = [
  { day: 1, theme: '观察', prompt: '写一段 150 字左右的环境描写，只写你看到、听到的，不写任何感受和评价。' },
  { day: 2, theme: '动作', prompt: '写 100 字，一个人紧张时的连续动作。全文不能出现「紧张」「害怕」这类词。' },
  { day: 3, theme: '对话', prompt: '写 6 句对话，不写心理和环境，只靠台词让读者看出两人的关系。' },
  { day: 4, theme: '节奏', prompt: '用长短句交替的方式写一段雨夜，至少 3 个短句（12 字以内）。' },
  { day: 5, theme: '细节', prompt: '挑一件你桌上的日常物品，写 120 字，让读者能猜出主人的性格。' },
  { day: 6, theme: '感官', prompt: '写 100 字，至少包含视觉、听觉、触觉（或嗅觉）三种感官。' },
  { day: 7, theme: '修改', prompt: '翻出你之前写的任意一段，对照诊断结果改一遍，并在这里记下你改了什么。' },
];

const state = {
  currentWorkId: null,
  works: [],
  training: {},
  diagnosing: false,
};

/* ---------- 基础工具 ---------- */
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2400);
}

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatClock(d) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function api(url, options) {
  let resp;
  try {
    resp = await fetch(url, options);
  } catch {
    throw new Error('无法连接到本地服务，请确认墨研 AI 正在运行');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `请求失败（${resp.status}）`);
  return data;
}

/* ---------- 写作区：草稿与自动保存 ---------- */
function updateCharCount() {
  const len = $('#editor').value.replace(/\s/g, '').length;
  $('#charCount').textContent = `${len} 字`;
}

function setSaveStatus(text) {
  $('#saveStatus').textContent = text || '';
}

function saveDraft() {
  try {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        title: $('#titleInput').value,
        content: $('#editor').value,
        workId: state.currentWorkId,
      })
    );
    return true;
  } catch {
    setSaveStatus('本地草稿保存失败（浏览器存储不可用），请手动保存作品');
    return false;
  }
}

function restoreDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (!draft) return;
    $('#titleInput').value = draft.title || '';
    $('#editor').value = draft.content || '';
    state.currentWorkId = draft.workId || null;
  } catch {
    /* 忽略损坏的草稿 */
  }
  updateCharCount();
}

const autosaver = MoyanAutosave.createAutosaver({
  delay: AUTOSAVE_DELAY,
  save: (snapshot) => {
    if (!snapshot.workId) return Promise.resolve(null);
    return api(`/api/works/${snapshot.workId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: snapshot.title, content: snapshot.content }),
    });
  },
  onSuccess: (snapshot, work) => {
    if (!work) return;
    const idx = state.works.findIndex((w) => w.id === work.id);
    if (idx !== -1) state.works[idx] = work;
    if (state.currentWorkId === work.id) {
      setSaveStatus(`已自动保存 ${formatClock(new Date())}`);
    }
  },
  onError: (err, snapshot) => {
    if (state.currentWorkId === snapshot.workId) {
      setSaveStatus('自动保存失败，修改已保留，稍后会自动重试或请手动保存');
    }
  },
});

function scheduleAutosave() {
  saveDraft();
  if (state.currentWorkId) {
    // 传入不可变快照；调度器会串行排队，在途保存结束后自动补存最新内容
    autosaver.schedule({
      workId: state.currentWorkId,
      title: $('#titleInput').value.trim(),
      content: $('#editor').value,
    });
  } else {
    setSaveStatus(`草稿已存本地 ${formatClock(new Date())}`);
  }
}

function resetEditor() {
  // 先把上一部作品尚未写完的改动送出，再新建空白作品
  autosaver.flush();
  state.currentWorkId = null;
  $('#titleInput').value = '';
  $('#editor').value = '';
  saveDraft();
  updateCharCount();
  setSaveStatus('');
  $('#resultCard').classList.add('hidden');
  toast('已新建空白作品');
  $('#titleInput').focus();
}

async function saveWork() {
  const title = $('#titleInput').value.trim();
  const content = $('#editor').value;
  if (!content.trim()) return toast('先写点内容再保存吧');

  // 等排在队列里的自动保存全部完成后，再提交最新内容，避免旧内容覆盖新内容
  await autosaver.flush();
  const btn = $('#btnSave');
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    let work;
    if (state.currentWorkId) {
      work = await api(`/api/works/${state.currentWorkId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content }),
      });
      toast('作品已更新');
    } else {
      work = await api('/api/works', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content }),
      });
      state.currentWorkId = work.id;
      toast('作品已保存');
    }
    if (!$('#titleInput').value.trim()) $('#titleInput').value = work.title;
    saveDraft();
    setSaveStatus(`已保存 ${formatClock(new Date())}`);
    await loadWorks($('#worksSearch').value);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '保存作品';
  }
}

/* ---------- 诊断结果渲染 ---------- */
function renderScores(scores) {
  const box = $('#scores');
  box.innerHTML = '';
  Object.values(scores).forEach((item) => {
    const row = document.createElement('div');
    row.className = 'score-row';
    row.innerHTML = `
      <span>${esc(item.label)}</span>
      <div class="score-bar"><div class="score-fill" style="width:${Math.max(0, Math.min(100, item.value))}%"></div></div>
      <span class="score-num">${item.value}</span>`;
    box.appendChild(row);
  });
}

function renderStats(stats) {
  const chips = [];
  chips.push(`约 ${stats.chars} 字`);
  chips.push(`${stats.sentences} 句`);
  chips.push(`${stats.paragraphs} 段`);
  chips.push(`平均句长 ${stats.avgSentenceLen}`);
  if (stats.longSentences > 0) chips.push(`长句 ${stats.longSentences}`);
  chips.push(`对白占比 ${Math.round((stats.dialogueRatio || 0) * 100)}%`);
  if (stats.sensoryHits > 0) chips.push(`感官词 ${stats.sensoryHits}`);
  if (stats.repeated && stats.repeated.length) {
    chips.push(`重复词：${stats.repeated.map((r) => r.phrase).join('、')}`);
  }
  $('#statChips').innerHTML = chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('');
}

function renderSentences(sentences) {
  const box = $('#sentences');
  if (!Array.isArray(sentences) || sentences.length === 0) {
    box.innerHTML = '<div class="empty small">没有可分析的句子。</div>';
    return;
  }
  box.innerHTML = sentences
    .map((s) => {
      const hasIssue = Boolean(s.issue && String(s.issue).trim());
      return `
      <div class="sentence-item ${hasIssue ? 'warn' : 'ok'}">
        <div class="sentence-head">
          <span class="sentence-no">第 ${esc(s.index)} 句</span>
          ${hasIssue ? `<span class="issue-tag">${esc(s.issue)}</span>` : '<span class="ok-tag">未发现明显问题</span>'}
        </div>
        <p class="sentence-text">「${esc(s.text)}」</p>
        ${hasIssue ? `
          <p class="sentence-note"><strong>原因：</strong>${esc(s.reason || '—')}</p>
          <p class="sentence-note"><strong>建议：</strong>${esc(s.suggestion || '—')}</p>` : ''}
      </div>`;
    })
    .join('');
}

function renderListTags(box, items) {
  if (!items || !items.length) {
    box.innerHTML = '<span class="muted">未检测到</span>';
    return;
  }
  box.innerHTML = items.map((t) => `<span class="chip">${esc(t)}</span>`).join('');
}

function renderDiagnosis(data) {
  const card = $('#resultCard');
  card.classList.remove('hidden');

  const mode = $('#modeBadge');
  if (data.mode === 'ai') {
    mode.textContent = 'AI 深度诊断';
    mode.className = 'badge small online';
  } else {
    mode.textContent = '离线基础诊断';
    mode.className = 'badge small';
  }

  const notice = $('#notice');
  if (data.notice) {
    notice.textContent = data.notice;
    notice.classList.remove('hidden');
  } else {
    notice.classList.add('hidden');
  }

  $('#summary').textContent = data.summary || '';
  renderScores(data.scores || {});
  renderStats(data.stats || {});
  renderSentences(data.sentences);

  const imagery = data.imagery || {};
  renderListTags($('#imageryItems'), imagery.items);
  $('#imageryComment').textContent = imagery.comment || '';
  $('#subtextNote').textContent = (data.subtext && data.subtext.note) || '';
  const style = data.style || {};
  renderListTags($('#styleTags'), style.tags);
  $('#styleComment').textContent = style.comment || '';

  $('#suggestions').innerHTML = (data.suggestions || [])
    .map((s) => `<li><strong>${esc(s.title)}：</strong>${esc(s.detail)}</li>`)
    .join('');
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ---------- 诊断 ---------- */
async function diagnose() {
  const text = $('#editor').value.trim();
  if (!text) return toast('请先写一段文字再诊断');
  if (state.diagnosing) return;

  state.diagnosing = true;
  const btn = $('#btnDiagnose');
  btn.disabled = true;
  btn.textContent = '诊断中…';
  $('#resultCard').classList.add('hidden');
  $('#loadingCard').classList.remove('hidden');
  $('#loadingText').textContent = '正在分析文字，请稍候…';

  try {
    const data = await api('/api/diagnose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    renderDiagnosis(data);
  } catch (err) {
    toast(err.message);
  } finally {
    state.diagnosing = false;
    btn.disabled = false;
    btn.textContent = '诊断这段文字';
    $('#loadingCard').classList.add('hidden');
  }
}

/* ---------- 作品列表与搜索 ---------- */
async function loadWorks(query) {
  const q = String(query == null ? $('#worksSearch').value : query).trim();
  try {
    state.works = await api(q ? `/api/works?q=${encodeURIComponent(q)}` : '/api/works');
  } catch {
    state.works = [];
  }
  const list = $('#worksList');
  $('#worksCount').textContent = state.works.length ? `共 ${state.works.length} 篇` : '';

  if (!state.works.length) {
    list.innerHTML = q
      ? `<div class="empty">没有找到包含「${esc(q)}」的作品。</div>`
      : '<div class="empty">还没有保存的作品，去「写作」页写一段并点击「保存作品」吧。</div>';
    return;
  }
  list.innerHTML = state.works
    .map(
      (w) => `
      <div class="work-item" data-id="${esc(w.id)}">
        <h3 class="work-title">${esc(w.title)}</h3>
        <p class="work-excerpt">${esc((w.content || '').slice(0, 110))}${(w.content || '').length > 110 ? '…' : ''}</p>
        <div class="work-meta">
          <span>${esc(formatTime(w.updatedAt))} · ${(w.content || '').replace(/\s/g, '').length} 字</span>
          <span class="work-actions">
            <button class="btn" data-action="open">打开</button>
            <button class="btn ghost" data-action="delete">删除</button>
          </span>
        </div>
      </div>`
    )
    .join('');
}

let searchTimer = null;
$('#worksSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadWorks($('#worksSearch').value), 250);
});

$('#worksList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const item = e.target.closest('.work-item');
  const id = item && item.dataset.id;
  const work = state.works.find((w) => w.id === id);
  if (!work) return;

  if (btn.dataset.action === 'open') {
    // 切换作品前先把当前作品的待保存改动送出
    autosaver.flush();
    state.currentWorkId = work.id;
    $('#titleInput').value = work.title;
    $('#editor').value = work.content;
    saveDraft();
    updateCharCount();
    setSaveStatus(`已打开，修改会自动保存`);
    $('#resultCard').classList.add('hidden');
    switchTab('write');
  } else if (btn.dataset.action === 'delete') {
    if (!confirm(`确定删除《${work.title}》吗？此操作不可恢复。`)) return;
    try {
      await api(`/api/works/${work.id}`, { method: 'DELETE' });
      if (state.currentWorkId === work.id) {
        state.currentWorkId = null;
        saveDraft();
      }
      await loadWorks($('#worksSearch').value);
      toast('已删除');
    } catch (err) {
      toast(err.message);
    }
  }
});

/* ---------- 七日训练 ---------- */
function renderTraining() {
  const list = $('#trainList');
  const doneCount = TRAINING_DAYS.filter((d) => state.training[d.day] && state.training[d.day].done).length;
  $('#trainProgress').textContent = `已完成 ${doneCount} / 7`;
  list.innerHTML = TRAINING_DAYS.map((d) => {
    const rec = state.training[d.day];
    const done = rec && rec.done;
    return `
      <div class="day-card ${done ? 'done' : ''}" data-day="${d.day}">
        <div class="day-head">
          <span class="day-no">第 ${d.day} 天 · ${esc(d.theme)}</span>
          <span class="day-status">${done ? `已完成 ${esc(formatTime(rec.date))}` : '未完成'}</span>
        </div>
        <p class="day-theme">练习：${esc(d.theme)}</p>
        <p class="day-prompt">${esc(d.prompt)}</p>
        <textarea class="day-note" placeholder="写下你的练习或一句心得…">${esc((rec && rec.note) || '')}</textarea>
        <button class="btn ${done ? '' : 'primary'}" data-action="checkin">${done ? '更新记录' : '标记完成'}</button>
      </div>`;
  }).join('');
}

async function loadTraining() {
  try {
    state.training = await api('/api/training');
  } catch {
    state.training = {};
  }
  renderTraining();
}

$('#trainList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action="checkin"]');
  if (!btn) return;
  const card = e.target.closest('.day-card');
  const day = Number(card.dataset.day);
  const note = card.querySelector('.day-note').value;
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    state.training = await api('/api/training/checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ day, note }),
    });
    renderTraining();
    toast(`第 ${day} 天记录已保存`);
  } catch (err) {
    toast(err.message);
    btn.disabled = false;
    btn.textContent = '标记完成';
  }
});

/* ---------- 标签切换 & 初始化 ---------- */
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
}

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    switchTab(t.dataset.tab);
    if (t.dataset.tab === 'works') loadWorks($('#worksSearch').value);
    if (t.dataset.tab === 'training') loadTraining();
  });
});

$('#editor').addEventListener('input', () => {
  updateCharCount();
  scheduleAutosave();
});
$('#titleInput').addEventListener('input', scheduleAutosave);
$('#btnNew').addEventListener('click', resetEditor);
$('#btnSave').addEventListener('click', saveWork);
$('#btnDiagnose').addEventListener('click', diagnose);

(async function init() {
  restoreDraft();
  try {
    const status = await api('/api/status');
    const badge = $('#engineBadge');
    if (status.aiConfigured) {
      badge.textContent = `已接入 AI：${status.model}`;
      badge.classList.add('online');
    } else {
      badge.textContent = '离线基础诊断（未配置 API Key）';
    }
  } catch {
    $('#engineBadge').textContent = '服务未连接';
  }
})();
