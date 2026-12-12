const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const origin = 'https://www.douyin.com';
const popupUrl = 'chrome-extension://test/popup.html';
const flush = () => new Promise(setImmediate);

function event() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => Array.from(listeners, (fn) => fn(...args)),
  };
}

function load(file, globals) {
  const context = vm.createContext({ URL, console, AbortController, ...globals });
  const run = (name) => vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), context);
  context.importScripts = run;
  if (file !== 'background.js') run('shared.js');
  run(file);
  return (code) => vm.runInContext(code, context);
}

function command(listeners, message, sender = {}) {
  return new Promise((resolve) => listeners.emit(message, sender, resolve));
}

function createScanner({ switchWorks = true, keyboardWorks = false } = {}) {
  let now = 0;
  let id = 1;
  let current = '100';
  const timers = new Map();
  const stored = [];
  const actions = [];
  const card = { closest: () => null, dispatchEvent(event) {
    actions.push(event.type);
    if (keyboardWorks && event.type === 'keydown') current = String(Number(current) + 1);
  } };
  const listener = event();
  const run = load('content.js', {
    window: {}, KeyboardEvent: class { constructor(type) { this.type = type; } },
    performance: { now: () => now },
    setTimeout(fn, delay) { timers.set(id, { fn, at: now + delay }); return id++; },
    clearTimeout: (id) => timers.delete(id),
    document: { querySelectorAll(selector) {
      if (!selector.includes('next-arrow')) return [];
      return [{ closest: () => null, getClientRects: () => [1], getAttribute: () => null, click() {
        actions.push('click');
        if (switchWorks) current = String(Number(current) + 1);
      } }];
    } },
    feed: () => ({ vid: current, element: card }),
    chrome: { runtime: { onMessage: listener, async sendMessage(message) {
      if (message.type === 'STORE_MATCH') stored.push(message.item);
      return { ok: true };
    } } },
  });
  run(`getFeedPosition = feed;
    getPublishTime = () => '10分钟前';
    getVideoAllInfo = () => ({ ...feed(), publishTime: getPublishTime(), author: {}, description: {}, interactions: {} });`);
  return {
    send: (type, config) => command(listener, { type, config }),
    stored,
    actions,
    enableSwitch() { switchWorks = true; },
    changeVideo(vid) { current = vid; },
    async advance(ms) {
      await flush();
      const end = now + ms;
      while (true) {
        const next = Array.from(timers).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        const [id, task] = next;
        timers.delete(id);
        now = task.at;
        task.fn();
        await flush();
      }
      now = end;
    },
  };
}

test('active scan rechecks the current video and recalculates an existing wait', async () => {
  const scanner = createScanner();
  await scanner.send('START', { num: 5, unit: 'minute', delaySeconds: 30 });
  await scanner.advance(500);
  assert.equal(scanner.stored.length, 0);

  await scanner.send('UPDATE_CONFIG', { num: 20, unit: 'minute', delaySeconds: 1 });
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100']);
  await scanner.advance(499);
  assert.equal(scanner.stored.length, 1);
  await scanner.advance(1);
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100', '101']);
});

test('stopping and immediately restarting does not revive the old scan', async () => {
  const scanner = createScanner();
  const config = { num: 1, unit: 'hour', delaySeconds: 1 };
  await scanner.send('START', config);
  await scanner.advance(500);
  await scanner.send('STOP');
  await scanner.send('START', config);
  await scanner.advance(1000);
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100', '100', '101']);
});

test('a stalled feed retries without storing duplicates and resumes when navigation works', async () => {
  const scanner = createScanner({ switchWorks: false });
  await scanner.send('START', { num: 1, unit: 'hour', delaySeconds: 3 });
  await scanner.advance(8500);
  assert.equal((await scanner.send('STATUS')).status, '等待下一条，自动重试中');
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100']);
  scanner.enableSwitch();
  await scanner.advance(1500);
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100', '101']);
  assert.equal((await scanner.send('STATUS')).status, '匹配中');
});

test('when the visible arrow does nothing the keyboard can still advance the feed', async () => {
  const scanner = createScanner({ switchWorks: false, keyboardWorks: true });
  await scanner.send('START', { num: 20, unit: 'minute', delaySeconds: 3 });
  await scanner.advance(5500);
  assert.deepEqual(scanner.actions, ['click', 'keydown', 'keyup']);
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100', '101']);
});

