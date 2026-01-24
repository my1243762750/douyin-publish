// Douyin content script: parses current video info, checks publish time, and navigates

// ===================== Video download functionality =====================

// 【关键修复】统一圆环周长配置
// 半径 r=42, 2 * PI * 42 ≈ 263.89
const CIRCUMFERENCE = 263.89;

// 存储视频资源URL的Map
const videoResourcesMap = new Map();
const downloadTasks = new Map();
let downloadIdCounter = 0;

// 下载队列和进度UI
function createDownloadQueue() {
  let queue = document.getElementById('douyin-download-queue');
  if (!queue) {
    queue = document.createElement('div');
    queue.id = 'douyin-download-queue';
    document.body.appendChild(queue);
  }
  return queue;
}

function createDownloadTaskItem(downloadId, fileName) {
  const taskItem = document.createElement('div');
  taskItem.className = 'download-task-item';
  taskItem.innerHTML = `
        <div class="task-progress">
            <svg width="48" height="48" viewBox="0 0 48 48" class="task-circle">
                <circle class="task-circle-bg" cx="24" cy="24" r="21" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="3" />
                <circle data-circle-id="${downloadId}" class="task-circle-progress" cx="24" cy="24" r="21" fill="none" stroke="#3b82f6" stroke-width="3" stroke-linecap="round" stroke-dasharray="${CIRCUMFERENCE}" stroke-dashoffset="${CIRCUMFERENCE}" />
            </svg>
            <div class="task-circle-text" data-percentage-id="${downloadId}">0%</div>
        </div>
        
        <div class="task-info">
            <div class="task-filename" title="${fileName}">${fileName}</div>
            <div class="task-status" data-status-id="${downloadId}">准备下载...</div>
        </div>
        
        <button class="task-close-btn" data-close-id="${downloadId}" title="取消">✕</button>
    `;
  
  const closeBtn = taskItem.querySelector(`[data-close-id="${downloadId}"]`);
  if (closeBtn) {
    closeBtn.addEventListener('click', () => removeDownloadTask(downloadId));
  }
  
  return taskItem;
}

function createDownloadProgress(downloadId, fileName) {
  const queue = createDownloadQueue();
  const taskItem = createDownloadTaskItem(downloadId, fileName);
  queue.appendChild(taskItem);
  queue.classList.add('has-tasks');
  
  downloadTasks.set(downloadId, {
    fileName,
    percentage: 0,
    status: 'downloading',
    taskElement: taskItem
  });
  return downloadId;
}

function updateDownloadProgress(downloadId, percentage) {
  const task = downloadTasks.get(downloadId);
  if (!task) return;
  
  task.percentage = percentage;
  const rounded = Math.round(percentage);
  
  const circle = task.taskElement.querySelector(`[data-circle-id="${downloadId}"]`);
  const text = task.taskElement.querySelector(`[data-percentage-id="${downloadId}"]`);
  const status = task.taskElement.querySelector(`[data-status-id="${downloadId}"]`);
  
  if (circle) {
    const offset = CIRCUMFERENCE - (Math.min(percentage, 100) / 100 * CIRCUMFERENCE);
    circle.style.strokeDashoffset = Math.max(0, offset);
  }
  
  if (text) text.textContent = `${rounded}%`;
  if (status) status.textContent = `正在下载...`;
}

function completeDownloadTask(downloadId) {
  const task = downloadTasks.get(downloadId);
  if (!task) return;
  
  task.status = 'completed';
  
  const statusText = task.taskElement.querySelector(`[data-status-id="${downloadId}"]`);
  const circle = task.taskElement.querySelector(`[data-circle-id="${downloadId}"]`);
  const text = task.taskElement.querySelector(`[data-percentage-id="${downloadId}"]`);

  if (statusText) {
    statusText.textContent = '下载完成';
    statusText.style.color = '#4ade80';
  }
  
  if (circle) {
    circle.style.stroke = '#4ade80';
    circle.style.strokeDashoffset = 0;
    circle.style.filter = "drop-shadow(0 0 4px rgba(74, 222, 128, 0.6))";
  }
  
  if (text) text.textContent = 'OK';
  
  setTimeout(() => {
    if (task.taskElement) {
      task.taskElement.classList.add('completed');
      setTimeout(() => {
        removeDownloadTask(downloadId);
      }, 300);
    }
  }, 3000);
}

