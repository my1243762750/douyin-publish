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
    const elapsed = computeElapsedSinceMatch(it);
    const popularity = computePopularity(it);
    li.innerHTML = `
      <div class="item-header">
        <div class="line author-line">
          <span class="label">作者：</span>${escapeHtml(it.authorName || '')} ${it.authorUrl ? `<a target="_blank" href="${it.authorUrl}">主页</a>` : ''}
        </div>
        <div class="item-buttons">
          <button class="action-btn download" data-url="${it.url || ''}" data-vid="${it.vid || ''}" data-author="${escapeHtml(it.authorName || '')}" title="下载">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
          </button>
          <button class="action-btn copy" data-author="${escapeHtml(it.authorName || '')}" title="复制">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
          </button>
          <button class="action-btn remove" data-id="${it.id || ''}" data-url="${it.url || ''}" data-ts="${it.timestamp || ''}" title="移除">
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
      <!-- 描述已隐藏 -->
      <!-- <div class="line"><span class="label">描述：</span>${escapeHtml(it.descriptionText || '')}</div> -->
      <!-- 统计信息已隐藏 -->
      <!-- <div class="stat-group">
        <div class="stat"><span class="k">点赞</span>${escapeHtml(it.likeCount ?? '')}</div>
        <div class="stat"><span class="k">评论</span>${escapeHtml(it.commentCount ?? '')}</div>
        <div class="stat"><span class="k">收藏</span>${escapeHtml(it.favoriteCount ?? '')}</div>
        <div class="stat"><span class="k">转发</span>${escapeHtml(it.shareCount ?? '')}</div>
      </div> -->
      <div class="line"><span class="label">受欢迎指数：</span><span class="content popularity">${Number.isFinite(popularity) ? popularity.toFixed(2) : '—'}</span><span class="stars">${generateStars(popularity)}</span></div>
    `;
    list.appendChild(li);
  }

  // Wire remove buttons
  list.querySelectorAll('.action-btn.remove').forEach((btn) => {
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
          refreshFromStorage();
        });
      });
    });
  });

  // Wire copy buttons
  list.querySelectorAll('.action-btn.copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const author = btn.getAttribute('data-author') || '';
      if (!author) return;
      const originalIcon = btn.innerHTML;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(author);
        } else {
          const ta = document.createElement('textarea');
          ta.value = author;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        btn.innerHTML = '✓';
        btn.style.color = 'var(--accent)';
        btn.style.borderColor = 'var(--accent)';
        setTimeout(() => {
          btn.innerHTML = originalIcon;
          btn.style.color = '';
          btn.style.borderColor = '';
        }, 1200);
      } catch (_err) {
        btn.innerHTML = '✗';
        btn.style.color = 'var(--danger)';
        btn.style.borderColor = 'var(--danger)';
        setTimeout(() => {
          btn.innerHTML = originalIcon;
          btn.style.color = '';
          btn.style.borderColor = '';
        }, 1200);
      }
    });
  });

  // Wire download buttons
  list.querySelectorAll('.action-btn.download').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.getAttribute('data-url');
      const vid = btn.getAttribute('data-vid');
      const author = btn.getAttribute('data-author');
      const originalIcon = btn.innerHTML;
      
      try {
        btn.innerHTML = '⏳';
        btn.disabled = true;
        
        // 获取所有抖音标签页
        chrome.tabs.query({ url: "https://www.douyin.com/*" }, (tabs) => {
          if (!tabs || tabs.length === 0) {
            btn.innerHTML = '✗';
            btn.style.color = 'var(--danger)';
            btn.style.borderColor = 'var(--danger)';
            btn.disabled = false;
            setTimeout(() => {
              btn.innerHTML = originalIcon;
              btn.style.color = '';
              btn.style.borderColor = '';
            }, 1200);
            return;
          }
          
          // 找到当前活跃的抖音标签页，或者使用第一个抖音标签页
          let targetTab = tabs.find(tab => tab.active);
          if (!targetTab) {
            targetTab = tabs[0];
          }
          
          // 向目标标签页发送下载请求，同时传递vid和作者名称
          chrome.tabs.sendMessage(targetTab.id, { type: 'DOWNLOAD', payload: { vid, authorName: author } }, (res) => {
            if (chrome.runtime.lastError) {
              console.error('下载消息发送失败:', chrome.runtime.lastError);
              btn.innerHTML = '✗';
              btn.style.color = 'var(--danger)';
              btn.style.borderColor = 'var(--danger)';
              btn.disabled = false;
              setTimeout(() => {
                btn.innerHTML = originalIcon;
                btn.style.color = '';
                btn.style.borderColor = '';
              }, 1200);
              return;
            }
            
            if (res && res.ok) {
              btn.innerHTML = '✓';
              btn.style.color = 'var(--accent)';
              btn.style.borderColor = 'var(--accent)';
            } else {
              btn.innerHTML = '✗';
              btn.style.color = 'var(--danger)';
              btn.style.borderColor = 'var(--danger)';
            }
            btn.disabled = false;
            setTimeout(() => {
              btn.innerHTML = originalIcon;
              btn.style.color = '';
              btn.style.borderColor = '';
            }, 1200);
          });
        });
      } catch (_err) {
        console.error('下载执行失败:', _err);
        btn.innerHTML = '✗';
        btn.style.color = 'var(--danger)';
        btn.style.borderColor = 'var(--danger)';
        btn.disabled = false;
        setTimeout(() => {
          btn.innerHTML = originalIcon;
          btn.style.color = '';
          btn.style.borderColor = '';
        }, 1200);
      }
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

