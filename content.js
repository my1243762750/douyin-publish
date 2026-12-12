function getVideoRootContainer() {
  const selector = '[data-e2e="feed-active-video"]';
  const first = document.querySelector(selector);
  if (!first) return null;
  const inView = (node) => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
  };
  return inView(first) ? first : Array.from(document.querySelectorAll(selector)).find(inView) || null;
}

function feedVideoId(root) {
  return root.getAttribute('data-e2e-vid') ||
    root.querySelector('[data-e2e="video-info"][data-e2e-aweme-id]')?.getAttribute('data-e2e-aweme-id') || null;
}

function getAuthorProfileUrl(videoContainer, nameElement) {
  const avatar = videoContainer.querySelector('[data-e2e="video-avatar"]');
  const links = [
    avatar?.closest('a[href]'),
    avatar?.querySelector('a[href]'),
    nameElement?.closest('a[href]'),
    nameElement?.querySelector('a[href]'),
  ];

  for (const link of links) {
    if (!link || !videoContainer.contains(link)) continue;
    try {
      const url = new URL(link.href);
      if (url.origin === location.origin && /^\/user\/[\w-]+\/?$/.test(url.pathname)) {
        return `${url.origin}${url.pathname}`;
      }
    } catch {
      // Skip malformed links and check the next author element.
    }
  }
  return null;
}

function getAuthorInfo() {
  const videoContainer = getVideoRootContainer();
  if (!videoContainer) return { authorName: null, authorUrl: null };

  const nameElement = videoContainer.querySelector('[data-e2e="feed-video-nickname"]');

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

  let combined = nameElement ? gatherNameFromNode(nameElement).replace(/\s+/g, ' ').trim() : '';
  if (combined.startsWith('@')) combined = combined.slice(1).trim();

  return {
    authorName: combined || null,
    authorUrl: getAuthorProfileUrl(videoContainer, nameElement),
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
  const vid = feedVideoId(videoContainer);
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

function getCurrentMedia(vid) {
  const root = getVideoRootContainer();
  const onOriginalPage = location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1] === vid;
  let video;
  if (root?.getAttribute('data-e2e-vid') === vid) {
    video = root.querySelector('video');
  } else if (!root && onOriginalPage) {
    const players = Array.from(document.querySelectorAll('video')).filter((player) => {
      const bounds = player.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 &&
        !player.closest?.('.LivePlayer_PreCreatePlayer, [hidden], [aria-hidden="true"]');
    });
    const detailId = player => player.closest?.('[data-e2e="player-container"]')
      ?.className.match(/(?:^|\s)video_(\d+)(?=\s|$)/)?.[1];
    video = players.find(player => detailId(player) === vid);
    if (!video && players.length === 1 && !detailId(players[0])) [video] = players;
  }
  if (!video && !onOriginalPage) return null;

  const urls = video
    ? [video.currentSrc, video.src, ...Array.from(video.querySelectorAll('source'), (source) => source.src)]
    : [];
  if (onOriginalPage) {
    const addMedia = ({ detail }) => {
      if (detail?.vid === vid && Array.isArray(detail.urls)) urls.push(...detail.urls.slice(0, 12));
    };
    document.addEventListener('freshdouyin:media', addMedia);
    try {
      document.dispatchEvent(new CustomEvent('freshdouyin:request-media', { detail: vid }));
    } finally {
      document.removeEventListener('freshdouyin:media', addMedia);
    }
  }
  const sources = [...new Set(urls.filter((url) => typeof url === 'string' && url.startsWith('https://')))];
  return sources.length ? { vid, urls: sources } : null;
}

const NEXT_VIDEO_CONTROL = '[data-e2e="video-switch-next-arrow"]';
const SWITCH_TIMEOUT_MS = 2500;
const MAX_TIMER_MS = 2_147_483_647;
let currentConfig = DEFAULT_SCAN_CONFIG;
let activeScan = null;
let scanStatus = '未开始';

function wait(ms, scan, interruptible = false) {
  const { signal } = scan.controller;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      if (scan.wake === finish) scan.wake = null;
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (interruptible) scan.wake = finish;
  });
}

function getActiveScrollContainer() {
  return Array.from(document.querySelectorAll('.route-scroll-container'))
    .find((container) => container.getClientRects().length) || null;
}

function getFeedPosition() {
  const root = getVideoRootContainer();
  if (root) {
    return {
      vid: feedVideoId(root),
      element: root.closest('[data-e2e="feed-item"]') || root,
    };
  }

  const container = getActiveScrollContainer();
  if (!container) return null;
  // A live card in between videos can have a visible slide without a video ID.
  const center = window.innerHeight / 2;
  const element = Array.from(container.querySelectorAll('[data-e2e="feed-item"]')).find((item) => {
    const bounds = item.getBoundingClientRect();
    return bounds.top <= center && bounds.bottom > center;
  });
  return element ? { vid: null, element } : null;
}