function removeDownloadTask(downloadId) {
  const task = downloadTasks.get(downloadId);
  if (!task) return;
  if (task.taskElement) task.taskElement.remove();
  downloadTasks.delete(downloadId);
  const queue = document.getElementById('douyin-download-queue');
  if (queue && queue.children.length === 0) {
    queue.classList.remove('has-tasks');
  }
}

// 获取文件扩展名
function getExtension(contentType) {
  if (contentType && contentType.includes('video/webm')) return '.webm';
  if (contentType && contentType.includes('video/quicktime')) return '.mov';
  return '.mp4';
}

// 下载Blob文件
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.style.display = 'none';
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

// 核心下载函数
async function videoDownload(url, name) {
  if (url.startsWith('blob:')) {
    const downloadId = `dl-${++downloadIdCounter}`;
    createDownloadProgress(downloadId, name);
    updateDownloadProgress(downloadId, 5); 
    try {
      const blob = await fetch(url).then(r => r.blob());
      updateDownloadProgress(downloadId, 100);
      downloadBlob(blob, name + '.mp4');
      completeDownloadTask(downloadId);
    } catch (e) {
      console.error(e);
      removeDownloadTask(downloadId);
    }
    return;
  }

  const downloadId = `dl-${++downloadIdCounter}`;
  createDownloadProgress(downloadId, name);
  updateDownloadProgress(downloadId, 0);

  let extension = '.mp4';

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    
    extension = getExtension(response.headers.get('content-type'));
    const contentLength = response.headers.get('content-length');
    
    // 估算大小 15MB
    const total = contentLength ? parseInt(contentLength, 10) : (15 * 1024 * 1024);
    
    const reader = response.body.getReader();
    const chunks = [];
    let receivedLength = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      chunks.push(value);
      receivedLength += value.length;
      
      const percentage = Math.min((receivedLength / total) * 100, 99.5);
      updateDownloadProgress(downloadId, percentage);
    }

    const blob = new Blob(chunks, { type: 'video/mp4' });
    updateDownloadProgress(downloadId, 100);
    
    setTimeout(() => {
      downloadBlob(blob, `${name}${extension}`);
      completeDownloadTask(downloadId);
    }, 300);

  } catch (error) {
    console.error('Download failed:', error);
    const task = downloadTasks.get(downloadId);
    if (task) {
      const status = task.taskElement.querySelector(`[data-status-id="${downloadId}"]`);
      const circle = task.taskElement.querySelector(`[data-circle-id="${downloadId}"]`);
      if (status) {
        status.textContent = '下载失败';
        status.style.color = '#ff4d4f';
      }
      if (circle) circle.style.stroke = '#ff4d4f';
      setTimeout(() => removeDownloadTask(downloadId), 3000);
    }
  }
}

