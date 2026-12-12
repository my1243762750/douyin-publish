const DOUYIN_ORIGIN = 'https://www.douyin.com';
const DOUYIN_TAB_PATTERN = `${DOUYIN_ORIGIN}/*`;
const DOUYIN_FOLLOW_URL = `${DOUYIN_ORIGIN}/follow`;
const DOUYIN_LIVE_ORIGIN = 'https://live.douyin.com';
const MATCHES_KEY = 'douyinPublish_matches';
const CONFIG_KEY = 'douyinPublish_lastConfig';
const VIDEO_ID_PATTERN = /^\d+$/;
const MINUTE_MS = 60_000;
const RANGE_UNIT_MINUTES = Object.freeze({ minute: 1, hour: 60, day: 1440, week: 10080 });
const DELAY_UNIT_SECONDS = Object.freeze({ second: 1, minute: 60, hour: 3600 });
const DEFAULT_SCAN_CONFIG = Object.freeze({ num: 3, unit: 'hour', delaySeconds: 3, delayUnit: 'second' });

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function getDouyinUrl(value) {
  const url = parseUrl(value);
  return url?.origin === DOUYIN_ORIGIN && !url.username && !url.password ? url : null;
}

function getMatchVideoId(item) {
  const savedId = String(item?.vid ?? '');
  if (VIDEO_ID_PATTERN.test(savedId)) return savedId;
  const url = getDouyinUrl(item?.url);
  if (!url) return null;
  const pathId = url.pathname.match(/^\/video\/(\d+)\/?$/)?.[1];
  const modalId = url.searchParams.get('modal_id');
  return pathId || (VIDEO_ID_PATTERN.test(modalId || '') ? modalId : null);
}

function getVideoUrl(vid) {
  return `${DOUYIN_ORIGIN}/video/${vid}`;
}

function isScanConfig(config) {
  return Number.isFinite(config?.num) && config.num > 0 &&
    Object.hasOwn(RANGE_UNIT_MINUTES, config.unit) &&
    Number.isFinite(config.delaySeconds) && config.delaySeconds >= 0 &&
    Number.isFinite(config.delaySeconds * 1000);
}

function parsePublishedAt(raw, referenceTime) {
  if (typeof raw !== 'string' || !Number.isFinite(referenceTime)) return null;
  const text = raw.trim();
  if (text === '刚刚') return referenceTime;

  const relative = text.match(/^(\d+)\s*(秒钟?前|分钟?前|小时前|天前|周前)$/);
  if (relative) {
    const unit = relative[2].charAt(0);
    const minutes = { 秒: 1 / 60, 分: 1, 小: 60, 天: 1440, 周: 10080 }[unit];
    const timestamp = referenceTime - Number(relative[1]) * minutes * MINUTE_MS;
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  const reference = new Date(referenceTime);
  if (text === '昨天' || text === '前天') {
    const days = text === '昨天' ? 1 : 2;
    return new Date(reference.getFullYear(), reference.getMonth(), reference.getDate() - days).getTime();
  }

  const date = text.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日$/) ||
    text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!date) return null;
  const year = date[1] ? Number(date[1]) : reference.getFullYear();
  const month = Number(date[2]) - 1;
  const day = Number(date[3]);
  const calendarYear = !date[1] && (month > reference.getMonth() ||
    (month === reference.getMonth() && day > reference.getDate())) ? year - 1 : year;
  const published = new Date(calendarYear, month, day);
  if (published.getMonth() !== month || published.getDate() !== day || published > reference) return null;
  return published.getTime();
}

function getMatchPublishedAt(item) {
  if (Number.isFinite(item.publishedAt)) return item.publishedAt;
  const matchedAt = item.matchedAt || item.timestamp;
  if (!Number.isFinite(matchedAt)) return null;
  const parsed = parsePublishedAt(item.publishTime, matchedAt);
  if (parsed !== null) return parsed;
  const minutesAgo = item.minutesAgo;
  return Number.isFinite(minutesAgo) && minutesAgo >= 0 ? matchedAt - minutesAgo * MINUTE_MS : null;
}

function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    const finish = (error, item) => {
      chrome.downloads.onChanged.removeListener(onChanged);
      chrome.downloads.onErased.removeListener(onErased);
      if (error) reject(error);
      else resolve(item);
    };
    const check = async () => {
      try {
        const [item] = await chrome.downloads.search({ id: downloadId });
        if (!item) throw new Error('浏览器未找到下载任务');
        if (item.state === 'interrupted') throw new Error(`下载中断（${item.error || '原因未知'}）`);
        if (item.state === 'complete') {
          if (/^(?:text\/|application\/json)/i.test(item.mime || '')) throw new Error('服务器返回的内容不是视频');
          finish(null, item);
        }
      } catch (error) {
        finish(error);
      }
    };
    const onChanged = (delta) => {
      if (delta.id === downloadId && delta.state?.current) check();
    };
    const onErased = (id) => {
      if (id === downloadId) finish(new Error('浏览器已移除下载任务'));
    };
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.onErased.addListener(onErased);
    check();
  });
}
