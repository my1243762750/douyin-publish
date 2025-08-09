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

  let rawName = nameElement.textContent.trim();
  const processedName = rawName.startsWith('@') ? rawName.slice(1) : rawName;

  const avatarContainer = videoContainer.querySelector('[data-e2e="video-avatar"]');
  const avatarLink = avatarContainer ? avatarContainer.querySelector('a') : null;

  return {
    authorName: processedName,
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

  const descContainer = videoContainer.querySelector('[data-e2e="video-desc"]');
  if (!descContainer) return { text: null, tags: [] };

  const textNodes = Array.from(descContainer.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent.trim())
    .filter((text) => text);
  const fullText = textNodes.join(' ');

  const tagElements = descContainer.querySelectorAll('a');
  const tags = Array.from(tagElements)
    .filter((tag) => tag.textContent.includes('#'))
    .map((tag) => tag.textContent.trim());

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

function isPublishedWithin(num, unit) {
  const publishTimeText = getPublishTime();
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
    const unitMap = {
      分钟前: 1,
      小时前: 60,
      天前: 1440,
      周前: 10080,
    };
    minutesAgo = value * unitMap[timeUnit];
  }

  if (publishTimeText === '刚刚') {
    minutesAgo = 1;
  }

  if (minutesAgo === null) return null;

  const targetUnitMap = {
    minute: 1,
    hour: 60,
    day: 1440,
    week: 10080,
  };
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
  const validContainer = getActiveScrollContainer();
  if (!validContainer) return false;
  const nextArrow = validContainer.querySelector('[data-e2e="video-switch-next-arrow"]');
  if (!nextArrow) return false;
  nextArrow.click();
  return true;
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
      url: location.href,
      timestamp: Date.now(),
      authorName: info.author?.authorName || null,
      authorUrl: info.author?.authorUrl || null,
      publishTime: info.publishTime || null,
      descriptionText: info.description?.text || null,
      tags: info.description?.tags || [],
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
    const { num, unit, delaySeconds } = message.payload || {};
    currentConfig = {
      num: Number(num) || 1,
      unit: unit || 'day',
      delaySeconds: Number(delaySeconds) || 3,
    };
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

  if (message.type === 'STATUS') {
    sendResponse({ ok: true, isScanning, currentConfig });
    return;
  }
});