// 样式注入
function injectDownloadStyles() {
  // 使用新ID，确保样式更新
  if (document.getElementById('douyin-progress-styles-v3')) return;
  
  const style = document.createElement('style');
  style.id = 'douyin-progress-styles-v3';
  style.textContent = `
        /* 动画定义 */
        @keyframes taskSlideIn {
            from { opacity: 0; transform: translateY(20px) scale(0.96); }
            to { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes taskFadeOut {
            to { opacity: 0; transform: scale(0.95); }
        }

        /* 队列容器 */
        #douyin-download-queue {
            position: fixed;
            bottom: 30px;
            right: 30px;
            z-index: 2147483647;
            display: flex;
            flex-direction: column;
            gap: 14px;
            pointer-events: none;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", Roboto, sans-serif;
            -webkit-font-smoothing: antialiased; 
        }

        #douyin-download-queue.has-tasks {
            pointer-events: auto;
        }

        /* 任务卡片 */
        .download-task-item {
            background: rgba(22, 22, 24, 0.92);
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 14px;
            padding: 16px 20px;
            box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.6);
            display: flex;
            align-items: center;
            gap: 16px;
            pointer-events: auto;
            animation: taskSlideIn 0.3s ease-out forwards;
        }

        .download-task-item.completed {
            animation: taskFadeOut 0.3s ease-in forwards;
        }

        /* 进度环 */
        .task-progress {
            position: relative;
            width: 48px;
            height: 48px;
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .task-circle {
            transform: rotate(-90deg);
        }

        .task-circle-progress {
            transition: stroke-dashoffset 0.2s ease;
        }

        .task-circle-text {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            font-size: 12px;
            font-weight: 600;
            color: #fff;
            text-align: center;
        }

        /* 任务信息 */
        .task-info {
            flex: 1;
            min-width: 0;
        }

        .task-filename {
            font-size: 14px;
            font-weight: 500;
            color: #fff;
            line-height: 1.4;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            margin-bottom: 4px;
        }

        .task-status {
            font-size: 12px;
            color: rgba(255, 255, 255, 0.6);
            line-height: 1.3;
        }

        /* 关闭按钮 */
        .task-close-btn {
            background: transparent;
            border: none;
            width: 24px;
            height: 24px;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 16px;
            color: rgba(255, 255, 255, 0.4);
            cursor: pointer;
            transition: all 0.2s ease;
            flex-shrink: 0;
        }

        .task-close-btn:hover {
            background: rgba(255, 255, 255, 0.1);
            color: #fff;
        }
    `;
  document.head.appendChild(style);
}

function initVideoResources() {
  try {
    // 注入下载样式
    injectDownloadStyles();
    
    chrome.runtime.sendMessage({ type: 'GET_VIDEO_RESOURCES' }, (resources) => {
      if (chrome.runtime.lastError) return;
      if (resources && Array.isArray(resources)) {
        resources.forEach(url => {
          videoResourcesMap.set(url, { timestamp: Date.now(), url: url });
        });
      }
    });
  } catch (e) {
    // 忽略上下文错误
  }
}

// 初始化视频资源
initVideoResources();

// 在页面加载完成后再次初始化
window.addEventListener('load', () => {
  setTimeout(initVideoResources, 1000);
});

// 监听页面URL变化，重新初始化资源
let lastUrl = location.href;
new MutationObserver(() => {
  const currentUrl = location.href;
  if (currentUrl !== lastUrl) {
    lastUrl = currentUrl;
    setTimeout(initVideoResources, 1000);
  }
}).observe(document, { subtree: true, childList: true });

// 定期刷新视频资源
setInterval(initVideoResources, 30000); // 每30秒刷新一次

// 获取最佳质量的视频URL
function getBestQualityUrl(urls) {
  let maxBr = 0;
  let bestUrl = urls[0];
  urls.forEach(url => {
    try {
      const match = url.match(/[?&]br=(\d+)/);
      if (match) {
        const br = parseInt(match[1], 10);
        if (br > maxBr) { maxBr = br; bestUrl = url; }
      }
    } catch (e) {}
  });
  return bestUrl;
}

// 获取当前活跃视频的源信息
async function getDouyinActiveVideoSource() {
  const activeContainer = document.querySelector('div[data-e2e="feed-active-video"]');
  const vid = activeContainer?.getAttribute('data-e2e-vid');
  
  let targetUrl = null;
  if (vid) {
    const matched = Array.from(videoResourcesMap.keys()).filter(u => u.includes(vid));
    if (matched.length) targetUrl = getBestQualityUrl(matched);
  }
  
  if (!targetUrl && activeContainer) {
    const videoEl = activeContainer.querySelector('video');
    if (videoEl) {
      const sources = videoEl.querySelectorAll('source');
      for (let s of sources) {
        if (s.src) { targetUrl = s.src; break; }
      }
      if (!targetUrl && videoEl.src) targetUrl = videoEl.src;
    }
  }

  // 获取作者名称
  const authorInfo = getAuthorInfo();
  const authorName = authorInfo?.authorName || '抖音视频';

  return {
    url: targetUrl,
    accountName: authorName
  };
}

