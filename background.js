importScripts('shared.js');
importScripts('fortune.js');
importScripts('tiktok-send.js');

const MEDIA_CACHE_KEY = 'douyinPublish_media';
const MEDIA_CACHE_LIMIT = 200;
const MEDIA_CACHE_TTL = 30 * MINUTE_MS;
let matchWrites = Promise.resolve();
let mediaWrites = Promise.resolve();

function writeMatches(update) {
  const write = matchWrites.then(async () => {
    const data = await chrome.storage.local.get({ [MATCHES_KEY]: [] });
    const stored = data[MATCHES_KEY];
    const matches = Array.isArray(stored) ? stored : [];
    const updated = update(matches);
    if (updated !== matches) await chrome.storage.local.set({ [MATCHES_KEY]: updated });
  });
  matchWrites = write.catch(() => {});
  return write;
}

function storeMatch(matches, item) {
  const vid = getMatchVideoId(item);
  if (!vid) throw new Error('当前视频缺少 ID');
  const index = matches.findIndex((entry) => getMatchVideoId(entry) === vid);
  if (index === -1) return [...matches, item];

  const previous = matches[index];
  if (previous.authorUrl || !item.authorUrl) return matches;
  const updated = [...matches];
  updated[index] = { ...previous, authorUrl: item.authorUrl };
  return updated;
}

function removeMatch(matches, item) {
  const vid = getMatchVideoId(item);
  if (vid) return matches.filter((entry) => getMatchVideoId(entry) !== vid);
  if (item.id) return matches.filter((entry) => entry.id !== item.id);
  if (!item.url || !item.timestamp) return matches;
  return matches.filter((entry) => entry.url !== item.url || entry.timestamp !== item.timestamp);
}