test('position follows the visible card and recognizes a new detail ID on a reused element', () => {
  let vid = '101';
  const hidden = { getBoundingClientRect: () => ({ width: 0, height: 0 }) };
  const item = {};
  const active = {
    getBoundingClientRect: () => ({ width: 400, height: 600, top: 10, bottom: 610 }),
    getAttribute: () => null, closest: () => item,
    querySelector: () => ({ getAttribute: () => vid }),
  };
  const run = load('content.js', {
    window: { innerHeight: 800 },
    document: { querySelector: () => hidden, querySelectorAll: () => [hidden, active] },
    chrome: { runtime: { onMessage: event() } },
  });
  const position = run('getFeedPosition');
  const before = position();
  assert.equal(before.vid, '101');
  vid = '102';
  assert.equal(run('hasAdvanced')(before, position()), true);
});

test('a late slide change is collected during retry and stopping cancels all future navigation', async () => {
  const scanner = createScanner({ switchWorks: false });
  await scanner.send('START', { num: 20, unit: 'minute', delaySeconds: 3 });
  await scanner.advance(8250);
  scanner.changeVideo('110');
  await scanner.advance(250);
  assert.deepEqual(scanner.actions, ['click', 'keydown', 'keyup']);
  assert.deepEqual(scanner.stored.map(({ vid }) => vid), ['100', '110']);
  await scanner.advance(8500);
  assert.equal((await scanner.send('STATUS')).status, '等待下一条，自动重试中');
  await scanner.send('STOP');
  const actions = scanner.actions.slice();
  scanner.enableSwitch();
  await scanner.advance(60000);
  assert.deepEqual(scanner.actions, actions);
  assert.equal((await scanner.send('STATUS')).status, '已停止');
});

function createWorker({ initial = [], playbackTabs = [], getMedia = () => null, fetch, followTabs = [], connectNative,
  completedDownload } = {}) {
  const events = { messages: event(), headers: event() };
  const downloads = [];
  const createdTabs = [];
  const removedTabs = [];
  let subscriptions;
  const area = (state) => ({
    async get(defaults) { const snapshot = structuredClone({ ...defaults, ...state }); await flush(); return snapshot; },
    async set(values) { await flush(); Object.assign(state, structuredClone(values)); },
    async remove(keys) { for (const key of keys) delete state[key]; },
  });
  const local = { douyinPublish_matches: initial };
  const session = {};
  load('background.js', { setTimeout: queueMicrotask, fetch, AbortSignal, chrome: {
    runtime: { connectNative, onMessage: events.messages, async sendMessage() {}, getURL: () => popupUrl, getManifest: () => manifest },
    storage: { local: area(local), session: area(session) },
    webRequest: { onHeadersReceived: { addListener(fn, filter) {
      events.headers.addListener(fn);
      subscriptions = filter;
    } } },
    tabs: {
      async query(filter) {
        if (filter.url === `${origin}/follow*`) return followTabs;
        if (filter.url.startsWith(origin + '/video/')) return playbackTabs.filter(tab => tab.url?.startsWith(filter.url.slice(0, -1)));
        assert.equal(filter.url, `${origin}/*`);
        return playbackTabs;
      },
      async sendMessage(id, message) { return getMedia(id, message); },
      async create(options) { createdTabs.push(options); return { id: 50 }; },
      async remove(id) { removedTabs.push(id); },
    },
    downloads: { onChanged: event(), onErased: event(), async search() { return [completedDownload]; },
      async download(args) { downloads.push(args); return downloads.length; } },
  } });
  return {
    store: (item) => command(events.messages, { type: 'STORE_MATCH', item }, { url: `${origin}/`, frameId: 0 }),
    popup: (type, item) => command(events.messages, { type, item }, { url: popupUrl }),
    detail: (vid, id) => command(events.messages, { type: 'SEND_DETAIL_TO_TIKTOK', item: { vid } },
      { url: origin + '/video/' + vid, frameId: 0, tab: { id, url: origin + '/video/' + vid } }),
    openFortunes: () => command(events.messages, { type: 'DISCOVER_LIVE_FORTUNES', reopen: true }, { url: popupUrl }),
    sweep: () => command(events.messages, { type: 'DISCOVER_LIVE_FORTUNES', sweep: true }, { url: popupUrl }),
    records: () => local.douyinPublish_matches,
    observe: (details) => events.headers.emit({
      tabId: 4, initiator: origin, statusCode: 206, responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }], ...details,
    }),
    downloads, subscriptions, session, createdTabs, removedTabs,
  };
}