// 处理下载请求，支持传入vid和authorName参数
async function handleDownload(vid = null, authorName = null) {
  let targetUrl = null;
  let accountName = authorName || '抖音视频';
  
  // 如果提供了vid，直接使用它查找资源
  if (vid) {
    const matched = Array.from(videoResourcesMap.keys()).filter(u => u.includes(vid));
    if (matched.length) {
      targetUrl = getBestQualityUrl(matched);
    }
  } 
  // 否则使用当前活跃视频的源信息
  else {
    const downloadInfo = await getDouyinActiveVideoSource();
    if (downloadInfo && downloadInfo.url) {
      targetUrl = downloadInfo.url;
      accountName = downloadInfo.accountName;
    }
  }
  
  if (targetUrl) {
    // 使用作者名称作为文件名
    const safeName = accountName.replace(/[\\/:*?"<>|]/g, '').trim().substring(0, 50);
    // 调用新的下载函数
    await videoDownload(targetUrl, safeName);
    return true;
  } else {
    return false;
  }
}

// ===================== Reused parsing helpers (from src/index.js) =====================
function getVideoRootContainer() {
  return document.querySelector('[data-e2e="feed-active-video"]');
}

function getAuthorInfo() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return { authorName: null, authorUrl: null };

  const nameElement = videoContainer.querySelector('[data-e2e="feed-video-nickname"]');
  if (!nameElement) return { authorName: null, authorUrl: null };

  // Build name from text nodes + <img alt> (for emoji-as-name cases)
  function gatherNameFromNode(root) {
    let result = '';
    const nodes = Array.from(root.childNodes || []);
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.nodeValue || '';
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node;
        if (el.tagName === 'IMG') {
          const alt = el.getAttribute('alt') || '';
          result += alt;
        } else {
          result += gatherNameFromNode(el);
        }
      }
    }
    return result;
  }

  let combined = gatherNameFromNode(nameElement).replace(/\s+/g, ' ').trim();
  if (combined.startsWith('@')) combined = combined.slice(1).trim();
  const processedName = combined;

  const avatarContainer = videoContainer.querySelector('[data-e2e="video-avatar"]');
  const avatarLink = avatarContainer ? avatarContainer.querySelector('a') : null;

  return {
    authorName: processedName || null,
    authorUrl: avatarLink ? avatarLink.href : null,
  };
}

function getPublishTime() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const timeElement = videoContainer.querySelector('.video-create-time');
  return timeElement ? timeElement.textContent.trim().replace('·', '').trim() : null;
}

function getVideoDescription() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return { text: null, tags: [] };

  const descContainer = 
    videoContainer.querySelector('[data-e2e="video-desc"]') ||
    videoContainer.querySelector('.video-description');
  if (!descContainer) return { text: null, tags: [] };

  // Prefer the inner content wrapper to avoid capturing the "展开" button
  const primaryTextEl = 
    descContainer.querySelector('.pQBVl0z4') ||
    descContainer.querySelector('.HGWtaPTo') ||
    null;

  let fullText = null;
  if (primaryTextEl) {
    fullText = primaryTextEl.textContent.trim();
  } else {
    // Clone and strip known non-text UI elements (buttons/expanders), then read textContent
    const clone = descContainer.cloneNode(true);
    clone.querySelectorAll('button, [role="button"], .GGLE7S6i').forEach((el) => el.remove());
    fullText = (clone.textContent || '').trim();
  }
  if (!fullText) fullText = null;

  // Tags: anchors with text starting with '#'
  const tagElements = descContainer.querySelectorAll('a');
  const tags = Array.from(tagElements)
    .map((a) => (a.textContent || '').trim())
    .filter((t) => t.startsWith('#'));

  return { text: fullText, tags };
}