function parseMediaUrl(value) {
  const url = parseUrl(value);
  if (url?.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (url.origin !== DOUYIN_ORIGIN && url.hostname !== 'douyinvod.com' &&
    !url.hostname.endsWith('.douyinvod.com')) return null;
  if (/\.(?:m3u8|m4s|mpd)$/i.test(url.pathname) ||
    url.searchParams.has('bytestart') || url.searchParams.has('byteend')) return null;
  return url;
}

function getMediaVideoId(url) {
  const ids = ['aweme_id', 'group_id', 'video_id', 'vid']
    .map((param) => url.searchParams.get(param))
    .filter((value) => VIDEO_ID_PATTERN.test(value || ''));
  return ids[0] || url.pathname.match(/\/video\/(\d+)(?:\/|\.|$)/)?.[1] || null;
}

function getMediaExtension(contentType, url) {
  if (contentType === 'video/webm' || /\.webm$/i.test(url.pathname)) return 'webm';
  if (contentType === 'video/quicktime' || /\.mov$/i.test(url.pathname)) return 'mov';
  return 'mp4';
}

async function readMediaCache() {
  const data = await chrome.storage.session.get({ [MEDIA_CACHE_KEY]: [] });
  const cutoff = Date.now() - MEDIA_CACHE_TTL;
  return data[MEDIA_CACHE_KEY].filter((resource) => resource.observedAt > cutoff);
}

function cacheMedia(resource) {
  const write = mediaWrites.then(async () => {
    const resources = await readMediaCache();
    const previous = resources.findIndex((entry) => entry.vid === resource.vid);
    if (previous !== -1) {
      const entry = resources[previous];
      if (entry.bitrate > resource.bitrate ||
        (entry.url === resource.url && resource.observedAt - entry.observedAt < MINUTE_MS)) return;
      resources.splice(previous, 1);
    }
    resources.push(resource);
    await chrome.storage.session.set({ [MEDIA_CACHE_KEY]: resources.slice(-MEDIA_CACHE_LIMIT) });
  });
  mediaWrites = write.catch(() => {});
  return write;
}

chrome.webRequest.onHeadersReceived.addListener((details) => {
  if (details.tabId < 0 || details.initiator !== DOUYIN_ORIGIN ||
    details.statusCode < 200 || details.statusCode >= 300) return;

  const url = parseMediaUrl(details.url);
  if (!url) return;
  const vid = getMediaVideoId(url);
  if (!vid) return;
  const header = details.responseHeaders?.find(({ name }) => name.toLowerCase() === 'content-type');
  const contentType = header?.value?.split(';')[0].trim().toLowerCase();
  const hasMediaExtension = /\.(?:mp4|webm|mov)$/i.test(url.pathname);
  if (!/^video\/(?:mp4|webm|quicktime)$/.test(contentType || '') &&
    !((!contentType || contentType === 'application/octet-stream') && hasMediaExtension)) return;

  cacheMedia({
    vid,
    url: url.href,
    extension: getMediaExtension(contentType, url),
    bitrate: Number(url.searchParams.get('br')) || 0,
    observedAt: Date.now(),
  }).catch(console.warn);
}, {
  urls: [DOUYIN_TAB_PATTERN, 'https://*.douyinvod.com/*'],
  types: ['media', 'xmlhttprequest', 'other'],
}, ['responseHeaders']);

async function requestMedia(tabId, vid) {
  const source = await chrome.tabs.sendMessage(tabId, { type: 'GET_CURRENT_MEDIA', vid }, { frameId: 0 })
    .catch(() => null);
  if (source?.vid !== vid || !Array.isArray(source.urls)) return null;
  const urls = [];
  for (const candidate of source.urls) {
    const url = parseMediaUrl(candidate);
    if (!url) continue;
    const sourceId = getMediaVideoId(url);
    if (sourceId && sourceId !== vid) continue;
    urls.push(url);
  }
  return urls.length ? { url: urls[0].href, extension: getMediaExtension(null, urls[0]), urls: urls.map(url => url.href) } : null;
}

async function loadMediaFromOriginal(vid) {
  const { id } = await chrome.tabs.create({ url: getVideoUrl(vid), active: false });
  try {
    for (let attempt = 0; attempt < 24; attempt++) {
      const source = await requestMedia(id, vid);
      if (source) return source;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return null;
  } finally {
    await chrome.tabs.remove(id).catch(() => {});
  }
}

async function findMedia(vid) {
  await mediaWrites;
  const cached = (await readMediaCache()).find((resource) => resource.vid === vid);
  if (cached) return cached;

  const tabs = await chrome.tabs.query({ url: DOUYIN_TAB_PATTERN });
  const sources = await Promise.all(tabs.map((tab) => requestMedia(tab.id, vid)));
  return sources.find(Boolean) || await loadMediaFromOriginal(vid);
}

async function stageStudioVideo(item, sourceTabId) {
  const vid = getMatchVideoId(item);
  if (!vid) throw new Error('无法确认要上传的作品');
  let temporary;
  if (!Number.isInteger(sourceTabId)) {
    const tabs = await chrome.tabs.query({ url: getVideoUrl(vid) + '*' });
    sourceTabId = tabs.find(tab => getMatchVideoId({ url: tab.url }) === vid)?.id;
    if (!Number.isInteger(sourceTabId)) {
      temporary = await chrome.tabs.create({ url: getVideoUrl(vid), active: false });
      sourceTabId = temporary.id;
    }
  }
  const send = message => chrome.tabs.sendMessage(sourceTabId, message, { frameId: 0 });
  let file;
  try {
    if (temporary) {
      // Wait for the content script before starting the single potentially large transfer.
      for (let attempt = 0; attempt < 24; attempt++) {
        if ((await send({ type: 'STATUS' }).catch(() => null))?.ok) break;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    file = await send({ type: 'PREPARE_STUDIO_FILE', vid });
    if (file?.error) throw new Error(file.error);
    if (file?.vid !== vid || !file.url?.startsWith('blob:' + DOUYIN_ORIGIN + '/') ||
        !(file.width > 0 && file.height > 0 && file.size > 0)) {
      throw new Error('无法核对上传文件的作品和分辨率，请刷新原视频页面后重试');
    }
    const downloadId = await chrome.downloads.download({ url: file.url, filename: `FreshDouyin/${vid}.mp4`,
      saveAs: false, conflictAction: 'uniquify' });
    const completed = await waitForDownload(downloadId);
    if (completed.fileSize > 0 && completed.fileSize !== file.size) throw new Error('上传文件保存不完整');
    return { ...completed, blobId: file.url.split('/').pop(), expectedSize: file.size, width: file.width, height: file.height };
  } finally {
    if (file?.url?.startsWith('blob:' + DOUYIN_ORIGIN + '/')) await send({ type: 'RELEASE_STUDIO_FILE', url: file.url }).catch(() => {});
    if (temporary) await chrome.tabs.remove(temporary.id).catch(() => {});
  }
}

async function startDownload(item) {
  const vid = getMatchVideoId(item);
  if (!vid) throw new Error('这条记录缺少视频 ID，无法确认下载对象');
  const resource = await findMedia(vid);
  if (!resource) throw new Error('未找到对应的视频文件。请打开原视频播放后重试');

  const author = String(item.authorName || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .trim().slice(0, 50).replace(/[. ]+$/, '');
  const reservedName = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(author);
  const filename = `${reservedName ? '_' : ''}${author || '抖音视频'}-${vid}.${resource.extension}`;
  const downloadId = await chrome.downloads.download({ url: resource.url, filename, conflictAction: 'uniquify' });
  return { downloadId };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  let operation;
  if (message?.type === 'STORE_MATCH' && sender.frameId === 0 && getDouyinUrl(sender.url)) {
    operation = writeMatches((matches) => storeMatch(matches, message.item));
  } else if (message?.type === 'SEND_DETAIL_TO_TIKTOK' && sender.frameId === 0 &&
    getDouyinUrl(sender.url) && getMatchVideoId({ url: sender.tab?.url }) === message.item?.vid) {
    operation = sendToTikTok(message.item, sender.tab.id);
  } else if (sender.url === chrome.runtime.getURL('popup.html')) {
    switch (message?.type) {
      case 'DISCOVER_LIVE_FORTUNES':
        operation = requestFortunes(message.reopen === true, message.sweep === true);
        break;
      case 'STOP_FORTUNE_SWEEP':
        if (fortuneSweep) fortuneSweep.stop = true;
        operation = Promise.resolve();
        break;
      case 'MARK_FORTUNE':
        operation = markFortune(message.item);
        break;
      case 'REMOVE_MATCH':
        operation = writeMatches((matches) => removeMatch(matches, message.item));
        break;
      case 'CLEAR_MATCHES':
        operation = writeMatches(() => []);
        break;
      case 'DOWNLOAD_MATCH':
        operation = startDownload(message.item);
        break;
      case 'SEND_TO_TIKTOK':
        operation = sendToTikTok(message.item);
        break;
    }
  }
  if (!operation) return;
  operation.then(
    (data) => respond({ ok: true, ...data }),
    (error) => respond({ ok: false, error: error.message }),
  );
  return true;
});