function hasAdvanced(previous, next) {
  if (!next) return false;
  if (!previous) return true;
  if (next.vid) return previous.vid !== next.vid;
  return previous.element !== next.element;
}

async function waitForPosition(scan, previous = null, timeout = SWITCH_TIMEOUT_MS, poll = 75) {
  const deadline = performance.now() + timeout;
  while (activeScan === scan) {
    const current = getFeedPosition();
    if (hasAdvanced(previous, current)) return current;
    if (performance.now() >= deadline) break;
    await wait(Math.min(poll, deadline - performance.now()), scan);
  }
  return null;
}

async function switchToNextVideo(scan, previous, cardElement) {
  const container = cardElement.closest('.route-scroll-container') || getActiveScrollContainer();
  const next = Array.from(document.querySelectorAll(NEXT_VIDEO_CONTROL)).find((button) => {
    const route = button.closest('.route-scroll-container');
    return (!route || route === container) && button.getClientRects().length &&
      !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  });
  if (next) {
    next.click();
    const switched = await waitForPosition(scan, previous);
    if (switched || activeScan !== scan) return switched;
  }
  const current = getFeedPosition();
  if (!current || hasAdvanced(previous, current)) return current;
  const target = current.element.closest('.route-scroll-container') || current.element;
  for (const type of ['keydown', 'keyup']) {
    target.dispatchEvent(new KeyboardEvent(type, {
      key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40,
      bubbles: true, cancelable: true, composed: true, view: window,
    }));
  }

  const switched = await waitForPosition(scan, previous);
  if (switched || activeScan !== scan) return switched;

  const card = getFeedPosition();
  if (!card || hasAdvanced(previous, card)) return card;
  const scrollArea = card.element.closest('.route-scroll-container') || document.scrollingElement;
  if (!scrollArea?.clientHeight || scrollArea.scrollHeight <= scrollArea.clientHeight) return null;
  scrollArea.scrollBy({ top: scrollArea.clientHeight, behavior: 'smooth' });
  return waitForPosition(scan, previous);
}

async function advanceFeed(scan, previous) {
  let retryDelay = 2000;
  while (activeScan === scan) {
    const visible = getFeedPosition();
    if (hasAdvanced(previous, visible)) return visible;
    if (visible) {
      scan.switching = true;
      const switched = await switchToNextVideo(scan, previous, visible.element);
      scan.switching = false;
      if (switched || activeScan !== scan) return switched;
    }
    setScanStatus('等待下一条，自动重试中');
    const late = await waitForPosition(scan, previous, retryDelay, 250);
    if (late) return late;
    retryDelay = Math.min(30000, retryDelay * 2);
  }
  return null;
}

function setScanStatus(status) {
  if (scanStatus === status) return;
  scanStatus = status;
  chrome.runtime.sendMessage({ type: 'SCAN_STATUS_CHANGED', status }).catch(() => {});
}

function endScan(scan, status) {
  if (activeScan !== scan) return;
  activeScan = null;
  scan.controller.abort();
  setScanStatus(status);
}

async function recordCurrentMatch(scan) {
  if (activeScan !== scan) return;
  const info = getVideoAllInfo();
  if (!VIDEO_ID_PATTERN.test(info?.vid || '')) return;

  const matchedAt = Date.now();
  const publishedAt = parsePublishedAt(info.publishTime, matchedAt);
  if (publishedAt === null) return;
  const minutesAgo = (matchedAt - publishedAt) / MINUTE_MS;
  if (minutesAgo > currentConfig.num * RANGE_UNIT_MINUTES[currentConfig.unit]) return;

  const { author, description, interactions, vid } = info;
  const result = await chrome.runtime.sendMessage({
    type: 'STORE_MATCH',
    item: {
      id: vid,
      vid,
      url: getVideoUrl(vid),
      timestamp: matchedAt,
      matchedAt,
      publishedAt,
      minutesAgo,
      authorName: author.authorName,
      authorUrl: author.authorUrl,
      publishTime: info.publishTime,
      descriptionText: description.text,
      tags: description.tags,
      ...interactions,
      metricsSnapshot: {
        like: interactions.likeCount,
        comment: interactions.commentCount,
        favorite: interactions.favoriteCount,
        share: interactions.shareCount,
      },
    },
  });
  if (!result?.ok) throw new Error(result?.error || '无法保存采集记录');
}

