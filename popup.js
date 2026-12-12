function setStatus(text) {
  const el = document.getElementById('statusText');
  el.textContent = `状态：${text}`;
}

const SORT_KEY = 'douyinPublish_sortKey';
const downloadStates = new Map();
const studioStates = new Map();
let matches = [];

function getResultLink(item) {
  if (/^https:\/\/www\.douyin\.com\/user\/[\w-]+\/?(?:[?#].*)?$/.test(item.authorUrl || '')) {
    return { url: item.authorUrl, label: '主页', isProfile: true };
  }
  const vid = getMatchVideoId(item);
  return vid ? { url: getVideoUrl(vid), label: '原视频' } : null;
}

function renderList(items) {
  const list = document.getElementById('resultList');
  list.innerHTML = '';
  if (!items || items.length === 0) return;
  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'item';
    const elapsed = computeElapsedSinceMatch(it);
    const popularity = computePopularity(it);
    const resultLink = getResultLink(it);
    li.innerHTML = `
      <div class="item-header">
        <div class="line author-line">
          <span class="label">作者：</span>${escapeHtml(it.authorName || '')}
        </div>
        ${resultLink ? `
          <a class="author-link" target="_blank" rel="noopener" href="${escapeHtml(resultLink.url)}" title="${resultLink.label}" aria-label="${resultLink.label}">
            ${resultLink.isProfile ? `
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"></path>
              </svg>` : resultLink.label}
          </a>` : ''}
        <div class="item-buttons">
          <button class="action-btn download" type="button" title="下载" aria-label="下载视频">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
          </button>
          <button class="action-btn copy" type="button" title="复制" aria-label="复制作者昵称">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
          </button>
          <button class="action-btn remove" type="button" title="移除" aria-label="移除记录">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
              <line x1="10" y1="11" x2="10" y2="17"></line>
              <line x1="14" y1="11" x2="14" y2="17"></line>
            </svg>
          </button>
        </div>
      </div>
      <div class="line"><span class="label">发布时间：</span><span class="content">${escapeHtml(it.publishTime || '')}</span></div>
      <div class="line"><span class="label">匹配已过：</span><span class="content">${elapsed}</span></div>
      <div class="line"><span class="label">受欢迎指数：</span><span class="content popularity">${Number.isFinite(popularity) ? popularity.toFixed(2) : '—'}</span><span class="stars">${generateStars(popularity)}</span></div>
      <div class="download-feedback" role="status"></div>
      <div class="studio-row"><button type="button" class="studio-send">传到 TikTok</button><span role="status"></span></div>
    `;
    list.appendChild(li);

    const download = li.querySelector('.download');
    const vid = getMatchVideoId(it);
    const key = vid || it.id || `${it.url}:${it.timestamp}`;
    const studioButton = li.querySelector('.studio-send');
    const studioFeedback = li.querySelector('.studio-row span');
    studioButton.disabled = !vid;
    studioFeedback.textContent = studioStates.get('studio-' + vid) || '';
    studioButton.addEventListener('click', async () => {
      studioButton.disabled = true;
      studioFeedback.textContent = '正在连接…';
      try { await backgroundRequest('SEND_TO_TIKTOK', it); }
      catch (error) { studioFeedback.textContent = error.message; }
      finally { studioButton.disabled = false; }
    });
    const task = downloadStates.get(key);
    if (task) {
      download.disabled = task.state === 'pending';
      download.textContent = { pending: '…', complete: '✓', failed: '✗' }[task.state];
      download.title = task.message;
      if (task.state === 'failed') {
        const feedback = li.querySelector('.download-feedback');
        feedback.textContent = task.message;
        if (vid) {
          const openVideo = document.createElement('a');
          openVideo.href = getVideoUrl(vid);
          openVideo.target = '_blank';
          openVideo.rel = 'noopener';
          openVideo.textContent = '打开原视频';
          feedback.append(' ', openVideo);
        }
      }
    }
    download.addEventListener('click', () => downloadMatch(it, key));
    li.querySelector('.copy').addEventListener('click', (event) => copyAuthor(it.authorName, event.currentTarget));
    li.querySelector('.remove').addEventListener('click', () => editMatches('REMOVE_MATCH', it));
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function parseCount(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (s.endsWith('万')) {
    const num = parseFloat(s.replace('万', ''));
    return isNaN(num) ? null : Math.round(num * 10000);
  }
  const n = parseFloat(s.replace(/,/g, ''));
  return isNaN(n) ? null : n;
}

function computeElapsedSinceMatch(item) {
  const matchedAt = item?.matchedAt || item?.timestamp;
  if (!matchedAt) return '—';
  const diffMs = Date.now() - matchedAt;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天`;
}

function computePopularity(item) {
  const matchedAt = item.matchedAt || item.timestamp;
  const publishedAt = getMatchPublishedAt(item);
  const minutesSincePublish = publishedAt === null ? item.minutesAgo : (matchedAt - publishedAt) / MINUTE_MS;
  if (!Number.isFinite(minutesSincePublish) || minutesSincePublish < 0) return NaN;
  const minutes = Math.max(1, minutesSincePublish);

  // 获取各项指标数据
  const snap = item?.metricsSnapshot || {};
  const like = parseCount(snap.like) || 0;
  const fav = parseCount(snap.favorite) || 0;
  const share = parseCount(snap.share) || 0;
  const comment = parseCount(snap.comment) || 0;

  // 计算每分钟的指标值
  const likePerMin = like / minutes;
  const favPerMin = fav / minutes;
  const commentPerMin = comment / minutes;
  const sharePerMin = share / minutes;

  // 标准化到0-10分制：
  // 基准：10分钟100个赞 = 每分钟10个赞 = 满分10分
  // 1. 点赞（主要指标，占80%）：每分钟10个赞 = 8分
  // 2. 收藏（其次考量，占10%）：每分钟10个收藏 = 1分
  // 3. 评论（最后考量，占5%）：每分钟10个评论 = 0.5分
  // 4. 转发（最后考量，占5%）：每分钟10个转发 = 0.5分
  
  const likeScore = Math.min(likePerMin / 10 * 8, 8);        // 点赞最高8分
  const favScore = Math.min(favPerMin / 10 * 1, 1);            // 收藏最高1分
  const commentScore = Math.min(commentPerMin / 10 * 0.5, 0.5); // 评论最高0.5分
  const shareScore = Math.min(sharePerMin / 10 * 0.5, 0.5);   // 转发最高0.5分

  const popularity = likeScore + favScore + commentScore + shareScore;
  
  // 确保结果在0-10分之间
  return Math.min(Math.max(popularity, 0), 10);
}

// 根据受欢迎指数生成星星评分HTML，包含颜色渐变效果
function generateStars(popularity) {
  if (!Number.isFinite(popularity)) return '';
  // 将10分制转换为5星制（每2分对应1颗星）
  const stars = Math.round(popularity / 2);
  
  // 实现从蓝色(#60a5fa)到紫色(#a78bfa)的渐变
  // popularity值范围是0-10，0对应蓝色，10对应紫色
  const normalized = popularity / 10;
  
  // 蓝色RGB: 96, 165, 250
  // 紫色RGB: 167, 139, 250
  const r = Math.round(96 + normalized * (167 - 96));
  const g = Math.round(165 + normalized * (139 - 165));
  const b = 250; // 蓝色和紫色的蓝色分量相同
  const color = `rgb(${r}, ${g}, ${b})`;
  
  let html = `<span class="stars" style="color: ${color};">`;
  for (let i = 1; i <= 5; i++) {
    if (i <= stars) {
      // 实心星星
      html += `<svg class="star filled" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
      </svg>`;
    } else {
      // 空心星星
      html += `<svg class="star" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
      </svg>`;
    }
  }
  html += '</span>';
  return html;
}

function sortItems(items, sortKey) {
  const arr = [...(items || [])];
  switch (sortKey) {
    case 'time-asc':
      arr.sort((a, b) => {
        const publishedA = getMatchPublishedAt(a) ?? Number.NEGATIVE_INFINITY;
        const publishedB = getMatchPublishedAt(b) ?? Number.NEGATIVE_INFINITY;
        if (publishedA !== publishedB) return publishedB - publishedA;
        return (a.timestamp || 0) - (b.timestamp || 0);
      });
      break;
    case 'popularity-desc':
      arr.sort((a, b) => (computePopularity(b) || 0) - (computePopularity(a) || 0));
      break;
    case 'like-desc':
      arr.sort((a, b) => (parseCount(b.likeCount) || 0) - (parseCount(a.likeCount) || 0));
      break;
    case 'comment-desc':
      arr.sort((a, b) => (parseCount(b.commentCount) || 0) - (parseCount(a.commentCount) || 0));
      break;
    case 'favorite-desc':
      arr.sort((a, b) => (parseCount(b.favoriteCount) || 0) - (parseCount(a.favoriteCount) || 0));
      break;
    case 'share-desc':
      arr.sort((a, b) => (parseCount(b.shareCount) || 0) - (parseCount(a.shareCount) || 0));
      break;
    case 'added-asc':
      arr.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      break;
    case 'added-desc':
      arr.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      break;
    default:
      break;
  }
  return arr;
}

function renderMatches() {
  const unique = [];
  const indices = new Map();
  for (const item of matches) {
    const vid = getMatchVideoId(item);
    if (vid && indices.has(vid)) {
      const index = indices.get(vid);
      if (!unique[index].authorUrl && item.authorUrl) {
        unique[index] = { ...unique[index], authorUrl: item.authorUrl };
      }
      continue;
    }
    if (vid) indices.set(vid, unique.length);
    unique.push(item);
  }
  const sortKey = document.getElementById('sortSelect').value;
  renderList(sortItems(unique, sortKey));
}

async function backgroundRequest(type, item) {
  const result = await chrome.runtime.sendMessage({ type, item });
  if (!result?.ok) throw new Error(result?.error || '扩展后台未响应');
  return result;
}

async function editMatches(type, item) {
  try {
    await backgroundRequest(type, item);
  } catch (error) {
    setStatus(`更新列表失败 · ${error.message}`);
  }
}

async function copyAuthor(author, button) {
  if (!author) return;
  const originalIcon = button.innerHTML;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(author);
    } else {
      const input = document.createElement('textarea');
      input.value = author;
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      try {
        if (!document.execCommand('copy')) throw new Error('复制失败');
      } finally {
        input.remove();
      }
    }
    button.textContent = '✓';
  } catch {
    button.textContent = '✗';
  }
  setTimeout(() => { button.innerHTML = originalIcon; }, 1200);
}

async function downloadMatch(item, key) {
  if (downloadStates.get(key)?.state === 'pending') return;
  downloadStates.set(key, { state: 'pending', message: '正在下载' });
  renderMatches();
  try {
    const { downloadId } = await backgroundRequest('DOWNLOAD_MATCH', item);
    await waitForDownload(downloadId);
    downloadStates.set(key, { state: 'complete', message: '下载完成' });
  } catch (error) {
    downloadStates.set(key, { state: 'failed', message: error.message });
  }
  renderMatches();
}

let scanTabId;
let scanCommands = Promise.resolve();

async function sendScanCommand(type, config) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !getDouyinUrl(tab.url)) throw new Error('请在抖音网页版使用');
  scanTabId = tab.id;
  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type, config }, { frameId: 0 });
  } catch {
    throw new Error('未连接到抖音页面，请刷新页面后重试');
  }
  if (!result?.ok) throw new Error(result?.error || '抖音页面未响应');
  setStatus(result.status);
}

let shownFortunes;
let fortuneExpiryTimer;
let sweepingFortunes = false;

function renderFortunes() {
  const list = document.getElementById('fortuneRooms');
  const status = document.getElementById('fortuneStatus');
  const result = shownFortunes;
  clearTimeout(fortuneExpiryTimer);
  const now = Date.now();
  const deadline = (r) => r.endsAt || (r.checkedAt || now) + 5 * MINUTE_MS;
  const rooms = result.rooms.filter((r) => deadline(r) > now);
  const rank = (r) => (r.joined ?? r.manual) === true ? 2 : (r.joined ?? r.manual) === false ? 0 : 1;
  rooms.sort((a, b) => rank(a) - rank(b) || deadline(a) - deadline(b));
  list.replaceChildren();
  for (const room of rooms) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `${DOUYIN_LIVE_ORIGIN}/${room.roomId}`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = `${room.name} · ${room.badge}${room.pending ? '（待复查）' : ''}`;
    const joined = room.joined ?? room.manual;
    const state = joined === true ? '已参与' : joined === false ? '未参与' : '待确认';
    const action = document.createElement(room.joined == null ? 'button' : 'span');
    action.textContent = room.joined == null && room.manual != null ? `${state}（手动）` : state;
    if (room.joined == null) {
      action.title = joined ? '标记为未参与' : '标记为已参与';
      action.onclick = async () => {
        action.disabled = true;
        try {
          const next = joined !== true;
          const response = await chrome.runtime.sendMessage({ type: 'MARK_FORTUNE',
            item: { roomId: room.roomId, round: room.round, joined: next } });
          if (!response?.ok) throw new Error(response?.error || '标记失败');
          const current = shownFortunes.rooms.find((r) => r.roomId === room.roomId && r.round === room.round);
          if (current) current.manual = next;
          renderFortunes();
        } catch (error) { status.textContent = error.message; }
        finally { action.disabled = false; }
      };
    }
    item.append(link, action);
    list.append(item);
  }
  list.hidden = !rooms.length;
  const failures = result.failed ? `，${result.failed} 项查询失败` : '';
  const scope = result.categories.join('、') || '名单复查';
  status.textContent = `${scope} · 已查 ${result.checked} 间，名单中有 ${rooms.length} 间${failures}${result.interrupted ? '，本轮已暂停' : ''}`;
  if (rooms.length) fortuneExpiryTimer = setTimeout(renderFortunes, Math.max(1, Math.min(...rooms.map(deadline)) - now));
}

async function discoverFortuneRooms(reopen = false, sweep = false) {
  const button = document.getElementById('nextFortuneBtn');
  const sweepButton = document.getElementById('sweepFortuneBtn');
  if (button.disabled) return;
  const status = document.getElementById('fortuneStatus');
  button.disabled = true;
  sweepingFortunes = sweep;
  sweepButton.disabled = !sweep;
  sweepButton.textContent = sweep ? '停止继续查找' : '查一轮公开分区';
  status.textContent = '正在公开直播分区查找福袋…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'DISCOVER_LIVE_FORTUNES', reopen, sweep });
    if (!result?.ok || !Array.isArray(result.rooms)) throw new Error(result?.error || '福袋查询失败，请重试');
    shownFortunes = result;
    renderFortunes();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    sweepingFortunes = false;
    sweepButton.disabled = false;
    sweepButton.textContent = '查一轮公开分区';
  }
}

function queueScanCommand(command) {
  scanCommands = scanCommands.then(command).catch((error) => setStatus(error.message));
}

function readScanConfig() {
  const delayUnit = document.getElementById('delayUnitSelect').value;
  return {
    num: document.getElementById('numInput').valueAsNumber,
    unit: document.getElementById('unitSelect').value,
    delaySeconds: document.getElementById('delayInput').valueAsNumber * DELAY_UNIT_SECONDS[delayUnit],
    delayUnit,
  };
}

function applySettings(type) {
  const config = readScanConfig();
  if (!isScanConfig(config)) {
    setStatus('请输入有效的发布时间范围和切换间隔');
    return;
  }
  queueScanCommand(async () => {
    await chrome.storage.local.set({ [CONFIG_KEY]: config });
    await sendScanCommand(type, config);
  });
}

function restoreSettings(saved) {
  const config = isScanConfig(saved) ? saved : DEFAULT_SCAN_CONFIG;
  const delayUnit = Object.hasOwn(DELAY_UNIT_SECONDS, config.delayUnit) ? config.delayUnit : 'second';
  document.getElementById('numInput').value = config.num;
  document.getElementById('unitSelect').value = config.unit;
  document.getElementById('delayInput').value = config.delaySeconds / DELAY_UNIT_SECONDS[delayUnit];
  document.getElementById('delayUnitSelect').value = delayUnit;
}

document.addEventListener('DOMContentLoaded', async () => {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    for (const [key, entry] of Object.entries(changes)) {
      if (key.startsWith('studio-')) studioStates.set(key, entry.newValue);
    }
    if (Object.keys(changes).some(key => key.startsWith('studio-'))) renderMatches();
  });
  for (const [key, value] of Object.entries(await chrome.storage.session.get(null))) {
    if (key.startsWith('studio-')) studioStates.set(key, value);
  }
  const sortSelect = document.getElementById('sortSelect');
  document.getElementById('findFortuneBtn').addEventListener('click', () => {
    document.getElementById('fortuneDialog').showModal();
    discoverFortuneRooms(true);
  });
  document.getElementById('nextFortuneBtn').addEventListener('click', () => discoverFortuneRooms());
  document.getElementById('sweepFortuneBtn').addEventListener('click', async (event) => {
    if (!sweepingFortunes) return discoverFortuneRooms(false, true);
    event.currentTarget.disabled = true;
    await chrome.runtime.sendMessage({ type: 'STOP_FORTUNE_SWEEP' });
  });
  try {
    const saved = await chrome.storage.local.get({
      [MATCHES_KEY]: [], [CONFIG_KEY]: DEFAULT_SCAN_CONFIG, [SORT_KEY]: 'time-asc',
    });
    matches = Array.isArray(saved[MATCHES_KEY]) ? saved[MATCHES_KEY] : [];
    restoreSettings(saved[CONFIG_KEY]);
    sortSelect.value = saved[SORT_KEY];
    renderMatches();
  } catch (error) {
    setStatus(`无法读取本地设置 · ${error.message}`);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[MATCHES_KEY]) return;
    const updated = changes[MATCHES_KEY].newValue;
    matches = Array.isArray(updated) ? updated : [];
    renderMatches();
  });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'FORTUNE_SWEEP_PROGRESS' && !sender.tab && document.getElementById('fortuneDialog').open) {
      sweepingFortunes = true;
      const stop = document.getElementById('sweepFortuneBtn');
      stop.disabled = false;
      stop.textContent = '停止继续查找';
      if (message.result) {
        shownFortunes = message.result;
        renderFortunes();
      }
    }
    if (message?.type === 'SCAN_STATUS_CHANGED' && sender.tab?.id === scanTabId) setStatus(message.status);
  });
  queueScanCommand(() => sendScanCommand('STATUS'));

  let inputTimer;
  const commitSettings = (type) => {
    clearTimeout(inputTimer);
    applySettings(type);
  };
  for (const id of ['numInput', 'delayInput']) {
    document.getElementById(id).addEventListener('input', () => {
      clearTimeout(inputTimer);
      inputTimer = setTimeout(() => applySettings('UPDATE_CONFIG'), 200);
    });
  }
  for (const id of ['numInput', 'delayInput', 'unitSelect', 'delayUnitSelect']) {
    document.getElementById(id).addEventListener('change', () => commitSettings('UPDATE_CONFIG'));
  }
  document.getElementById('startBtn').addEventListener('click', () => commitSettings('START'));
  document.getElementById('stopBtn').addEventListener('click', () => queueScanCommand(() => sendScanCommand('STOP')));
  document.getElementById('clearBtn').addEventListener('click', () => editMatches('CLEAR_MATCHES'));
  sortSelect.addEventListener('change', () => {
    chrome.storage.local.set({ [SORT_KEY]: sortSelect.value }).catch((error) => setStatus(error.message));
    renderMatches();
  });

  setInterval(renderMatches, 30_000);
});