test('overlapping writes preserve all videos and backfill legacy records in place', async () => {
  const worker = createWorker({ initial: [{ id: 'legacy', url: `${origin}/?modal_id=100`, timestamp: 1 }] });
  await Promise.all([
    worker.store({ vid: '100', authorUrl: `${origin}/user/author` }),
    worker.store({ vid: '101' }),
    worker.store({ vid: '102' }),
    worker.store({ vid: '101', minutesAgo: 1 }),
  ]);
  assert.deepEqual(worker.records().map((item) => item.id || item.vid), ['legacy', '101', '102']);
  assert.equal(worker.records()[0].authorUrl, `${origin}/user/author`);
  await Promise.all([worker.popup('REMOVE_MATCH', { vid: '100' }), worker.store({ vid: '103' })]);
  assert.deepEqual(worker.records().map((item) => item.vid), ['101', '102', '103']);
  await Promise.all([worker.popup('CLEAR_MATCHES'), worker.store({ vid: '104' })]);
  assert.deepEqual(worker.records().map((item) => item.vid), ['104']);
});

test('both TikTok buttons forward only the verified file for the selected post to the connector', async () => {
  const vid = '7123456789012345678';
  const url = 'blob:' + origin + '/2a478323-1913-4bcd-90be-e4abd0c7fa0a';
  let file = { vid, url, width: 1440, height: 2560, size: 8192 };
  let protocol = 2;
  let acknowledgedSize = file.size;
  const requests = [];
  const jobs = [];
  const filename = 'FreshDouyin/' + vid + '.mp4';
  const worker = createWorker({
    completedDownload: { filename, state: 'complete', fileSize: file.size },
    connectNative() {
      const onMessage = event();
      return { onMessage, onDisconnect: event(), disconnect() {}, postMessage(message) {
        if (message.op === 'send') jobs.push(message);
        queueMicrotask(() => onMessage.emit(message.op === 'ping' ? { protocol } :
          { accepted: true, size: acknowledgedSize }));
      } };
    },
    getMedia(tab, message) {
      requests.push([tab, message.type]);
      if (message.type === 'PREPARE_STUDIO_FILE') {
        assert.equal(message.vid, vid);
        return file;
      }
      return { ok: true };
    },
  });
  worker.observe({ url: 'https://cdn.douyinvod.com/preview.mp4?vid=' + vid });
  for (const result of [await worker.popup('SEND_TO_TIKTOK', { vid }), await worker.detail(vid, 5)]) {
    assert.deepEqual([result.ok, result.width, result.height], [true, 1440, 2560]);
  }
  assert.deepEqual(requests, [[50, 'STATUS'], [50, 'PREPARE_STUDIO_FILE'], [50, 'RELEASE_STUDIO_FILE'],
    [5, 'PREPARE_STUDIO_FILE'], [5, 'RELEASE_STUDIO_FILE']]);
  assert.deepEqual(worker.downloads.map(entry => entry.url), [url, url]);
  assert.deepEqual(jobs.map(job => [job.vid, job.path, job.size]), [[vid, filename, '8192'], [vid, filename, '8192']]);
  file = { error: '无法确认最高分辨率' };
  assert.equal((await worker.popup('SEND_TO_TIKTOK', { vid })).ok, false);
  assert.equal(jobs.length, 2);
  assert.equal(worker.downloads.length, 2);
  assert.deepEqual(worker.removedTabs, [50, 50]);
  file = { vid, url, width: 1440, height: 2560, size: 8192 };
  acknowledgedSize = 4096;
  assert.match((await worker.detail(vid, 5)).error, /未确认完整接收/);
  protocol = 1;
  assert.match((await worker.detail(vid, 5)).error, /更新本机/);
  assert.equal(jobs.length, 3);
});