async function scanLoop(scan) {
  let position = await waitForPosition(scan);
  if (!position) {
    endScan(scan, '当前页面没有可采集的视频');
    return;
  }

  while (activeScan === scan) {
    const startedAt = performance.now();
    if (position.vid && !getPublishTime()) await wait(250, scan);
    await recordCurrentMatch(scan);

    while (activeScan === scan) {
      const remaining = currentConfig.delaySeconds * 1000 - (performance.now() - startedAt);
      if (remaining <= 0) break;
      await wait(Math.min(remaining, MAX_TIMER_MS), scan, true);
    }
    if (activeScan !== scan) return;

    position = await advanceFeed(scan, position);
    if (activeScan !== scan) return;
    setScanStatus('匹配中');
  }
}

function applyScanConfig(config) {
  const rangeChanged = currentConfig.num !== config.num || currentConfig.unit !== config.unit;
  const intervalChanged = currentConfig.delaySeconds !== config.delaySeconds;
  currentConfig = config;

  const scan = activeScan;
  if (!scan) return;
  if (rangeChanged && !scan.switching) {
    recordCurrentMatch(scan).catch(() => endScan(scan, '保存失败，采集已停止'));
  }
  if (intervalChanged) scan.wake?.();
}

function findLiveFortuneRooms() {
  if (!/^\/follow\/?$/.test(getDouyinUrl(location.href)?.pathname || '')) {
    return { ok: false, error: '请打开抖音关注页后重试' };
  }
  const liveList = Array.from(document.querySelectorAll('div + ul')).find((list) =>
    /^正在直播\s*[(（]\s*[\d,]+\s*[)）]$/.test(list.previousElementSibling.textContent.trim()));
  if (!liveList) return { ok: false, error: '暂未读到开播列表' };
  const rooms = new Map();
  for (const link of liveList.querySelectorAll(':scope > li > a[href]')) {
    const url = parseUrl(link.href);
    if (url?.origin !== DOUYIN_LIVE_ORIGIN || url.username || url.password) continue;
    const roomId = url.pathname.match(/^\/(\d+)\/?$/)?.[1];
    if (!roomId || rooms.has(roomId)) continue;
    const badge = Array.from(link.querySelectorAll('img + span')).find((label) => {
      if (!/^(?:超级)?福袋$/.test(label.textContent.trim())) return false;
      const { width, height } = label.getBoundingClientRect();
      return width > 0 && height > 0 && getComputedStyle(label).visibility === 'visible';
    });
    if (!badge) continue;
    const name = badge.parentElement.previousElementSibling?.innerText.trim() || `直播间 ${roomId}`;
    rooms.set(roomId, { roomId, name, badge: badge.textContent.trim() });
  }
  return { ok: true, rooms: [...rooms.values()] };
}

const studioObjectUrls = new Set();

async function prepareStudioFile(vid) {
  const [{ studioSource }, { downloadDouyinMp4, inspectStudioFile }] = await Promise.all([
    import(chrome.runtime.getURL('studio-media/media.js')),
    import(chrome.runtime.getURL('studio-media/download.js')),
  ]);
  const source = await studioSource(vid);
  let target = source.resolution;
  let pixels = source.pixels;
  const blob = await downloadDouyinMp4(source, { onQuality: (edge, area) => { target = edge; pixels = area; } });
  const dimensions = await inspectStudioFile(blob, target, pixels);
  const url = URL.createObjectURL(blob);
  studioObjectUrls.add(url);
  return { vid, url, size: blob.size, ...dimensions };
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  switch (message?.type) {
    case 'PREPARE_STUDIO_FILE':
      prepareStudioFile(message.vid).then(respond, error => respond({ error: error.message }));
      return true;
    case 'RELEASE_STUDIO_FILE':
      if (studioObjectUrls.delete(message.url)) URL.revokeObjectURL(message.url);
      respond({ ok: true });
      return;
    case 'FIND_LIVE_FORTUNE_ROOMS':
      respond(findLiveFortuneRooms());
      return;
    case 'GET_CURRENT_MEDIA':
      respond(getCurrentMedia(message.vid));
      return;
    case 'STATUS':
      respond({ ok: true, status: scanStatus });
      return;
    case 'STOP':
      if (activeScan) endScan(activeScan, '已停止');
      setScanStatus('已停止');
      respond({ ok: true, status: scanStatus });
      return;
    case 'START':
    case 'UPDATE_CONFIG':
      if (!isScanConfig(message.config)) {
        respond({ ok: false, error: '时间设置无效' });
        return;
      }
      applyScanConfig(message.config);
      if (message.type === 'START' && !activeScan) {
        const scan = { controller: new AbortController(), wake: null, switching: false };
        activeScan = scan;
        setScanStatus('匹配中');
        scanLoop(scan).catch(() => endScan(scan, '采集失败，请重新开始'));
      }
      respond({ ok: true, status: scanStatus });
  }
});