function getLikeCount() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const likeContainer = videoContainer.querySelector('[data-e2e="video-player-digg"]');
  return likeContainer ? likeContainer.textContent.trim() : null;
}

function getCommentCount() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const commentContainer = videoContainer.querySelector('[data-e2e="feed-comment-icon"]');
  return commentContainer ? commentContainer.textContent.trim() : null;
}

function getFavoriteCount() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const favoriteContainer = videoContainer.querySelector('[data-e2e="video-player-collect"]');
  return favoriteContainer ? favoriteContainer.textContent.trim() : null;
}

function getShareCount() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const shareContainer = videoContainer.querySelector('[data-e2e="video-player-share"]');
  return shareContainer ? shareContainer.textContent.trim() : null;
}

function getVideoAllInfo() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return null;
  const vid = videoContainer.getAttribute('data-e2e-vid');
  return {
    author: getAuthorInfo(),
    publishTime: getPublishTime(),
    description: getVideoDescription(),
    interactions: {
      likeCount: getLikeCount(),
      commentCount: getCommentCount(),
      favoriteCount: getFavoriteCount(),
      shareCount: getShareCount(),
    },
    vid: vid || null,
  };
}

function computeMinutesAgo(publishTimeText) {
  if (!publishTimeText) return null;
  let minutesAgo = null;
  const now = new Date();
  const currentYear = now.getFullYear();
  const dateMatch = publishTimeText.match(/^(\d+)月(\d+)日$/);
  if (dateMatch) {
    const month = parseInt(dateMatch[1], 10) - 1;
    const day = parseInt(dateMatch[2], 10);
    const publishDate = new Date(currentYear, month, day);
    const timeDiff = now - publishDate;
    const dayDiff = Math.floor(timeDiff / (1000 * 60 * 60 * 24));
    minutesAgo = dayDiff * 1440;
  }
  const relativeMatch = publishTimeText.match(/^(\d+)\s*(分钟前|小时前|天前|周前)$/);
  if (relativeMatch) {
    const value = parseInt(relativeMatch[1], 10);
    const timeUnit = relativeMatch[2];
    const unitMap = { 分钟前: 1, 小时前: 60, 天前: 1440, 周前: 10080 };
    minutesAgo = value * unitMap[timeUnit];
  }
  if (publishTimeText === '刚刚') minutesAgo = 1;
  return minutesAgo;
}

function isPublishedWithin(num, unit) {
  const publishTimeText = getPublishTime();
  const minutesAgo = computeMinutesAgo(publishTimeText);
  if (minutesAgo === null) return null;
  const targetUnitMap = { minute: 1, hour: 60, day: 1440, week: 10080 };
  if (!targetUnitMap[unit]) return null;
  const targetMinutes = num * targetUnitMap[unit];
  return minutesAgo <= targetMinutes;
}

// ===================== Navigation helpers =====================
function getActiveScrollContainer() {
  const containers = Array.from(document.querySelectorAll('.route-scroll-container'));
  return containers.find((container) => getComputedStyle(container).display !== 'none') || null;
}

