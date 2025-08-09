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
      <div class="line"><span class="label">作者：</span>${escapeHtml(it.authorName || '')} ${it.authorUrl ? `(<a target="_blank" href="${it.authorUrl}">主页</a>)` : ''}</div>
      <div class="line"><span class="label">发布时间：</span>${escapeHtml(it.publishTime || '')}</div>
      <div class="line"><span class="label">描述：</span>${escapeHtml(it.descriptionText || '')}</div>
      <div class="line"><span class="label">标签：</span><span class="tags">${tagsHtml}</span></div>
      <div class="line"><span class="label">链接：</span><a target="_blank" href="${it.url}">打开视频</a></div>
    `;
    list.appendChild(li);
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

function refreshFromStorage() {
  chrome.storage.local.get({ douyinPublish_matches: [] }, (data) => {
    renderList(data.douyinPublish_matches || []);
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
  chrome.storage.local.get({ douyinPublish_lastConfig: { num: 3, unit: 'hour', delaySeconds: 3 } }, (data) => {
    const cfg = data.douyinPublish_lastConfig || {};
    document.getElementById('numInput').value = cfg.num ?? 3;
    document.getElementById('unitSelect').value = cfg.unit || 'hour';
    document.getElementById('delayInput').value = cfg.delaySeconds ?? 3;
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
    const num = Number(document.getElementById('numInput').value);
    const unit = document.getElementById('unitSelect').value;
    const delaySeconds = Number(document.getElementById('delayInput').value);

    const payload = { num, unit, delaySeconds };
    chrome.storage.local.set({ douyinPublish_lastConfig: payload });

    getActiveTab((tab) => {
      if (!tab) return;
      chrome.tabs.sendMessage(tab.id, { type: 'START', payload }, (res) => {
        if (chrome.runtime.lastError) {
          setStatus('请在抖音页面使用');
          return;
        }
        if (res && res.ok) setStatus('匹配中');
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
});


