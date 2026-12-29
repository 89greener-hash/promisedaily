/* 매일아침다짐하나 - 레트로 윈도우 PWA 메인 스크립트 */

const STORAGE_KEY = 'daily_quote_app_v1';
const KST_OFFSET = 9 * 3600 * 1000;

const DEFAULT_STATE = {
  config: {
    workerUrl: '',
    fbUrl: '',
    roomCode: '',
    exposeMode: 'all', // 'all' | 'topic'
    focusTopic: ''
  },
  topics: ['독서', '인생다짐', '공부'],
  quotes: [
    {
      id: 'sample-1',
      text: '삶은 속도가 아니라 방향이다. 오늘 한 걸음이 내일의 나를 만든다.',
      topic: '독서',
      views: 0,
      createdAt: '2026-12-16T00:00:00.000Z',
      lastViewedAt: null,
      imageDataUrl: ''
    },
    {
      id: 'sample-2',
      text: '작은 습관의 복리가 결국 가장 큰 차이를 만들어 낸다.',
      topic: '인생다짐',
      views: 0,
      createdAt: '2026-12-16T00:00:00.000Z',
      lastViewedAt: null,
      imageDataUrl: ''
    }
  ],
  dailyState: {
    date: '',         // YYYY-MM-DD (KST)
    quoteId: '',      // 오늘 선정된 다짐 ID
    confirmed: false, // 오늘 확인 완료 여부
    streak: 0,
    lastConfirmedDate: ''
  }
};

let state = loadLocalState();
let currentWindow = null;
let capturedImageEl = null;
let ocrParagraphs = [];
let selectedIndices = []; // 복수 선택된 문단 인덱스 목록

const $ = sel => document.querySelector(sel);
const $$ = sel => document.querySelectorAll(sel);

function getKstDateStr(date = new Date()) {
  const kst = new Date(date.getTime() + KST_OFFSET);
  return kst.toISOString().slice(0, 10);
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      config: { ...DEFAULT_STATE.config, ...(parsed.config || {}) },
      dailyState: { ...DEFAULT_STATE.dailyState, ...(parsed.dailyState || {}) }
    };
  } catch (_) {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveLocalState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    // iOS Safari localStorage 용량(약 2.5~5MB) 초과 시 사진(imageDataUrl)을 제외하고 경량 저장
    try {
      const slimState = {
        ...state,
        quotes: state.quotes.map(q => ({ ...q, imageDataUrl: '' }))
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slimState));
    } catch (_) {}
  }
}

/* ---------- Firebase Realtime DB 동기화 ---------- */
function fbEndpoint(path = '') {
  const base = (state.config.fbUrl || '').replace(/\/+$/, '');
  const code = encodeURIComponent((state.config.roomCode || '').trim());
  if (!base || !code) return null;
  return `${base}/rooms/${code}${path ? '/' + path : ''}.json`;
}

async function syncFromCloud() {
  const url = fbEndpoint();
  if (!url) return false;
  try {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    if (data) {
      const today = getKstDateStr();
      const localConfirmedToday = state.dailyState.date === today && state.dailyState.confirmed === true;

      if (data.quotes) state.quotes = Object.values(data.quotes);
      if (Array.isArray(data.topics)) state.topics = data.topics;
      if (data.dailyState) {
        const serverDaily = data.dailyState;
        state.dailyState = { ...state.dailyState, ...serverDaily };
        // 같은 날 로컬에서 이미 확인 완료했으면 서버가 아직 false여도 로컬 완료 상태 유지 및 서버 보정
        if (localConfirmedToday && state.dailyState.date === today && !state.dailyState.confirmed) {
          state.dailyState.confirmed = true;
          syncToCloud('dailyState', state.dailyState);
        }
      }
      if (data.exposeMode) state.config.exposeMode = data.exposeMode;
      if (data.focusTopic !== undefined) state.config.focusTopic = data.focusTopic;
      saveLocalState();
      return true;
    }
  } catch (err) {
    console.warn('Cloud sync load failed:', err);
  }
  return false;
}

