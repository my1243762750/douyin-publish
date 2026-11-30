// Loaded by the extension service worker.
const FORTUNE_SCAN_KEY = 'douyinPublish_fortuneScan';
const LAST_FORTUNE_KEY = 'douyinPublish_lastFortuneBatch';
const LIVE_CATEGORIES = [
  ['101', '聊天'], ['107', '生活'], ['103', '游戏'], ['102', '音乐'],
  ['105', '舞蹈'], ['104', '二次元'], ['106', '文化'], ['108', '运动'],
];
let fortuneRequest;

function readCategoryRooms(html) {
  // Douyin embeds the rendered category's roomsData in streamed JSON script records.
  for (const match of html.matchAll(/<script\b[^>]*>\s*self\.__pace_f\.push\((\[1,[\s\S]*?\])\)\s*;?\s*<\/script>/g)) {
    if (!match[1].includes('roomsData')) continue;
    let record;
    try {
      const line = JSON.parse(match[1])[1];
      record = JSON.parse(line.slice(line.indexOf(':') + 1));
    } catch { continue; }
    const entries = record?.[3]?.roomsData?.data;
    if (!Array.isArray(entries)) continue;
    const rooms = new Map();
    for (const entry of entries) {
      const roomId = entry?.web_rid;
      const liveId = entry?.room?.id_str;
      if (typeof roomId !== 'string' || !VIDEO_ID_PATTERN.test(roomId) ||
          typeof liveId !== 'string' || !VIDEO_ID_PATTERN.test(liveId)) continue;
      const badge = ['福袋', '超级福袋'].includes(entry.tag_name) ? entry.tag_name : null;
      rooms.set(roomId, { roomId, liveId, name: entry.room.owner?.nickname || `直播间 ${roomId}`, badge });
    }
    if (entries.length && !rooms.size) break;
    return [...rooms.values()];
  }
  throw new Error('未能读取公开直播分区，请稍后重试');
}

async function fetchLivePage(path) {
  const response = await fetch(DOUYIN_LIVE_ORIGIN + path, {
    cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`抖音直播请求失败（${response.status}）`);
  return response;
}

async function readRoomFortune(room) {
  if (room.badge) return { roomId: room.roomId, name: room.name, badge: room.badge };
  const response = await fetchLivePage('/webcast/lottery/melon/lottery_info/' +
    `?aid=6383&live_id=1&device_platform=web&room_id=${room.liveId}`);
  const result = await response.json();
  if (result.status_code !== 0 || !result.data || typeof result.data !== 'object') {
    throw new Error('未能读取福袋状态');
  }
  const info = result.data.lottery_info;
  if (!info || !(Number(info.lottery_id) > 0 || Number(info.lottery_id_str) > 0)) return null;
  const endsAt = Number(info.draw_time) * 1000;
  if (endsAt > 0 && endsAt <= (Number(result.extra?.now) || Date.now())) return null;
  return { roomId: room.roomId, name: room.name, badge: '福袋', endsAt: endsAt || null };
}

async function readOpenFollowRooms() {
  const tabs = await chrome.tabs.query({ url: `${DOUYIN_FOLLOW_URL}*` });
  const results = await Promise.all(tabs.filter((tab) => !tab.discarded &&
    /^\/follow\/?$/.test(getDouyinUrl(tab.url)?.pathname || '')).map((tab) =>
    chrome.tabs.sendMessage(tab.id, { type: 'FIND_LIVE_FORTUNE_ROOMS' }, { frameId: 0 }).catch(() => null)));
  return results.flatMap((result) => result?.ok && Array.isArray(result.rooms) ? result.rooms : []);
}

async function scanFortuneBatch() {
  const saved = (await chrome.storage.session.get(FORTUNE_SCAN_KEY))[FORTUNE_SCAN_KEY] || {};
  const cutoff = Date.now() - 5 * MINUTE_MS;
  const recent = new Map((saved.recent || []).filter(([, time]) => time > cutoff));
  const previouslyChecked = new Set(recent.keys());
  let cursor = saved.cursor || 0;
  const rooms = [];
  const categories = [];
  let checked = 0;
  let failed = 0;
  let loaded = 0;
  let unavailable = false;
  try {
    // Fully seen categories cost no room lookups. Keep moving until we reach fresh rooms.
    let batches = 0;
    for (let page = 0; page < LIVE_CATEGORIES.length && batches < 2 && !rooms.length; page++) {
      const [id, category] = LIVE_CATEGORIES[cursor];
      cursor = (cursor + 1) % LIVE_CATEGORIES.length;
      let candidates;
      try {
        const response = await fetchLivePage(`/categorynew/4_${id}`);
        candidates = readCategoryRooms(await response.text());
        loaded++;
      } catch {
        failed++;
        batches++;
        continue;
      }
      categories.push(category);
      const fresh = candidates.filter(({ roomId }) => !recent.has(roomId)).slice(0, 15);
      if (!fresh.length) continue;
      batches++;
      for (let i = 0; i < fresh.length; i += 3) {
        const group = fresh.slice(i, i + 3);
        const results = await Promise.allSettled(group.map(readRoomFortune));
        results.forEach((result, index) => {
          if (result.status === 'rejected') { failed++; return; }
          checked++;
          recent.set(group[index].roomId, Date.now());
          if (result.value) rooms.push(result.value);
        });
        unavailable = results.every((result) => result.status === 'rejected');
        if (unavailable) break;
      }
      if (unavailable) break;
    }
    const found = new Set(rooms.map((room) => room.roomId));
    for (const room of await readOpenFollowRooms().catch(() => [])) {
      if (!VIDEO_ID_PATTERN.test(room.roomId) || previouslyChecked.has(room.roomId) || found.has(room.roomId)) continue;
      rooms.push({ ...room, fromFollow: true });
      found.add(room.roomId);
      recent.set(room.roomId, Date.now());
    }
  } finally {
    await chrome.storage.session.set({ [FORTUNE_SCAN_KEY]: { cursor, recent: [...recent].slice(-500) } });
  }
  if (!loaded && !rooms.length) throw new Error('公开直播分区加载失败，可以稍后再试');
  if (!checked && failed && !rooms.length) throw new Error('本批查询未完成，请稍后再试');
  return { rooms, categories, checked, failed };
}

async function getFortuneBatch(reopen) {
  if (reopen) {
    const last = (await chrome.storage.session.get(LAST_FORTUNE_KEY))[LAST_FORTUNE_KEY];
    if (last && Date.now() - last.at < MINUTE_MS) {
      const rooms = last.result.rooms.filter((room) => !room.endsAt || room.endsAt > Date.now());
      if (rooms.length || !last.result.rooms.length) return { ...last.result, rooms };
    }
  }
  const result = await scanFortuneBatch();
  await chrome.storage.session.set({ [LAST_FORTUNE_KEY]: { result, at: Date.now() } });
  return result;
}

function discoverLiveFortunes(reopen) {
  if (!fortuneRequest) fortuneRequest = getFortuneBatch(reopen).finally(() => { fortuneRequest = null; });
  return fortuneRequest;
}