test('downloads use a resource with the exact video ID and reject unrelated requests', async () => {
  const worker = createWorker({ playbackTabs: [{ id: 1 }, { id: 2 }], getMedia(id) {
    return id === 1 ? { vid: '200', urls: ['https://cdn.douyinvod.com/wrong.mp4'] }
      : { vid: '201', urls: ['https://invalid.example/untrusted.mp4', 'https://cdn.douyinvod.com/right.mp4'] };
  } });
  assert.deepEqual([...worker.subscriptions.urls], [`${origin}/*`, 'https://*.douyinvod.com/*']);
  worker.observe({ url: 'https://cdn.douyinvod.com/file.mp4?vid=202', initiator: 'https://unrelated.invalid' });
  worker.observe({ url: 'https://cdn.douyinvod.com/file.mp4?vid=203&br=200' });
  worker.observe({ url: 'https://cdn.douyinvod.com/file.mp4?vid=203&br=100' });
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { url: `${origin}/` })).ok, false);
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { vid: '202' })).ok, false);
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { vid: '201' })).ok, true);
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { vid: '203' })).ok, true);
  assert.deepEqual(worker.downloads.map(({ url }) => url), [
    'https://cdn.douyinvod.com/right.mp4', 'https://cdn.douyinvod.com/file.mp4?vid=203&br=200',
  ]);
  assert.equal(worker.session.douyinPublish_media.length, 1);
});

test('download opens only the original video if existing tabs cannot supply a source', async () => {
  let probes = 0;
  const worker = createWorker({ getMedia(id, { vid }) {
    if (id === 50 && ++probes === 2) return { vid, urls: ['https://v26-web.douyinvod.com/exact'] };
    return null;
  } });
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { vid: '302' })).ok, true);
  assert.deepEqual(worker.createdTabs.map(({ url, active }) => [url, active]), [[`${origin}/video/302`, false]]);
  assert.deepEqual(worker.removedTabs, [50]);
  assert.equal(worker.downloads[0].url, 'https://v26-web.douyinvod.com/exact');
});

test('media cache expires old sources and limits the number of remaining entries', async () => {
  const worker = createWorker();
  const source = (vid, observedAt) => ({ vid, observedAt, bitrate: 1, url: 'https://cdn.douyinvod.com/file.mp4' });
  worker.session.douyinPublish_media = [source('6000', Date.now() - 31 * 60_000)];
  assert.equal((await worker.popup('DOWNLOAD_MATCH', { vid: '6000' })).ok, false);
  worker.session.douyinPublish_media = Array.from({ length: 200 }, (_, index) => source(String(index + 1), Date.now()));
  worker.observe({ url: 'https://cdn.douyinvod.com/next.mp4?vid=6010' });
  await worker.popup('DOWNLOAD_MATCH', { vid: '6010' });
  assert.equal(worker.session.douyinPublish_media.length, 200);
  assert.equal(worker.session.douyinPublish_media[0].vid, '2');
});

test('original video resolves the visible player while ignoring hidden video elements', () => {
  const source = 'https://v26-web.douyinvod.com/exact';
  const run = load('content.js', {
    location: { href: `${origin}/video/302`, pathname: '/video/302' },
    CustomEvent,
    document: {
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      querySelector: () => null,
      querySelectorAll: () => [
        { getBoundingClientRect: () => ({ width: 0, height: 0 }) },
        { getBoundingClientRect: () => ({ width: 100, height: 100 }), querySelectorAll: () => [{ src: source }] },
      ],
    },
    chrome: { runtime: { onMessage: event() } },
  });
  assert.equal(run('getCurrentMedia')('302').urls[0], source);
  assert.equal(run('getCurrentMedia')('303'), null);
});

