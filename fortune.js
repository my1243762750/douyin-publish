// Loaded by the extension service worker.
const FORTUNE_SCAN_KEY = 'douyinPublish_fortuneScan';
const LAST_FORTUNE_KEY = 'douyinPublish_lastFortuneBatch';
const LIVE_CATEGORIES = [
  ['101', '聊天'], ['107', '生活'], ['103', '游戏'], ['102', '音乐'],
  ['105', '舞蹈'], ['104', '二次元'], ['106', '文化'], ['108', '运动'],
];
let fortuneRequest;
const BADGE_TTL = MINUTE_MS;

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
    const sections = [];
    function collectChildren(parent, prefix) {
      for (const child of parent.sub_partition || []) {
        const p = child.partition;
        if (!p || !/^\d+$/.test(p.type) || !/^\d+$/.test(p.id_str) || !p.title) continue;
        const path = `${prefix}_${p.type}_${p.id_str}`;
        sections.push([path, p.title]);
        collectChildren(child, path);
      }
    }
    for (const root of record[3].categoryData || []) {
      if (root.partition?.type === 4) collectChildren(root, root.partition.id_str);
    }
    return { rooms: [...rooms.values()], sections };
  }
  throw new Error('未能读取公开直播分区，请稍后重试');
}

async function fetchLivePage(path, credentials = 'omit') {
  const response = await fetch(DOUYIN_LIVE_ORIGIN + path, {
    cache: 'no-store', credentials, signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`抖音直播请求失败（${response.status}）`);
  return response;
}

function readParticipation(info, user) {
  if (!user || !Array.isArray(info.conditions) || !info.conditions.length) return null;
  const flags = { 3: 'has_command', 5: 'is_fansclub_member', 6: 'has_activated',
    9: 'has_shared', 11: 'is_subscribe_member' };
  const level = info.conditions.find((c) => c.type === 7);
  const checks = [];
  for (const condition of info.conditions) {
    if (condition.type === 7) continue;
    if (condition.type === 8) {
      checks.push(user.is_fansclub_member, user.fansclub_status_active);
      if (level) checks.push(user.fans_level == null || level.min_fans_level == null
        ? null : Number(user.fans_level) >= Number(level.min_fans_level));
    } else if (Object.hasOwn(flags, condition.type)) {
      checks.push(user[flags[condition.type]]);
    } else return null;
  }
  if (checks.includes(false)) return false;
  return checks.length && checks.every((value) => value === true) ? true : null;
}

async function readRoomFortune(room) {
  const response = await fetchLivePage('/webcast/lottery/melon/lottery_info/' +
    `?aid=6383&live_id=1&device_platform=web&room_id=${room.liveId}`, 'include');
  const result = await response.json();
  if (result.status_code !== 0 || !result.data || typeof result.data !== 'object') {
    throw new Error('未能读取福袋状态');
  }
  const info = result.data.lottery_info;
  if (!info) return null;
  const rawId = info.lottery_id_str || info.lottery_id;
  const id = (typeof rawId === 'string' || Number.isSafeInteger(rawId)) && /^[1-9]\d*$/.test(rawId) ? rawId : null;
  const endsAt = Number(info.draw_time) * 1000;
  if (endsAt > 0 && endsAt <= (Number(result.extra?.now) || Date.now())) return null;
  if (!id && !endsAt) return null;
  return { roomId: room.roomId, liveId: room.liveId, name: room.name, badge: '福袋',
    round: id ? String(id) : `draw-${endsAt}`, endsAt: endsAt || null,
    joined: readParticipation(info, result.data.user_condition), checkedAt: Date.now() };
}

async function readFollowRooms() {
  const tabs = await chrome.tabs.query({ url: `${DOUYIN_FOLLOW_URL}*` });
  const results = await Promise.all(tabs.filter((tab) => !tab.discarded &&
    /^\/follow\/?$/.test(getDouyinUrl(tab.url)?.pathname || '')).map((tab) =>
    chrome.tabs.sendMessage(tab.id, { type: 'FIND_LIVE_FORTUNE_ROOMS' }, { frameId: 0 }).catch(() => null)));
  const lists = results.filter((r) => r?.ok && Array.isArray(r.rooms));
  return lists.length ? lists.flatMap((r) => r.rooms) : null;
}

function activeFortune(room, now) {
  return room.endsAt ? room.endsAt > now : room.checkedAt + 5 * MINUTE_MS > now;
}

function badgeFortune(room, previous) {
  const now = Date.now();
  const same = previous?.round?.startsWith('badge-') && previous.endsAt > now && previous.badge === room.badge;
  return { roomId: room.roomId, liveId: room.liveId, name: room.name, badge: room.badge,
    fromFollow: !!room.fromFollow, checkedAt: now, round: same ? previous.round : `badge-${now}`,
    endsAt: same ? previous.endsAt : now + BADGE_TTL, joined: null };
}

async function scanFortuneBatch(reopen, pageLimit) {
  const [data, stored] = await Promise.all([
    chrome.storage.session.get([FORTUNE_SCAN_KEY, LAST_FORTUNE_KEY]), chrome.storage.local.get(LAST_FORTUNE_KEY),
  ]);
  const saved = data[FORTUNE_SCAN_KEY] || {};
  const sources = new Map([...LIVE_CATEGORIES, ...(saved.sections || [])]);
  const last = stored[LAST_FORTUNE_KEY] || data[LAST_FORTUNE_KEY];
  const previous = last?.result?.rooms || [];
  const now = Date.now();
  const rooms = new Map(previous.filter((r) => r.round && activeFortune(r, now)).map((r) => [r.roomId, r]));
  const recent = new Map((saved.recent || []).filter(([, time]) => time > now - 5 * MINUTE_MS));
  const categories = [];
  let cursor = saved.cursor || 0;
  let checked = 0;
  let failed = 0;
  let examined = 0;
  let interrupted = false;
  const checkedHere = new Set();

  async function checkRooms(candidates) {
    for (let i = 0; i < candidates.length; i += 3) {
      const group = candidates.slice(i, i + 3);
      const results = await Promise.allSettled(group.map(readRoomFortune));
      results.forEach((result, index) => {
        const room = group[index];
        const old = rooms.get(room.roomId);
        checkedHere.add(room.roomId);
        if (result.status === 'rejected') {
          failed++;
          if (old) rooms.set(room.roomId, { ...old, pending: true, joined: null });
        } else {
          checked++;
          recent.set(room.roomId, Date.now());
          if (result.value) { rooms.set(room.roomId, result.value); return; }
          if (old?.round?.startsWith('badge-') && !room.badge) {
            rooms.set(room.roomId, { ...old, pending: true });
          } else rooms.delete(room.roomId);
        }
        // Only a badge observed in this response can corroborate an unknown round.
        if (room.badge) rooms.set(room.roomId, badgeFortune(room, old));
      });
      if (results.every((r) => r.status === 'rejected')) return false;
    }
    return true;
  }

  // An expired draw may already have been replaced by a new one in the same stream.
  const recheck = previous.filter((r) => r.liveId && (r.endsAt > now || r.checkedAt > now - 5 * MINUTE_MS) &&
    (reopen || (r.endsAt && r.endsAt <= now) || r.checkedAt <= now - 15000));
  interrupted = !await checkRooms(recheck.map((r) => ({ roomId: r.roomId, liveId: r.liveId, name: r.name })));
  if (interrupted) {
    for (const room of recheck) if (!checkedHere.has(room.roomId) && rooms.has(room.roomId)) {
      rooms.set(room.roomId, { ...room, pending: true, joined: null });
    }
  }
  const restore = reopen && last && (rooms.size || (!last.result.failed && now - last.at < MINUTE_MS));
  if (!restore && !interrupted) {
    let batches = 0;
    let freshHits = false;
    while (examined < Math.min(pageLimit, sources.size) && batches < 2 && !freshHits) {
      const [id, category] = [...sources][cursor];
      cursor++;
      examined++;
      let candidates;
      try {
        const response = await fetchLivePage(`/categorynew/4_${id}`);
        const page = readCategoryRooms(await response.text());
        for (const [path, title] of page.sections) sources.set(path, title);
        candidates = page.rooms;
      } catch { failed++; batches++; continue; }
      finally { cursor %= sources.size; }
      categories.push(category);
      const fresh = candidates.filter((r) => !checkedHere.has(r.roomId) && (!recent.has(r.roomId) ||
        (r.badge && !rooms.has(r.roomId))));
      if (!fresh.length) continue;
      batches++;
      interrupted = !await checkRooms(fresh);
      freshHits = fresh.some((r) => rooms.has(r.roomId));
      if (interrupted) break;
    }
  }
  const follow = await readFollowRooms().catch(() => null);
  if (follow) {
    const listed = new Set(follow.map((r) => r.roomId));
    for (const [id, room] of rooms) if (room.fromFollow && !listed.has(id)) rooms.delete(id);
    for (const room of follow) {
      if (!VIDEO_ID_PATTERN.test(room.roomId)) continue;
      const old = rooms.get(room.roomId);
      if (!old || old.fromFollow) rooms.set(room.roomId, badgeFortune({ ...room, fromFollow: true }, old));
    }
  }

  const active = [...rooms.values()].filter((room) => activeFortune(room, Date.now()));
  const result = { rooms: active, categories, checked, failed, examined, interrupted, totalSources: sources.size,
    added: active.filter((room) => !previous.some((old) => old.roomId === room.roomId && old.round === room.round)).length };
  const activeKeys = new Set(active.map(markKey));
  const obsolete = previous.map(markKey).filter((key) => !activeKeys.has(key));
  await Promise.all([
    chrome.storage.session.set({ [FORTUNE_SCAN_KEY]: { recent: [...recent].slice(-500), cursor,
      sections: [...sources].slice(LIVE_CATEGORIES.length) } }),
    chrome.storage.local.set({ [LAST_FORTUNE_KEY]: { at: Date.now(), result } }),
    obsolete.length ? chrome.storage.local.remove(obsolete) : null,
  ]);
  if (!active.length && !checked && failed) {
    throw new Error(categories.length ? '本批查询未完成，请稍后再试' : '公开直播分区加载失败，请稍后再试');
  }
  return result;
}

const markKey = (room) => `douyinFortuneMark_${room.roomId}_${room.round}`;

async function withFortuneMarks(result) {
  const keys = result.rooms.map(markKey);
  const marks = keys.length ? await chrome.storage.local.get(keys) : {};
  return { ...result, rooms: result.rooms.map((room) => {
    return { ...room, manual: marks[markKey(room)] ?? null };
  }) };
}

async function markFortune(item) {
  const last = (await chrome.storage.local.get(LAST_FORTUNE_KEY))[LAST_FORTUNE_KEY];
  const room = last?.result.rooms.find((r) => r.roomId === item?.roomId && r.round === item.round && activeFortune(r, Date.now()));
  if (!room || typeof item.joined !== 'boolean') throw new Error('这轮福袋已更新，请刷新名单');
  await chrome.storage.local.set({ [markKey(room)]: item.joined });
}

function discoverLiveFortunes(reopen, limit) {
  const pages = Number.isInteger(limit) ? Math.max(1, limit) : Infinity;
  if (!fortuneRequest) fortuneRequest = scanFortuneBatch(reopen, pages).finally(() => { fortuneRequest = null; });
  return fortuneRequest.then(withFortuneMarks);
}

let fortuneSweep;

function sendSweepProgress() {
  chrome.runtime.sendMessage({ type: 'FORTUNE_SWEEP_PROGRESS', result: fortuneSweep.result }).catch(() => {});
}

async function scanPublicSections(sweep) {
  const categories = [];
  let examined = 0;
  let checked = 0;
  let failed = 0;
  let remaining;
  do {
    const batch = await discoverLiveFortunes(false, remaining);
    categories.push(...batch.categories);
    checked += batch.checked;
    failed += batch.failed;
    examined += batch.examined;
    remaining = batch.totalSources - examined;
    sweep.result = { ...batch, categories: [...categories], checked, failed, examined };
    sendSweepProgress();
    if (batch.interrupted || !batch.examined) break;
  } while (!sweep.stop && remaining > 0);
  return sweep.result;
}

function requestFortunes(reopen, sweep) {
  if (fortuneSweep) {
    sendSweepProgress();
    return fortuneSweep.task;
  }
  if (!sweep) return discoverLiveFortunes(reopen);
  fortuneSweep = { stop: false, result: null };
  fortuneSweep.task = scanPublicSections(fortuneSweep).finally(() => { fortuneSweep = null; });
  return fortuneSweep.task;
}