async function syncToCloud(subPath = '', payload = null) {
  const url = fbEndpoint(subPath);
  if (!url) return false;
  try {
    const isRoot = !subPath && payload === null;
    const body = payload !== null ? payload : {
      topics: state.topics,
      dailyState: state.dailyState,
      exposeMode: state.config.exposeMode,
      focusTopic: state.config.focusTopic,
      quotes: Object.fromEntries(state.quotes.map(q => [q.id, q]))
    };
    const res = await fetch(url, {
      method: isRoot ? 'PATCH' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      alert(`Firebase 저장 실패 (${res.status})\n규칙(Rules) 또는 주소를 확인해 주세요.`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Cloud sync save failed:', err);
    return false;
  }
}

/* ---------- 창 관리 (레트로 윈도우) ---------- */
const WIN_TITLES = {
  today: '📄 다짐한줄.txt',
  capture: '📷 새_문장_찍기.exe',
  library: '📁 보관함',
  settings: '⚙️ 설정.ini'
};

function openWindow(name) {
  $$('.win-window').forEach(w => {
    if (!w.classList.contains('modal-win')) w.classList.add('hidden');
  });
  $('#start-menu').classList.add('hidden');

  const target = $(`#win-${name}`);
  if (!target) return;
  target.classList.remove('hidden');
  currentWindow = name;

  renderTaskbarTab(name);

  if (name === 'today') renderTodayWindow();
  if (name === 'capture') renderCaptureTopics();
  if (name === 'library') renderLibrary();
  if (name === 'settings') renderSettings();
}

function closeWindow(name) {
  const target = $(`#win-${name}`);
  if (target) target.classList.add('hidden');
  if (currentWindow === name) currentWindow = null;
  renderTaskbarTab(null);
}

function renderTaskbarTab(name) {
  const tabs = $('#taskbar-tabs');
  if (!name) {
    tabs.innerHTML = '';
    return;
  }
  tabs.innerHTML = `<div class="taskbar-tab">${WIN_TITLES[name] || name}</div>`;
}

/* ---------- 조회수 최소 그룹 랜덤 선별 ---------- */
function pickLeastViewedQuote(excludeId = '') {
  let pool = state.quotes;
  if (state.config.exposeMode === 'topic' && state.config.focusTopic) {
    const filtered = pool.filter(q => q.topic === state.config.focusTopic);
    if (filtered.length > 0) pool = filtered;
  }
  if (pool.length === 0) return null;

  if (excludeId && pool.length > 1) {
    pool = pool.filter(q => q.id !== excludeId);
  }
  const minViews = Math.min(...pool.map(q => q.views || 0));
  const candidates = pool.filter(q => (q.views || 0) === minViews);
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function ensureTodayQuote() {
  const today = getKstDateStr();
  if (state.dailyState.date !== today) {
    const picked = pickLeastViewedQuote();
    state.dailyState.date = today;
    state.dailyState.quoteId = picked ? picked.id : '';
    state.dailyState.confirmed = false;
    saveLocalState();
    syncToCloud('dailyState', state.dailyState);
  } else if (state.dailyState.quoteId && !state.quotes.find(q => q.id === state.dailyState.quoteId)) {
    const picked = pickLeastViewedQuote();
    state.dailyState.quoteId = picked ? picked.id : '';
    saveLocalState();
  }
}

/* ---------- 창 1: 오늘의 다짐 렌더링 ---------- */
function renderTodayWindow() {
  ensureTodayQuote();
  const quote = state.quotes.find(q => q.id === state.dailyState.quoteId);
  const msgEl = $('#today-confirm-msg');
  const btnConfirm = $('#btn-confirm-today');
  const sourceWrap = $('#today-source-wrap');
  const sourceImg = $('#today-source-img');

  if (!quote) {
    $('#today-topic-badge').textContent = '알림';
    $('#today-quote-text').textContent = '아직 저장된 문장이 없습니다.\n[새_문장_찍기.exe]를 눌러 첫 문장을 등록해 보세요!';
    btnConfirm.disabled = true;
    sourceWrap.classList.add('hidden');
    msgEl.classList.add('invisible');
    return;
  }

  $('#today-topic-badge').textContent = quote.topic || '미분류';
  $('#today-quote-text').textContent = quote.text;
  btnConfirm.disabled = false;

  if (quote.imageDataUrl) {
    sourceWrap.classList.remove('hidden');
    sourceImg.src = quote.imageDataUrl;
    sourceImg.classList.add('hidden');
  } else {
    sourceWrap.classList.add('hidden');
  }

  const titleEl = $('#win-today .win-title');
  if (state.dailyState.confirmed) {
    titleEl.textContent = '📄 다짐한줄.txt - [확인 완료 ✔]';
    btnConfirm.textContent = '✔ 완료됨';
    btnConfirm.classList.add('confirmed-done');
    msgEl.textContent = `[SYSTEM] C:\\다짐한줄\\오늘.txt — 확인 처리 완료 (연속 ${state.dailyState.streak}일째 가동 중)`;
    msgEl.classList.remove('invisible');
  } else {
    titleEl.textContent = '📄 다짐한줄.txt - 메모장';
    btnConfirm.textContent = '✔ 확인';
    btnConfirm.classList.remove('confirmed-done');
    msgEl.textContent = '';
    msgEl.classList.add('invisible');
  }
}

async function confirmTodayQuote() {
  const quote = state.quotes.find(q => q.id === state.dailyState.quoteId);
  if (!quote) return;

  const today = getKstDateStr();
  if (!state.dailyState.confirmed) {
    quote.views = (quote.views || 0) + 1;
    quote.lastViewedAt = new Date().toISOString();

    const yesterday = getKstDateStr(new Date(Date.now() - 86400000));
    if (state.dailyState.lastConfirmedDate === yesterday) {
      state.dailyState.streak = (state.dailyState.streak || 0) + 1;
    } else if (state.dailyState.lastConfirmedDate !== today) {
      state.dailyState.streak = 1;
    }
    state.dailyState.confirmed = true;
    state.dailyState.lastConfirmedDate = today;

    // 앱 아이콘 배지 제거
    if (navigator.clearAppBadge) {
      try { navigator.clearAppBadge(); } catch (_) {}
    }

    renderTodayWindow();
    updateTray();
    saveLocalState();

    // 변경된 dailyState와 해당 quote의 views만 가볍게 동기화 (전체 이미지 재전송 방지)
    await Promise.all([
      syncToCloud('dailyState', state.dailyState),
      syncToCloud(`quotes/${quote.id}/views`, quote.views),
      syncToCloud(`quotes/${quote.id}/lastViewedAt`, quote.lastViewedAt)
    ]);
    return;
  }
  renderTodayWindow();
}

function showAnotherRandom() {
  const picked = pickLeastViewedQuote(state.dailyState.quoteId);
  if (!picked) return;
  state.dailyState.quoteId = picked.id;
  state.dailyState.confirmed = false;
  renderTodayWindow();
  saveLocalState();
  syncToCloud('dailyState', state.dailyState);
}

/* ---------- 창 2: 새 문장 찍기 & 문단 터치 선택 ---------- */
function renderCaptureTopics() {
  const sel = $('#topic-select');
  sel.innerHTML = state.topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
}

function handlePhotoSelect(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      // 최대 폭 1200px로 리사이징
      const maxW = 1200;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const resizedUrl = canvas.toDataURL('image/jpeg', 0.85);
      capturedImageEl = new Image();
      capturedImageEl.onload = () => {
        $('#ocr-preview-img').src = resizedUrl;
        $('#ocr-canvas-wrap').classList.remove('hidden');
        $('#ocr-overlay').innerHTML = '';
        $('#btn-run-ocr').disabled = false;
        $('#capture-form').classList.remove('hidden');
        $('#quote-editor').value = '';
        $('#quote-editor').classList.remove('hidden');
        $('#selected-quotes-list').innerHTML = '';
        $('#selected-quotes-list').classList.add('hidden');
        selectedIndices = [];
        ocrParagraphs = [];
        updateSaveButtonLabel();
      };
      capturedImageEl.src = resizedUrl;
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function runOCR() {
  if (!capturedImageEl) return;
  const btn = $('#btn-run-ocr');
  btn.disabled = true;
  btn.textContent = '⏳ 분석 중...';

  try {
    const workerUrl = (state.config.workerUrl || '').replace(/\/+$/, '');
    if (workerUrl) {
      const res = await fetch(`${workerUrl}/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: capturedImageEl.src })
      });
      if (!res.ok) {
        let errDetail = `OCR 서버 오류 (${res.status})`;
        try {
          const errJson = await res.json();
          if (errJson.error) errDetail += `\n${errJson.error}`;
          if (errJson.detail) errDetail += `\n${errJson.detail}`;
        } catch (_) {}
        throw new Error(errDetail);
      }
      const data = await res.json();
      ocrParagraphs = Array.isArray(data.paragraphs) ? data.paragraphs : [];
    } else {
      alert('Worker 주소가 설정되어 있지 않습니다.\n[설정.ini]에서 Worker 주소를 입력하고 [💾 설정 저장]을 눌러주세요.');
      return;
    }
    renderOcrBoxes();
  } catch (err) {
    alert(`문단 분석에 실패했습니다: ${err.message}\n직접 문장을 입력해 저장할 수 있습니다.`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 분석';
  }
}

function renderOcrBoxes() {
  const overlay = $('#ocr-overlay');
  overlay.innerHTML = '';
  if (ocrParagraphs.length === 0) {
    $('#capture-guide').textContent = '인식된 문단이 없습니다. 아래 입력창에 직접 입력해 주세요.';
    return;
  }
  $('#capture-guide').textContent = `총 ${ocrParagraphs.length}개 문단을 찾았습니다. 저장할 문단을 여러 개 터치해 선택하세요!`;

  ocrParagraphs.forEach((p, idx) => {
    const [ymin, xmin, ymax, xmax] = p.box || [100, 100, 300, 900];
    const selOrder = selectedIndices.indexOf(idx);
    const isSelected = selOrder !== -1;

    const boxEl = document.createElement('div');
    boxEl.className = 'ocr-box' + (isSelected ? ' selected' : '');
    boxEl.style.top = `${ymin / 10}%`;
    boxEl.style.left = `${xmin / 10}%`;
    boxEl.style.height = `${Math.max(4, (ymax - ymin) / 10)}%`;
    boxEl.style.width = `${Math.max(8, (xmax - xmin) / 10)}%`;
    boxEl.title = p.text;

    if (isSelected) {
      const badge = document.createElement('span');
      badge.className = 'ocr-badge';
      badge.textContent = `✔ ${selOrder + 1}`;
      boxEl.appendChild(badge);
    }

    boxEl.addEventListener('click', () => toggleParagraph(idx));
    overlay.appendChild(boxEl);
  });
}

function toggleParagraph(idx) {
  const pos = selectedIndices.indexOf(idx);
  if (pos !== -1) {
    selectedIndices.splice(pos, 1);
  } else {
    selectedIndices.push(idx);
  }
  renderOcrBoxes();
  renderSelectedEditors();
  updateSaveButtonLabel();
}

function renderSelectedEditors() {
  const listEl = $('#selected-quotes-list');
  const singleEditor = $('#quote-editor');
  const labelEl = $('#selected-count-label');

  if (selectedIndices.length === 0) {
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    singleEditor.classList.remove('hidden');
    labelEl.textContent = '문단 입력';
    return;
  }

  labelEl.textContent = `선택됨 (${selectedIndices.length}개)`;
  singleEditor.classList.add('hidden');
  listEl.classList.remove('hidden');

  listEl.innerHTML = selectedIndices.map((pIdx, order) => {
    const text = (ocrParagraphs[pIdx] && ocrParagraphs[pIdx].text) || '';
    return `
      <div class="selected-quote-item">
        <div class="selected-quote-head">
          <span>#${order + 1} 다짐</span>
          <button type="button" class="win-btn small" data-unselect="${pIdx}">해제</button>
        </div>
        <textarea class="win-textarea" rows="3" data-edit-idx="${pIdx}">${escapeHtml(text)}</textarea>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-edit-idx]').forEach(ta => {
    ta.addEventListener('input', () => {
      const pIdx = Number(ta.dataset.editIdx);
      if (ocrParagraphs[pIdx]) ocrParagraphs[pIdx].text = ta.value;
    });
  });

  listEl.querySelectorAll('[data-unselect]').forEach(btn => {
    btn.addEventListener('click', () => toggleParagraph(Number(btn.dataset.unselect)));
  });
}

function updateSaveButtonLabel() {
  const btn = $('#btn-save-quote');
  const mergeBtn = $('#btn-merge-quotes');
  if (mergeBtn) {
    if (selectedIndices.length >= 2) mergeBtn.classList.remove('hidden');
    else mergeBtn.classList.add('hidden');
  }
  if (!btn) return;
  btn.textContent = selectedIndices.length > 1
    ? `💾 ${selectedIndices.length}개 저장`
    : '💾 저장';
}

function mergeSelectedParagraphs() {
  if (selectedIndices.length < 2) return;
  const picked = selectedIndices.map(i => ocrParagraphs[i]).filter(Boolean);
  if (picked.length < 2) return;

  const mergedText = picked.map(p => (p.text || '').trim()).filter(Boolean).join('\n');
  const boxes = picked.map(p => p.box).filter(Boolean);
  const mergedBox = boxes.length > 0 ? [
    Math.min(...boxes.map(b => b[0])),
    Math.min(...boxes.map(b => b[1])),
    Math.max(...boxes.map(b => b[2])),
    Math.max(...boxes.map(b => b[3]))
  ] : [100, 100, 500, 900];

  // 기존 선택된 것들을 제거하고 합쳐진 1개 문단으로 교체
  const removeSet = new Set(selectedIndices);
  ocrParagraphs = ocrParagraphs.filter((_, idx) => !removeSet.has(idx));
  ocrParagraphs.push({ text: mergedText, box: mergedBox });
  selectedIndices = [ocrParagraphs.length - 1];

  renderOcrBoxes();
  renderSelectedEditors();
  updateSaveButtonLabel();
}

function cropSelectedRegion(box) {
  if (!capturedImageEl || !box) return '';
  const [ymin, xmin, ymax, xmax] = box;
  const w = capturedImageEl.naturalWidth;
  const h = capturedImageEl.naturalHeight;

  const sx = Math.max(0, Math.floor((xmin / 1000) * w) - 10);
  const sy = Math.max(0, Math.floor((ymin / 1000) * h) - 10);
  const sw = Math.min(w - sx, Math.ceil(((xmax - xmin) / 1000) * w) + 20);
  const sh = Math.min(h - sy, Math.ceil(((ymax - ymin) / 1000) * h) + 20);

  if (sw <= 0 || sh <= 0) return '';
  const canvas = document.createElement('canvas');
  const maxCropW = 800;
  const scale = sw > maxCropW ? maxCropW / sw : 1;
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(capturedImageEl, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.72);
}

async function saveNewQuote() {
  const newTopic = $('#topic-new-input').value.trim();
  const topic = newTopic || $('#topic-select').value || '미분류';

  const itemsToSave = [];
  if (selectedIndices.length > 0) {
    selectedIndices.forEach((pIdx, order) => {
      const p = ocrParagraphs[pIdx];
      const text = (p && p.text ? p.text : '').trim();
      if (!text) return;
      itemsToSave.push({
        id: 'q_' + (Date.now() + order).toString(36),
        text,
        topic,
        views: 0,
        createdAt: new Date().toISOString(),
        lastViewedAt: null,
        imageDataUrl: cropSelectedRegion(p.box) || (capturedImageEl ? capturedImageEl.src : '')
      });
    });
  } else {
    const text = $('#quote-editor').value.trim();
    if (text) {
      itemsToSave.push({
        id: 'q_' + Date.now().toString(36),
        text,
        topic,
        views: 0,
        createdAt: new Date().toISOString(),
        lastViewedAt: null,
        imageDataUrl: capturedImageEl ? capturedImageEl.src : ''
      });
    }
  }

  if (itemsToSave.length === 0) {
    alert('저장할 문장을 선택하거나 입력해 주세요.');
    return;
  }

  if (newTopic && !state.topics.includes(newTopic)) {
    state.topics.push(newTopic);
  }

  // 최신 항목이 위로 오도록 역순 unshift
  for (let i = itemsToSave.length - 1; i >= 0; i--) {
    state.quotes.unshift(itemsToSave[i]);
  }
  saveLocalState();
  await syncToCloud();

  $('#topic-new-input').value = '';
  $('#quote-editor').value = '';
  selectedIndices = [];
  $('#selected-quotes-list').innerHTML = '';
  $('#selected-quotes-list').classList.add('hidden');
  $('#quote-editor').classList.remove('hidden');
  updateSaveButtonLabel();

  alert(`'${topic}' 주제로 ${itemsToSave.length}개의 다짐이 저장되었습니다!`);
  openWindow('library');
}

/* ---------- 창 3: 보관함 ---------- */
function renderLibrary() {
  const filterSel = $('#lib-topic-filter');
  const prevVal = filterSel.value || 'ALL';
  filterSel.innerHTML = `<option value="ALL">전체 주제</option>` +
    state.topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  filterSel.value = [...filterSel.options].some(o => o.value === prevVal) ? prevVal : 'ALL';

  const topicFilter = filterSel.value;
  const keyword = ($('#lib-search').value || '').trim().toLowerCase();

  const filtered = state.quotes.filter(q => {
    if (topicFilter !== 'ALL' && q.topic !== topicFilter) return false;
    if (keyword && !q.text.toLowerCase().includes(keyword) && !(q.topic || '').toLowerCase().includes(keyword)) return false;
    return true;
  });

  $('#lib-stats').textContent = `표시 중: ${filtered.length}개 / 전체 ${state.quotes.length}개`;
  const listEl = $('#lib-list');
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="lib-card">조건에 맞는 문장이 없습니다.</div>';
    return;
  }

  listEl.innerHTML = filtered.map(q => `
    <div class="lib-card">
      <div class="lib-card-head">
        <span class="topic-tag">${escapeHtml(q.topic || '미분류')}</span>
      </div>
      <p class="lib-card-text">${escapeHtml(q.text)}</p>
      <div class="lib-card-actions">
        ${q.imageDataUrl ? `<button class="win-btn small" data-view-img="${q.id}">🖼 원본</button>` : ''}
        <button class="win-btn small" data-del-quote="${q.id}">🗑 삭제</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-view-img]').forEach(btn => {
    btn.addEventListener('click', () => {
      const q = state.quotes.find(x => x.id === btn.dataset.viewImg);
      if (q && q.imageDataUrl) {
        $('#modal-img').src = q.imageDataUrl;
        $('#img-modal').classList.remove('hidden');
      }
    });
  });

  listEl.querySelectorAll('[data-del-quote]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('이 다짐 문장을 삭제할까요?')) return;
      state.quotes = state.quotes.filter(x => x.id !== btn.dataset.delQuote);
      saveLocalState();
      await syncToCloud();
      renderLibrary();
    });
  });
}

/* ---------- 창 4: 설정 & 웹 푸시 구독 ---------- */
function renderSettings() {
  renderSettingsTopics();

  const mode = state.config.exposeMode || 'all';
  $$('input[name="exposeMode"]').forEach(r => { r.checked = (r.value === mode); });

  const focusSel = $('#settings-focus-topic');
  focusSel.innerHTML = state.topics.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  if (state.config.focusTopic) focusSel.value = state.config.focusTopic;

  $('#cfg-worker-url').value = state.config.workerUrl || '';
  $('#cfg-fb-url').value = state.config.fbUrl || '';
  $('#cfg-room-code').value = state.config.roomCode || '';

  updatePushStatusText();
}

function renderSettingsTopics() {
  const listEl = $('#settings-topic-list');
  if (!listEl) return;
  if (state.topics.length === 0) {
    listEl.innerHTML = '<span class="small-note">등록된 주제가 없습니다.</span>';
    return;
  }
  listEl.innerHTML = state.topics.map(t => `
    <span class="topic-chip">
      <span>${escapeHtml(t)}</span>
      <button type="button" class="topic-chip-del" data-del-topic="${escapeHtml(t)}" aria-label="주제 삭제">✕</button>
    </span>
  `).join('');

  listEl.querySelectorAll('[data-del-topic]').forEach(btn => {
    btn.addEventListener('click', () => deleteTopic(btn.dataset.delTopic));
  });
}

async function addTopicFromSettings() {
  const input = $('#settings-new-topic');
  const name = (input.value || '').trim();
  if (!name) return;
  if (state.topics.includes(name)) {
    alert('이미 있는 주제입니다.');
    return;
  }
  state.topics.push(name);
  input.value = '';
  saveLocalState();
  await syncToCloud();
  renderSettings();
}

async function deleteTopic(topicName) {
  const usedCount = state.quotes.filter(q => q.topic === topicName).length;
  const msg = usedCount > 0
    ? `'${topicName}' 주제를 삭제할까요?\n(이 주제에 들어있는 ${usedCount}개 문장은 삭제되지 않고 '미분류'로 이동합니다.)`
    : `'${topicName}' 주제를 삭제할까요?`;
  if (!confirm(msg)) return;

  state.topics = state.topics.filter(t => t !== topicName);
  if (usedCount > 0) {
    state.quotes.forEach(q => {
      if (q.topic === topicName) q.topic = '미분류';
    });
  }
  if (state.config.focusTopic === topicName) {
    state.config.focusTopic = '';
    state.config.exposeMode = 'all';
  }
  saveLocalState();
  await syncToCloud();
  renderSettings();
}

async function updatePushStatusText() {
  const el = $('#push-status');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    el.textContent = '상태: 이 브라우저는 웹 푸시를 지원하지 않습니다. (iOS는 사파리 홈 화면 추가 필요)';
    return;
  }
  const perm = Notification.permission;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  el.textContent = `권한: ${perm} / 구독: ${sub ? '연결됨 ✔' : '미연결'}`;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map(char => char.charCodeAt(0)));
}

async function subscribePush() {
  const workerUrl = (state.config.workerUrl || '').replace(/\/+$/, '');
  if (!workerUrl || !fbEndpoint()) {
    alert('먼저 아래 [서버 연동]에 Worker 주소, Firebase 주소, 개인 코드를 입력하고 저장해 주세요.');
    return;
  }

  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      alert('알림 권한이 허용되지 않았습니다.');
      return;
    }

    const res = await fetch(`${workerUrl}/vapid-public`);
    if (!res.ok) throw new Error('VAPID 공개키를 가져오지 못했습니다.');
    const { publicKey } = await res.json();
    const cleanKey = (publicKey || '').trim();
    if (!cleanKey) throw new Error('Worker에 VAPID_PUBLIC 키가 설정되지 않았습니다.');

    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cleanKey)
    });

    const subId = 'sub_' + Math.abs(hashCode(sub.endpoint));
    await syncToCloud(`pushSubs/${subId}`, {
      sub: sub.toJSON(),
      updatedAt: new Date().toISOString()
    });
    updatePushStatusText();
    alert('오전 9시 배지/알림 구독이 완료되었습니다!');
  } catch (err) {
    alert(`구독 실패: ${err.message}`);
  }
}

async function testBadgeLocal() {
  if (navigator.setAppBadge) {
    try {
      await navigator.setAppBadge(1);
      alert('앱 아이콘에 배지(1) 설정을 요청했습니다! (홈 화면 추가된 PWA에서 확인 가능)');
    } catch (err) {
      alert('배지 설정 오류: ' + err.message);
    }
  } else {
    alert('현재 브라우저 환경에서는 App Badging API를 지원하지 않습니다.');
  }
}

async function saveConfig() {
  const checkedMode = document.querySelector('input[name="exposeMode"]:checked');
  state.config.exposeMode = checkedMode ? checkedMode.value : 'all';
  state.config.focusTopic = $('#settings-focus-topic').value || '';
  state.config.workerUrl = $('#cfg-worker-url').value.trim();
  state.config.fbUrl = $('#cfg-fb-url').value.trim();
  state.config.roomCode = $('#cfg-room-code').value.trim();

  saveLocalState();
  const loaded = await syncFromCloud();
  if (!loaded) await syncToCloud();
  alert('설정이 저장되었습니다!');
  renderSettings();
}

/* ---------- 유틸 & 초기화 ---------- */
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, s => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[s]));
}

function hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h) + str.charCodeAt(i);
    h |= 0;
  }
  return h;
}

function updateTray() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  $('#tray-clock').textContent = `${hh}:${mm}`;
  $('#streak-badge').textContent = `🔥 ${state.dailyState.streak || 0}일`;
}

function addFastTap(el, handler) {
  if (!el) return;
  let lastTap = 0;
  el.addEventListener('touchend', e => {
    e.preventDefault();
    lastTap = Date.now();
    handler(e);
  }, { passive: false });
  el.addEventListener('click', e => {
    if (Date.now() - lastTap < 500) return;
    handler(e);
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // 위젯 등에서 URL 파라미터(?fb=...&code=...&worker=...)로 열린 경우 자동 연동
  const params = new URLSearchParams(location.search);
  let cfgChanged = false;
  if (params.get('fb')) { state.config.fbUrl = params.get('fb'); cfgChanged = true; }
  if (params.get('code')) { state.config.roomCode = params.get('code'); cfgChanged = true; }
  if (params.get('worker')) { state.config.workerUrl = params.get('worker'); cfgChanged = true; }
  if (cfgChanged) saveLocalState();

  // 이벤트 바인딩
  $$('[data-open]').forEach(el => el.addEventListener('click', () => openWindow(el.dataset.open)));
  $$('[data-close]').forEach(el => el.addEventListener('click', () => closeWindow(el.dataset.close)));

  $('#btn-start').addEventListener('click', () => $('#start-menu').classList.toggle('hidden'));
  addFastTap($('#btn-confirm-today'), confirmTodayQuote);
  addFastTap($('#btn-next-random'), showAnotherRandom);
  $('#btn-toggle-today-img').addEventListener('click', () => $('#today-source-img').classList.toggle('hidden'));

  $('#photo-input').addEventListener('change', e => handlePhotoSelect(e.target.files[0]));
  $('#btn-run-ocr').addEventListener('click', runOCR);
  $('#btn-merge-quotes').addEventListener('click', mergeSelectedParagraphs);
  $('#btn-save-quote').addEventListener('click', saveNewQuote);

  $('#lib-topic-filter').addEventListener('change', renderLibrary);
  $('#lib-search').addEventListener('input', renderLibrary);
  $('#btn-close-modal').addEventListener('click', () => $('#img-modal').classList.add('hidden'));

  $('#btn-add-topic').addEventListener('click', addTopicFromSettings);
  $('#btn-push-sub').addEventListener('click', subscribePush);
  $('#btn-push-test').addEventListener('click', testBadgeLocal);
  $('#btn-reset-today').addEventListener('click', async () => {
    state.dailyState.confirmed = false;
    saveLocalState();
    await syncToCloud('dailyState', state.dailyState);
    alert('오늘 확인 상태를 초기화했습니다. 다짐한줄 창에서 다시 확인해 보세요!');
    openWindow('today');
  });
  $('#btn-save-cfg').addEventListener('click', saveConfig);

  updateTray();
  setInterval(updateTray, 30000);

  await syncFromCloud();
  ensureTodayQuote();
  updateTray();

  // 오늘 아직 미확인 상태면 자동으로 '오늘의_다짐.txt' 팝업 열기
  if (!state.dailyState.confirmed) {
    openWindow('today');
  }
}

window.addEventListener('DOMContentLoaded', init);