test('detail page matches its video ID even with a separate live preload player', () => {
  let detailId = '302';
  const box = () => ({ width: 640, height: 360 });
  const preload = { getBoundingClientRect: box, closest: sel => sel.includes('LivePlayer') ? {} : null };
  const detail = {
    getBoundingClientRect: box,
    closest: sel => sel.includes('player-container') ? { className: 'player video_' + detailId } : null,
    currentSrc: 'https://v26-web.douyinvod.com/correct.mp4',
    querySelectorAll: () => [],
  };
  const run = load('content.js', {
    location: { href: origin + '/video/302', pathname: '/video/302' }, CustomEvent,
    document: { querySelector: () => null, querySelectorAll: () => [preload, detail],
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
    chrome: { runtime: { onMessage: event() } }
  });
  assert.equal(run('getCurrentMedia')('302').urls[0], detail.currentSrc);
  detailId = '999';
  assert.equal(run('getCurrentMedia')('302'), null);
});

test('blob playback uses the response for the exact original video, without issuing a new request', async () => {
  const source = 'https://v26-web.douyinvod.com/complete.mp4';
  const location = { origin, href: `${origin}/video/302`, pathname: '/video/302' };
  const document = new EventTarget();
  document.querySelector = () => null;
  document.querySelectorAll = () => [{
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
    currentSrc: 'blob:https://www.douyin.com/player',
    querySelectorAll: () => [],
  }];
  const makeDetail = (vid) => ({ aweme_detail: { aweme_id: vid, video: { play_addr: { url_list: [source] } } } });
  class FakeXHR extends EventTarget {
    open() {}
    send() { this.dispatchEvent(new Event('load')); }
    status = 200;
    responseType = 'json';
    response = makeDetail('302');
  }
  let requests = 0;
  const response = { ok: true, clone: () => ({ json: async () => makeDetail('999') }) };
  const window = { async fetch() { requests++; return response; } };
  load('player-media.js', { document, CustomEvent, location, window, XMLHttpRequest: FakeXHR });
  const run = load('content.js', { document, CustomEvent, location, chrome: { runtime: { onMessage: event() } } });
  const getCurrentMedia = run('getCurrentMedia');
  const path = '/aweme/v1/web/aweme/detail/?aweme_id=';
  assert.equal(await window.fetch(`${path}302`), response);
  await flush();
  assert.equal(getCurrentMedia('302'), null);
  const xhr = new FakeXHR();
  xhr.open('GET', `${path}999`);
  xhr.send();
  assert.equal(getCurrentMedia('302'), null);
  xhr.open('GET', `${path}302`);
  xhr.send();
  assert.equal(getCurrentMedia('302').urls[0], source);
  assert.equal(getCurrentMedia('999'), null);
  assert.equal(requests, 1);
});

test('download feedback only completes after the browser confirms completion', async () => {
  const onChanged = event();
  const onErased = event();
  let item = { state: 'in_progress' };
  const run = load('popup.js', {
    document: { addEventListener() {} },
    chrome: { downloads: { onChanged, onErased, async search() { return [item]; } } },
  });
  const waitForDownload = run('waitForDownload');
  let complete = false;
  const transfer = waitForDownload(1).then(() => { complete = true; });
  await flush();
  assert.equal(complete, false);
  item = { state: 'complete', mime: 'video/mp4' };
  onChanged.emit({ id: 1, state: { current: 'complete' } });
  await transfer;
  assert.equal(complete, true);
  item = { state: 'interrupted', error: 'NETWORK_FAILED' };
  await assert.rejects(waitForDownload(2), /NETWORK_FAILED/);
});

test('cross-year dates and previous records sort by the estimated publication time', () => {
  const run = load('popup.js', { document: { addEventListener() {} } });
  const now = new Date(2026, 0, 2, 12).getTime();
  assert.equal(run('parsePublishedAt')('12月31日', now), new Date(2025, 11, 31).getTime());
  assert.equal(run('parsePublishedAt')('2026年2月30日', now), null);
  const matches = [
    { id: 'older', minutesAgo: 25, matchedAt: now },
    { id: 'newer', minutesAgo: 5, matchedAt: now - 15 * 60_000 },
    { id: 'legacy-december', publishTime: '12月31日', minutesAgo: -5000, matchedAt: now },
  ];
  assert.deepEqual(Array.from(run('sortItems')(matches, 'time-asc'), ({ id }) => id), [
    'newer', 'older', 'legacy-december',
  ]);
});

test('reopening the popup preserves the exact delay and the selected unit', () => {
  const fields = Object.fromEntries(['numInput', 'unitSelect', 'delayInput', 'delayUnitSelect'].map((id) => [id, {}]));
  const run = load('popup.js', { document: { addEventListener() {}, getElementById: (id) => fields[id] } });
  run('restoreSettings')({ num: 20, unit: 'minute', delaySeconds: 90, delayUnit: 'second' });
  assert.equal(fields.delayUnitSelect.value, 'second');
  assert.equal(fields.delayInput.value, 90);
});

test('fortune discovery reads the official badge in the followed live list', async () => {
  const liveOrigin = 'https://live.douyin.com';
  function room(href, labels, width = 20) {
    return { href, querySelectorAll(selector) {
      assert.equal(selector, 'img + span');
      return labels.map((textContent) => ({
        textContent,
        getBoundingClientRect: () => ({ width, height: 10 }),
        parentElement: { previousElementSibling: { innerText: '主播' } },
      }));
    } };
  }

  const listener = event();
  let cards = [
    room(`${liveOrigin}/123?room_id=456`, ['福袋']),
    room(`${liveOrigin}/123/`, ['福袋']),
    room(`${liveOrigin}/234`, ['超级福袋']),
    room(`${liveOrigin}/345`, ['标题提到福袋']),
    room(`${liveOrigin}/456`, ['福袋'], 0),
    room(`${liveOrigin}/categorynew/7`, ['福袋']),
    room('https://live.douyin.com.example/567', ['福袋']),
  ];
  const location = { href: `${origin}/follow?from_nav=1` };
  load('content.js', {
    location,
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: { querySelectorAll(selector) {
      assert.equal(selector, 'div + ul');
      return cards ? [{
        previousElementSibling: { textContent: `正在直播(${cards.length})` },
        querySelectorAll(selector) {
          assert.equal(selector, ':scope > li > a[href]');
          return cards;
        },
      }] : [];
    } },
    chrome: { runtime: { onMessage: listener } },
  });

  const find = () => command(listener, { type: 'FIND_LIVE_FORTUNE_ROOMS' });
  const result = await find();
  assert.equal(result.ok, true);
  assert.deepEqual(structuredClone(result.rooms), [
    { roomId: '123', name: '主播', badge: '福袋' },
    { roomId: '234', name: '主播', badge: '超级福袋' },
  ]);
  cards = [];
  assert.deepEqual(structuredClone(await find()), { ok: true, rooms: [] });
  cards = null;
  assert.match((await find()).error, /暂未读到开播列表/);
  location.href = `${origin}/recommend`;
  assert.match((await find()).error, /请打开抖音关注页/);
});

test('fortune dialog replaces the previous batch and distinguishes errors from no matches', async () => {
  const button = {};
  const status = {};
  const items = [];
  const list = { replaceChildren() { items.length = 0; }, append(item) { items.push(item); } };
  const fields = { nextFortuneBtn: button, sweepFortuneBtn: {}, fortuneStatus: status, fortuneRooms: list };
  let result = { ok: true, checked: 2, categories: ['聊天'], rooms: [{ roomId: '123', name: '<主播>', badge: '福袋' }] };
  const run = load('popup.js', {
    clearTimeout() {}, setTimeout() {},
    document: {
      addEventListener() {},
      getElementById: (id) => fields[id],
      createElement: () => ({ append(child, action) { this.child = child; this.action = action; } }),
    },
    chrome: { runtime: {
      async sendMessage(message) {
        assert.equal(message.type, 'DISCOVER_LIVE_FORTUNES');
        return result;
      },
    } },
  });

  await run('discoverFortuneRooms()');
  assert.match(status.textContent, /已查 2 间，名单中有 1 间/);
  assert.equal(list.hidden, false);
  assert.equal(items[0].child.href, 'https://live.douyin.com/123');
  assert.equal(items[0].child.textContent, '<主播> · 福袋');

  result = { ok: true, checked: 3, categories: ['生活'], rooms: [], failed: 1 };
  await run('discoverFortuneRooms()');
  assert.match(status.textContent, /生活 · 已查 3 间，名单中有 0 间，1 项查询失败/);
  assert.equal(list.hidden, true);
  assert.equal(items.length, 0);
  assert.equal(button.disabled, false);
  result = { ok: false, error: '分区加载失败' };
  await run('discoverFortuneRooms()');
  assert.equal(status.textContent, '分区加载失败');
});

function categoryResponse(entries, categoryData = []) {
  const data = entries.map(([web_rid, liveId, tag_name = '']) => ({
    web_rid, tag_name, room: { id_str: liveId, owner: { nickname: web_rid }, title: '福袋' },
  }));
  const record = 'f:' + JSON.stringify(['$', '$L14', null, { roomsData: { data }, categoryData }]) + '\n';
  const html = `<script nonce="x">self.__pace_f.push(${JSON.stringify([1, record])})</script>`;
  return { ok: true, text: async () => html };
}

test('concurrent discoveries share one batch, rotate public categories and skip recent rooms with no tabs open', async () => {
  const checked = [];
  const worker = createWorker({ async fetch(value) {
    const url = new URL(value);
    if (url.pathname.endsWith('4_101')) return categoryResponse([['11', '101'], ['12', '102'], ['12', '102'], ['13', '103']]);
    if (url.pathname.endsWith('4_107')) return categoryResponse([['11', '101'], ['14', '104', '超级福袋']]);
    const id = url.searchParams.get('room_id');
    checked.push(id);
    const now = Math.floor(Date.now() / 1000);
    const info = ['103', '104'].includes(id) ? {} :
      { lottery_info: { lottery_id: 1, draw_time: now + (id === '101' ? 180 : -1) } };
    return { ok: true, json: async () => ({ status_code: 0, data: info, extra: { now: now * 1000 } }) };
  } });
  const find = () => worker.popup('DISCOVER_LIVE_FORTUNES');
  const [first, same] = await Promise.all([find(), find()]);
  assert.deepEqual(first, same);
  assert.deepEqual(Array.from(first.rooms, (r) => r.roomId), ['11']);
  assert.equal(first.checked, 3);
  const second = await find();
  assert.deepEqual(Array.from(second.rooms, (r) => r.badge), ['福袋', '超级福袋']);
  assert.equal(second.checked, 1);
  const reopened = await worker.openFortunes();
  assert.deepEqual(Array.from(reopened.rooms, (r) => r.roomId), ['11', '14']);
  assert.deepEqual(checked, ['101', '102', '103', '104', '101', '104']);
  assert.equal(worker.createdTabs.length, 0);
});

test('unavailable public rooms are reported and the rest of an unavailable batch is skipped', async () => {
  let lookups = 0;
  const worker = createWorker({ async fetch(value) {
    if (value.includes('categorynew')) return categoryResponse([['1', '11'], ['2', '22'], ['3', '33'], ['4', '44']]);
    lookups++;
    return { ok: false, status: 429 };
  } });
  const result = await worker.popup('DISCOVER_LIVE_FORTUNES');
  assert.equal(result.ok, false);
  assert.match(result.error, /未完成/);
  assert.equal(lookups, 3);
});

test('next batch can pass two already checked categories to find a new room', async () => {
  const pages = [];
  const worker = createWorker({ async fetch(value) {
    if (!value.includes('categorynew')) return { ok: true, json: async () => ({ status_code: 0, data: {} }) };
    const category = new URL(value).pathname.split('_').pop();
    pages.push(category);
    const id = category === '102' ? '222' : '111';
    return categoryResponse([[id, id, '福袋']]);
  } });
  await worker.openFortunes();
  const result = await worker.popup('DISCOVER_LIVE_FORTUNES');
  assert.deepEqual(Array.from(result.rooms, (r) => r.roomId), ['111', '222']);
  assert.deepEqual(pages, ['101', '107', '103', '102']);
});

test('reopening an empty batch keeps its status until the user requests the next batch', async () => {
  const pages = [];
  const worker = createWorker({ async fetch(value) {
    const url = new URL(value);
    if (!url.pathname.includes('categorynew')) return { ok: true, json: async () => ({ status_code: 0, data: {} }) };
    const id = url.pathname.split('_').pop();
    pages.push(id);
    return categoryResponse([[id, id]]);
  } });
  const first = await worker.openFortunes();
  assert.equal(first.checked, 2);
  assert.equal(first.rooms.length, 0);
  await worker.openFortunes();
  assert.deepEqual(pages, ['101', '107']);
  await worker.popup('DISCOVER_LIVE_FORTUNES');
  assert.deepEqual(pages, ['101', '107', '103', '102']);
});

test('an open follow tab retains the same active badge when public lookup fails', async () => {
  const worker = createWorker({
    followTabs: [{ id: 2, url: `${origin}/follow` }],
    async fetch() { return { ok: false, status: 503 }; },
    getMedia() { return { ok: true, rooms: [{ roomId: '333', name: '主播', badge: '超级福袋' }] }; },
  });
  const first = await worker.popup('DISCOVER_LIVE_FORTUNES');
  assert.equal(first.rooms[0].fromFollow, true);
  assert.equal(first.failed, 2);
  const next = await worker.popup('DISCOVER_LIVE_FORTUNES');
  assert.equal(next.ok, true);
  assert.equal(next.rooms.length, 1);
  assert.equal(next.added, 0);
});

test('marks belong to one draw; account confirmation takes precedence and an ended draw disappears', async () => {
  let draw = '7713958263833905947';
  let user = null;
  const worker = createWorker({ async fetch(value, options) {
    assert.equal(options.method || 'GET', 'GET');
    if (value.includes('categorynew')) return categoryResponse([['33', '333']]);
    assert.equal(options.credentials, 'include');
    const info = draw ? { lottery_id_str: draw, conditions: [{ type: 3 }, { type: 6 }],
      draw_time: Math.floor(Date.now() / 1000) + 120 } : null;
    return { ok: true, json: async () => ({ status_code: 0, data: { lottery_info: info, user_condition: user } }) };
  } });
  const first = (await worker.openFortunes()).rooms[0];
  assert.equal(first.joined, null);
  assert.equal((await worker.popup('MARK_FORTUNE', { ...first, joined: true })).ok, true);
  assert.equal((await worker.openFortunes()).rooms[0].manual, true);
  user = { has_activated: true, has_command: false };
  assert.equal((await worker.openFortunes()).rooms[0].joined, false);
  user.has_command = true;
  assert.equal((await worker.openFortunes()).rooms[0].joined, true);
  draw = '7713958263833905948';
  user = null;
  const next = (await worker.openFortunes()).rooms[0];
  assert.equal(next.round, draw);
  assert.equal(next.joined, null);
  assert.equal(next.manual, null);
  assert.equal((await worker.popup('MARK_FORTUNE', { ...first, joined: true })).ok, false);
  draw = null;
  assert.equal((await worker.openFortunes()).rooms.length, 0);
});

test('read errors keep a known draw pending until it can be rechecked', async () => {
  let broken = false;
  const worker = createWorker({ async fetch(url) {
    if (url.includes('categorynew')) return categoryResponse([['44', '444']]);
    if (broken) throw new Error('timeout');
    return { ok: true, json: async () => ({ status_code: 0, data: {
      lottery_info: { lottery_id: 84, conditions: [{ type: 9 }] }, user_condition: { has_shared: true },
    } }) };
  } });
  assert.equal((await worker.openFortunes()).rooms[0].joined, true);
  broken = true;
  const result = await worker.openFortunes();
  assert.equal(result.rooms[0].round, '84');
  assert.equal(result.rooms[0].pending, true);
  assert.equal(result.rooms[0].joined, null);
  broken = false;
  assert.equal((await worker.openFortunes()).rooms[0].joined, true);
});

test('a background sweep covers each public section and discovered subsection, retaining all hits', async () => {
  const pages = [];
  const worker = createWorker({ async fetch(url) {
    if (!url.includes('categorynew')) return { ok: true, json: async () => ({ status_code: 0, data: {} }) };
    const path = new URL(url).pathname;
    pages.push(path);
    const id = path.split('_').pop();
    const game = { partition: { type: 4, id_str: '103' }, sub_partition: [
      { partition: { type: 1, id_str: '999', title: '子分区' } },
    ] };
    return categoryResponse([[id, id, '福袋']], [game]);
  } });
  const result = await worker.sweep();
  assert.equal(result.rooms.length, 9);
  assert.equal(result.examined, 9);
  assert.equal(new Set(pages).size, 9);
  assert.equal(pages.at(-1), '/categorynew/4_103_1_999');
});
