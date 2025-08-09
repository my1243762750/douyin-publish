function getActiveTab(callback) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    callback(tabs && tabs[0]);
  });
}

function setStatus(text) {
  const el = document.getElementById('statusText');
  el.textContent = `状态：${text}`;
}

function renderList(items) {
  const list = document.getElementById('resultList');
  list.innerHTML = '';
  if (!items || items.length === 0) return;
  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'item';
    const tagsHtml = (it.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('');
    li.innerHTML = `
      <button class="remove" data-id="${it.id || ''}" data-url="${it.url || ''}" data-ts="${it.timestamp || ''}">移除</button>
      <div class="line"><span class="label">作者：</span>${escapeHtml(it.authorName || '')} ${it.authorUrl ? `(<a target=\"_blank\" href=\"${it.authorUrl}\">主页</a>)` : ''}</div>
      <div class="line"><span class="label">发布时间：</span>${escapeHtml(it.publishTime || '')}</div>
      <div class="line"><span class="label">描述：</span>${escapeHtml(it.descriptionText || '')}</div>
      <div class="line"><span class="label">标签：</span><span class="tags">${tagsHtml}</span></div>
      <div class="stat-group">
        <div class="stat"><span class="k">点赞</span>${escapeHtml(it.likeCount ?? '')}</div>
        <div class="stat"><span class="k">评论</span>${escapeHtml(it.commentCount ?? '')}</div>
        <div class="stat"><span class="k">收藏</span>${escapeHtml(it.favoriteCount ?? '')}</div>
        <div class="stat"><span class="k">转发</span>${escapeHtml(it.shareCount ?? '')}</div>
      </div>
      <div class="line"><span class="label">链接：</span><a target="_blank" href="${it.url}">打开视频</a></div>
    `;
    list.appendChild(li);
  }

  // Wire remove buttons
  list.querySelectorAll('button.remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      const url = btn.getAttribute('data-url');
      const tsStr = btn.getAttribute('data-ts');
      const ts = tsStr ? Number(tsStr) : null;
      chrome.storage.local.get({ douyinPublish_matches: [] }, (data) => {
        let filtered = data.douyinPublish_matches || [];
        if (id) {
          filtered = filtered.filter((x) => x.id !== id);
        } else if (url && ts) {
          filtered = filtered.filter((x) => !(x.url === url && x.timestamp === ts));
        }
        chrome.storage.local.set({ douyinPublish_matches: filtered }, () => {
          renderList(filtered);
        });
      });
    });
  });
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

function sortItems(items, sortKey) {
  const arr = [...(items || [])];
  switch (sortKey) {
    case 'time-asc':
      // Prefer minutesAgo (smaller means更近). Fallback to timestamp.
      arr.sort((a, b) => {
        const ma = a.minutesAgo ?? Number.POSITIVE_INFINITY;
        const mb = b.minutesAgo ?? Number.POSITIVE_INFINITY;
        if (ma !== mb) return ma - mb;
        return (a.timestamp || 0) - (b.timestamp || 0);
      });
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

function refreshFromStorage() {
  const sortKey = document.getElementById('sortSelect')?.value || 'time-asc';
  chrome.storage.local.get({ douyinPublish_matches: [] }, (data) => {
    const sorted = sortItems(data.douyinPublish_matches || [], sortKey);
    renderList(sorted);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  // Initialize list
  refreshFromStorage();

  // Listen for live updates
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'MATCH_ADDED') {
      refreshFromStorage();
    }
  });

  // Restore last used config from storage
  chrome.storage.local.get({ douyinPublish_lastConfig: { num: 3, unit: 'hour', delaySeconds: 3 }, douyinPublish_sortKey: 'time-asc' }, (data) => {
    const cfg = data.douyinPublish_lastConfig || {};
    document.getElementById('numInput').value = cfg.num ?? 3;
    document.getElementById('unitSelect').value = cfg.unit || 'hour';
    document.getElementById('delayInput').value = cfg.delaySeconds ?? 3;
    const sortInitial = data.douyinPublish_sortKey || 'time-asc';
    const sortSelect = document.getElementById('sortSelect');
    if (sortSelect) sortSelect.value = sortInitial;
  });

  // Query current status
  getActiveTab((tab) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { type: 'STATUS' }, (res) => {
      if (chrome.runtime.lastError) {
        setStatus('请在抖音页面使用');
        return;
      }
      if (res && res.ok) {
        setStatus(res.isScanning ? '匹配中' : '未开始');
      }
    });
  });

  document.getElementById('startBtn').addEventListener('click', () => {
    getActiveTab((tab) => {
      if (!tab) return;
      // Update current config before starting
      const num = Number(document.getElementById('numInput').value);
      const unit = document.getElementById('unitSelect').value;
      const delaySeconds = Number(document.getElementById('delayInput').value);
      const payload = { num, unit, delaySeconds };
      chrome.storage.local.set({ douyinPublish_lastConfig: payload });
      chrome.tabs.sendMessage(tab.id, { type: 'UPDATE_CONFIG', payload }, () => {});

      chrome.tabs.sendMessage(tab.id, { type: 'START' }, (res) => {
        if (chrome.runtime.lastError) {
          setStatus('请在抖音页面使用');
          return;
        }
        if (res && res.ok) setStatus('匹配中');
        // Ask content to recheck once to reflect new criteria immediately
        chrome.tabs.sendMessage(tab.id, { type: 'RECHECK' }, () => {});
      });
    });
  });

  document.getElementById('stopBtn').addEventListener('click', () => {
    getActiveTab((tab) => {
      if (!tab) return;
      chrome.tabs.sendMessage(tab.id, { type: 'STOP' }, (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.ok) setStatus('已停止');
      });
    });
  });

  document.getElementById('clearBtn').addEventListener('click', () => {
    getActiveTab((tab) => {
      if (!tab) return;
      chrome.tabs.sendMessage(tab.id, { type: 'CLEAR' }, (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.ok) {
          refreshFromStorage();
        }
      });
    });
  });

  const sortSelectEl = document.getElementById('sortSelect');
  if (sortSelectEl) {
    sortSelectEl.addEventListener('change', () => {
      const sortKey = sortSelectEl.value;
      chrome.storage.local.set({ douyinPublish_sortKey: sortKey });
      refreshFromStorage();
    });
  }

  // Live apply new time range/unit/delay without pressing Start
  const numEl = document.getElementById('numInput');
  const unitEl = document.getElementById('unitSelect');
  const delayEl = document.getElementById('delayInput');
  [numEl, unitEl, delayEl].forEach((el) => {
    el.addEventListener('change', () => {
      const num = Number(document.getElementById('numInput').value);
      const unit = document.getElementById('unitSelect').value;
      const delaySeconds = Number(document.getElementById('delayInput').value);
      const payload = { num, unit, delaySeconds };
      chrome.storage.local.set({ douyinPublish_lastConfig: payload });
      getActiveTab((tab) => {
        if (!tab) return;
        chrome.tabs.sendMessage(tab.id, { type: 'UPDATE_CONFIG', payload }, () => {});
      });
    });
  });
});


