// Douyin content script: parses current video info, checks publish time, and navigates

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
});