function switchToNextVideo() {
  // 方法1: 使用键盘下箭头键（优先，更接近原箭头点击行为）
  try {
    // 确保页面有焦点
    if (document.activeElement && document.activeElement !== document.body) {
      document.activeElement.focus();
    } else {
      document.body.focus();
    }
    
    // 获取视频容器或body作为事件目标
    const validContainer = getActiveScrollContainer();
    const targetElement = validContainer || document.body;
    
    // 创建并分发键盘下箭头键事件（模拟真实按键）
    const keyDownEvent = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      code: 'ArrowDown',
      keyCode: 40,
      which: 40,
      bubbles: true,
      cancelable: true,
      view: window,
      composed: true
    });
    
    const keyUpEvent = new KeyboardEvent('keyup', {
      key: 'ArrowDown',
      code: 'ArrowDown',
      keyCode: 40,
      which: 40,
      bubbles: true,
      cancelable: true,
      view: window,
      composed: true
    });
    
    // 先触发keydown，再触发keyup（模拟真实按键顺序）
    const keyDownResult = targetElement.dispatchEvent(keyDownEvent);
    const keyUpResult = targetElement.dispatchEvent(keyUpEvent);
    
    // 如果事件被取消，说明可能被拦截，尝试滚动方式
    if (!keyDownResult || !keyUpResult) {
      throw new Error('键盘事件被取消');
    }
    
    return true;
  } catch (error) {
    console.warn('键盘事件模拟失败，尝试滚动方式:', error);
    
    // 方法2: 如果键盘事件失败，使用滚动方式
    try {
      const validContainer = getActiveScrollContainer();
      if (!validContainer) {
        // 如果没有找到容器，尝试滚动window
        const currentScrollTop = window.scrollY || document.documentElement.scrollTop;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
        window.scrollTo({
          top: currentScrollTop + viewportHeight,
          behavior: 'smooth'
        });
        return true;
      }
      
      // 获取当前滚动位置
      const currentScrollTop = validContainer.scrollTop || 0;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const containerHeight = validContainer.clientHeight || viewportHeight;
      
      // 向下滚动一个容器高度
      const scrollAmount = containerHeight;
      const targetScrollTop = currentScrollTop + scrollAmount;
      
      // 平滑滚动到目标位置
      if (validContainer.scrollTo) {
        validContainer.scrollTo({
          top: targetScrollTop,
          behavior: 'smooth'
        });
      } else {
        validContainer.scrollTop = targetScrollTop;
      }
      
      return true;
    } catch (scrollError) {
      console.warn('滚动方式也失败:', scrollError);
      return false;
    }
  }
}

// ===================== Scanning loop state =====================
let isScanning = false;
let currentConfig = { num: 3, unit: 'day', delaySeconds: 3 };
let lastMatchKeySet = new Set();

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildItemKey(info) {
  const author = info?.author?.authorName || '';
  const time = info?.publishTime || '';
  const text = info?.description?.text || '';
  return `${author}__${time}__${text}`;
}

async function appendMatchToStorage(item) {
  return new Promise((resolve) => {
    chrome.storage.local.get({ douyinPublish_matches: [] }, (data) => {
      const list = Array.isArray(data.douyinPublish_matches) ? data.douyinPublish_matches : [];
      list.push(item);
      chrome.storage.local.set({ douyinPublish_matches: list }, () => resolve());
    });
  });
}

async function scanOnceAndMaybeRecord() {
  const info = getVideoAllInfo();
  if (!info) return { status: 'no-video' };

  const within = isPublishedWithin(currentConfig.num, currentConfig.unit);
  if (within === null) return { status: 'unparsable' };

  if (within) {
    const match = {
      id: `${Date.now()}:${Math.random().toString(36).slice(2)}`,
      url: location.href,
      timestamp: Date.now(),
      matchedAt: Date.now(),
      authorName: info.author?.authorName || null,
      authorUrl: info.author?.authorUrl || null,
      publishTime: info.publishTime || null,
      minutesAgo: computeMinutesAgo(info.publishTime) ?? null,
      descriptionText: info.description?.text || null,
      tags: info.description?.tags || [],
      likeCount: info.interactions?.likeCount || null,
      commentCount: info.interactions?.commentCount || null,
      favoriteCount: info.interactions?.favoriteCount || null,
      shareCount: info.interactions?.shareCount || null,
      // 保存vid用于后续下载
      vid: info.vid || null,
      // Snapshot numeric values at match time, to compute popularity rate
      metricsSnapshot: {
        like: info.interactions?.likeCount || null,
        comment: info.interactions?.commentCount || null,
        favorite: info.interactions?.favoriteCount || null,
        share: info.interactions?.shareCount || null,
      },
    };
    const key = buildItemKey(info);
    if (!lastMatchKeySet.has(key)) {
      lastMatchKeySet.add(key);
      await appendMatchToStorage(match);
      chrome.runtime.sendMessage({ type: 'MATCH_ADDED', payload: match });
    }
    return { status: 'matched' };
  }

  return { status: 'not-matched' };
}