function computeElapsedMinutesSinceMatch(item) {
  const matchedAt = item?.matchedAt || item?.timestamp;
  if (!matchedAt) return Number.POSITIVE_INFINITY;
  const diffMs = Date.now() - matchedAt;
  return Math.max(0, Math.floor(diffMs / 60000));
}

function computePopularity(item) {
  // Use minutes since publish only (from publish time snapshot), do NOT add matched elapsed
  const minutesSincePublish = item?.minutesAgo ?? null;
  if (minutesSincePublish == null) return NaN;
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
      // Sort by (发布时间分钟数 + 匹配已过分钟数) — both as of now.
      // 当前发布时间分钟数 ≈ minutesAgo(匹配时) + 匹配已过分钟数
      // 总和 = (minutesAgo + 匹配已过) = minutesAgo + 2 * 匹配已过(若用当前发布时间再加一次匹配已过)
      // 依据用户描述，按两者和越小越靠前。
      arr.sort((a, b) => {
        const ea = computeElapsedMinutesSinceMatch(a);
        const eb = computeElapsedMinutesSinceMatch(b);
        const ma = (a.minutesAgo ?? Number.POSITIVE_INFINITY) + 2 * ea;
        const mb = (b.minutesAgo ?? Number.POSITIVE_INFINITY) + 2 * eb;
        if (ma !== mb) return ma - mb;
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

  // Also update when storage changes (e.g., from other popup instances)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.douyinPublish_matches) {
      refreshFromStorage();
    }
  });

  // Restore last used config from storage
  chrome.storage.local.get({ douyinPublish_lastConfig: { num: 3, unit: 'hour', delaySeconds: 3, delayUnit: 'second' }, douyinPublish_sortKey: 'time-asc' }, (data) => {
    const cfg = data.douyinPublish_lastConfig || {};
    document.getElementById('numInput').value = cfg.num ?? 3;
    document.getElementById('unitSelect').value = cfg.unit || 'hour';
    document.getElementById('delayInput').value = cfg.delaySeconds ?? 3;
    // 初始化延迟单位选择
    const delayUnitSelect = document.getElementById('delayUnitSelect');
    if (delayUnitSelect) {
      // 根据保存的秒数自动推断单位
      const delaySeconds = cfg.delaySeconds ?? 3;
      let defaultUnit = cfg.delayUnit || 'second';
      if (delaySeconds >= 3600) {
        defaultUnit = 'hour';
        document.getElementById('delayInput').value = Math.floor(delaySeconds / 3600);
      } else if (delaySeconds >= 60) {
        defaultUnit = 'minute';
        document.getElementById('delayInput').value = Math.floor(delaySeconds / 60);
      } else {
        defaultUnit = 'second';
        document.getElementById('delayInput').value = delaySeconds;
      }
      delayUnitSelect.value = defaultUnit;
    }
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
      const delayValue = Number(document.getElementById('delayInput').value);
      const delayUnit = document.getElementById('delayUnitSelect').value;
      
      // 将延迟值转换为秒
      let delaySeconds = delayValue;
      switch (delayUnit) {
        case 'minute':
          delaySeconds = delayValue * 60;
          break;
        case 'hour':
          delaySeconds = delayValue * 3600;
          break;
        default: // second
          delaySeconds = delayValue;
      }
      
      const payload = { num, unit, delaySeconds };
      // 保存配置，包括延迟单位
      const configToSave = { num, unit, delaySeconds, delayUnit };
      chrome.storage.local.set({ douyinPublish_lastConfig: configToSave });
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
  const delayUnitEl = document.getElementById('delayUnitSelect');
  
  // 为所有相关元素添加事件监听器
  [numEl, unitEl, delayEl, delayUnitEl].forEach((el) => {
    el.addEventListener('change', () => {
      const num = Number(document.getElementById('numInput').value);
      const unit = document.getElementById('unitSelect').value;
      const delayValue = Number(document.getElementById('delayInput').value);
      const delayUnit = document.getElementById('delayUnitSelect').value;
      
      // 将延迟值转换为秒
      let delaySeconds = delayValue;
      switch (delayUnit) {
        case 'minute':
          delaySeconds = delayValue * 60;
          break;
        case 'hour':
          delaySeconds = delayValue * 3600;
          break;
        default: // second
          delaySeconds = delayValue;
      }
      
      const payload = { num, unit, delaySeconds };
      // 保存配置，包括延迟单位
      const configToSave = { num, unit, delaySeconds, delayUnit };
      chrome.storage.local.set({ douyinPublish_lastConfig: configToSave });
      
      getActiveTab((tab) => {
        if (!tab) return;
        chrome.tabs.sendMessage(tab.id, { type: 'UPDATE_CONFIG', payload }, () => {});
      });
    });
  });

  // Periodically refresh elapsed timers
  const REFRESH_INTERVAL_MS = 30000; // 30s
  const timerId = setInterval(() => {
    refreshFromStorage();
  }, REFRESH_INTERVAL_MS);

  window.addEventListener('unload', () => {
    clearInterval(timerId);
  });
});