async function scanLoop() {
  if (isScanning) return;
  isScanning = true;
  while (isScanning) {
    const result = await scanOnceAndMaybeRecord();
    // Wait briefly to ensure DOM is stable before navigation or next check
    await wait(500);

    if (!isScanning) break;

    // Navigate to next video and wait configured delay
    const clicked = switchToNextVideo();
    if (!clicked) {
      // If we cannot navigate, pause and retry; if still not, stop
      await wait(1500);
      const retried = switchToNextVideo();
      if (!retried) {
        isScanning = false;
        break;
      }
    }

    // Allow video DOM to update
    const delayMs = Math.max(0, Number(currentConfig.delaySeconds || 0)) * 1000;
    await wait(delayMs || 0);
  }
}

// ===================== Message handling from popup =====================
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;

  if (message.type === 'START') {
    // If payload is provided, merge into currentConfig; otherwise keep existing
    if (message.payload && typeof message.payload === 'object') {
      const { num, unit, delaySeconds } = message.payload;
      const allowedUnits = { minute: 1, hour: 1, day: 1, week: 1 };
      if (typeof num === 'number' && !Number.isNaN(num) && num > 0) {
        currentConfig.num = num;
      }
      if (typeof unit === 'string' && allowedUnits[unit]) {
        currentConfig.unit = unit;
      }
      if (typeof delaySeconds === 'number' && !Number.isNaN(delaySeconds) && delaySeconds >= 0) {
        currentConfig.delaySeconds = delaySeconds;
      }
    }
    if (!isScanning) scanLoop();
    sendResponse({ ok: true, isScanning: true, currentConfig });
    return; // sync response ok
  }

  if (message.type === 'STOP') {
    isScanning = false;
    sendResponse({ ok: true, isScanning: false });
    return;
  }

  if (message.type === 'CLEAR') {
    lastMatchKeySet.clear();
    chrome.storage.local.set({ douyinPublish_matches: [] }, () => {
      sendResponse({ ok: true });
    });
    return true; // async
  }

  if (message.type === 'UPDATE_CONFIG') {
    const { num, unit, delaySeconds } = message.payload || {};
    if (typeof num === 'number' && !Number.isNaN(num) && num > 0) currentConfig.num = num;
    if (typeof unit === 'string') currentConfig.unit = unit;
    if (typeof delaySeconds === 'number' && !Number.isNaN(delaySeconds) && delaySeconds >= 0) {
      currentConfig.delaySeconds = delaySeconds;
    }
    sendResponse({ ok: true, currentConfig });
    return;
  }

  if (message.type === 'RECHECK') {
    // Re-run the match once with current configuration, without navigating
    (async () => {
      const result = await scanOnceAndMaybeRecord();
      sendResponse({ ok: true, result });
    })();
    return true; // async
  }

  if (message.type === 'STATUS') {
    sendResponse({ ok: true, isScanning, currentConfig });
    return;
  }

  // 处理下载请求
  if (message.type === 'DOWNLOAD') {
    (async () => {
      const { vid, authorName } = message.payload || {};
      const success = await handleDownload(vid, authorName);
      sendResponse({ ok: success });
    })();
    return true; // async
  }
  
  // 处理来自background的下载请求（点击插件图标）
  if (message.action === 'download') {
    handleDownload();
    return true;
  }

  // 处理来自background的新视频资源
  if (message.type === 'NEW_VIDEO_RESOURCE') {
    videoResourcesMap.set(message.url, { timestamp: Date.now(), url: message.url });
    return;
  }
});
