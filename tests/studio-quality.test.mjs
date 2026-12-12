import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { rankDouyinSources } from '../studio-media/media.js';
import { downloadDouyinMp4, inspectStudioFile, measureUnlabeledRenditions } from '../studio-media/download.js';
import { openHost, compileTestHost } from './studio-host-fixture.mjs';

const cdn = 'https://v3.douyinvod.com/';
const rendition = (width, height, names, bitrate) => ({
    bit_rate: bitrate, play_addr: { width, height, url_list: names.map(name => cdn + name) },
});

// Opt in with FRESHDOUYIN_EDGE_TEST=1 and Playwright on Node's module path.
test('unpacked Edge extension prepares a verified Studio file from the matching detail page', {
    skip: !process.env.FRESHDOUYIN_EDGE_TEST, timeout: 60000,
}, async t => {
    const { chromium } = createRequire(import.meta.url)('playwright');
    const root = fileURLToPath(new URL('../', import.meta.url)).replace(/[\\/]$/, '');
    const downloads = await mkdtemp(join(tmpdir(), 'freshdouyin-quality-'));
    const context = await chromium.launchPersistentContext('', { channel: 'msedge', headless: true, timeout: 18000,
        downloadsPath: downloads, args: ['--disable-extensions-except=' + root, '--load-extension=' + root] });
    try {
        const vid = '1234567890123456789';
        const endpoint = 'https://www.douyin.com/video/' + vid;
        const low = encode('720x1280', true);
        const high = encode('1440x2560', true);
        const seen = [];
        let smartPlayer = false;
        let switchWorks = true;
        const smartPage = () => `<meta charset="utf-8"><div data-e2e="player-container" class="video_${vid}"><div class="xgplayer">
            <video preload="auto" src="${cdn}smart.mp4"></video>
            <div class="xgplayer-playclarity-setting"><div class="gear"><button class="btn">智能</button></div></div>
            </div></div><script>
            const gear = document.querySelector('.gear'), button = gear.querySelector('.btn');
            button.onclick = () => {
                if (gear.querySelector('.virtual')) return;
                const list = document.createElement('div'); list.className = 'virtual'; gear.append(list);
                for (const label of ['标清 540P','高清 1080P','智能']) {
                    const option = document.createElement('div'); option.textContent = label; list.append(option);
                    option.onclick = () => {
                        button.textContent = label;
                        if (${switchWorks} && label === '高清 1080P') {
                            setTimeout(() => { document.querySelector('video').src = '${cdn}smart-high.mp4'; }, 150);
                        }
                    };
                }
            };
            </script>`;
        let ladder = { bit_rate: [rendition(720, 1280, ['preview.mp4'], 9000000),
            rendition(1440, 2560, ['wrong.mp4', 'highest.mp4'], 2000000)] };
        await context.route(/^https?:\/\//, async route => {
            const url = new URL(route.request().url());
            if (url.href === 'https://www.douyin.com/') return route.fulfill({ contentType: 'text/html', body: '<main>Feed</main>' });
            if (url.href === endpoint) return route.fulfill({ contentType: 'text/html',
                body: smartPlayer ? smartPage() : '<div data-e2e="player-container" class="video_' + vid + '"><video></video></div>' });
            if (url.pathname.endsWith('/aweme/detail/')) {
                assert.equal(url.searchParams.get('aweme_id'), vid);
                return route.fulfill({ json: { aweme_detail: { aweme_id: vid, video: ladder } } });
            }
            if (url.href.startsWith(cdn)) {
                seen.push(url.pathname);
                if (url.pathname === '/master.mpd') return route.fulfill({ contentType: 'application/dash+xml',
                    headers: { 'Access-Control-Allow-Origin': '*' }, body: '<MPD><Period><AdaptationSet mimeType="video/mp4">' +
                        '<Representation id="high" width="1440" height="2560"><BaseURL>video.m4v</BaseURL>' +
                        '</Representation></AdaptationSet></Period></MPD>' });
                return route.fulfill({ contentType: 'video/mp4', headers: { 'Access-Control-Allow-Origin': '*' },
                    body: url.pathname === '/video.m4v' ? encode('1440x2560', false) :
                        url.pathname === '/smart-high.mp4' ? smartHigh : url.pathname === '/highest.mp4' ? high : low });
            }
            return route.abort();
        });
        const page = await context.newPage();
        await page.goto('https://www.douyin.com/');
        await page.waitForSelector('aside button', { state: 'attached' });
        const send = page.getByRole('button', { name: '传到 TikTok' });
        assert.equal(await send.isVisible(), false);
        await page.evaluate(url => history.pushState({}, '', url), endpoint);
        await send.waitFor();
        await page.goBack();
        await send.waitFor({ state: 'hidden' });
        await page.goto(endpoint);
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 12000 });
        const result = await worker.evaluate(async ({ vid, endpoint }) => {
            const [tab] = await chrome.tabs.query({ url: endpoint });
            return chrome.tabs.sendMessage(tab.id, { type: 'PREPARE_STUDIO_FILE', vid }, { frameId: 0 });
        }, { vid, endpoint });
        assert.equal(result.error, undefined);
        assert.equal(result.vid, vid);
        assert.deepEqual([result.width, result.height], [1440, 2560]);
        const bytes = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), result.url);
        assert.deepEqual(Buffer.from(bytes), high);
        assert.deepEqual(seen, ['/wrong.mp4', '/highest.mp4']);
        const browserSession = await context.newCDPSession(page);
        await browserSession.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
        const staged = await worker.evaluate(vid => stageStudioVideo({ vid }), vid);
        assert.deepEqual([staged.width, staged.height, staged.fileSize], [1440, 2560, high.length]);
        const savedName = relative(downloads, staged.filename);
        assert.ok(savedName && !savedName.startsWith('..') && !isAbsolute(savedName));
        assert.deepEqual(await readFile(staged.filename), high);
        if (process.platform === 'win32') await t.test('Chrome upload input receives the original Edge MP4 via the Windows connector',
            () => verifyChromeInput(chromium, downloads, vid, staged, high));
        ladder = { bit_rate: [rendition(720, 1280, ['preview.mp4'], 9000000)], dash: cdn + 'master.mpd' };
        await page.reload();
        const streamed = await worker.evaluate(vid => stageStudioVideo({ vid }), vid);
        assert.deepEqual([streamed.width, streamed.height], [1440, 2560]);
        const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', streamed.filename])).streams;
        assert.deepEqual(tracks.map(track => track.codec_name), ['h264', 'aac']);
        const smartHigh = encode('1080x1920', true);
        smartPlayer = true;
        ladder = { play_addr: { width: 720, height: 1280, url_list: [cdn + 'smart.mp4'] } };
        await t.test('first send from Smart opens lazy choices and stages the real 1080p track with sound', async () => {
            await page.reload();
            await page.waitForFunction(() => document.querySelector('video').videoWidth === 720);
            assert.equal(await page.locator('.gear .btn').innerText(), '智能');
            const result = await worker.evaluate(vid => stageStudioVideo({ vid }), vid);
            assert.deepEqual([result.width, result.height], [1080, 1920]);
            assert.deepEqual(await readFile(result.filename), smartHigh);
            const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', result.filename])).streams;
            assert.deepEqual(tracks.map(track => track.codec_name), ['h264', 'aac']);
        });
        await t.test('a changed menu label without a higher-resolution stream cannot stage a preview', async () => {
            switchWorks = false;
            await page.reload();
            await assert.rejects(worker.evaluate(vid => stageStudioVideo({ vid }), vid), /1080p/);
        });
    } finally {
        await context.close();
        await rm(downloads, { recursive: true, force: true });
    }
});

async function verifyChromeInput(chromium, directory, vid, staged, original) {
    const exe = await compileTestHost(directory);
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const edge = openHost(exe, 'edge');
    const receiver = openHost(exe, 'chrome');
    const caption = '高清样片 #画质验收';
    try {
        edge.send({ op: 'ping' });
        assert.equal((await edge.read()).protocol, 2);
        edge.send({ op: 'send', vid, path: staged.filename, size: String(original.length), blobId: staged.blobId, caption });
        let ticket;
        for (let i = 0; i < 100 && !ticket; i++) {
            [ticket] = (await readdir(join(directory, 'jobs'))).filter(name => name.endsWith('.json'));
            if (!ticket) await delay(30);
        }
        assert.ok(ticket, 'connector must accept the Edge download');
        const page = await browser.newPage({ serviceWorkers: 'block' });
        // Relay the native messages to the isolated host, without registering a host or opening a live upload page.
        await page.exposeFunction('nativeMessage', async message => {
            receiver.send(message);
            return receiver.read();
        });
        await page.addInitScript(() => {
            window.chrome.runtime = { connect() {
                const listeners = new Set();
                return { onMessage: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
                    onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {},
                    async postMessage(message) {
                        const reply = await window.nativeMessage(message);
                        for (const fn of listeners) fn(reply);
                    } };
            } };
        });
        const url = 'https://www.tiktok.com/tiktokstudio/upload';
        await page.route('**/*', route => route.request().url() === url ? route.fulfill({ contentType: 'text/html',
            body: '<meta charset="utf-8"><input type="file" accept="video/mp4"><textarea aria-label="caption" hidden></textarea>' +
                '<script>document.querySelector("input").onchange = () => document.querySelector("textarea").hidden = false</script>' }) : route.abort());
        await page.goto(url + '#freshdouyin=' + ticket.slice(0, -5));
        await page.addScriptTag({ path: fileURLToPath(new URL('../chrome-receiver/studio.js', import.meta.url)) });
        await page.getByText(/描述和标签已填好/).waitFor({ timeout: 10000 });
        assert.equal(await page.locator('textarea').inputValue(), caption);
        const file = await page.locator('input').evaluate(async input => {
            const [item] = input.files;
            return { name: item.name, bytes: Array.from(new Uint8Array(await item.arrayBuffer())) };
        });
        assert.equal(file.name, vid + '.mp4');
        const bytes = Buffer.from(file.bytes);
        assert.deepEqual(bytes, original);
        const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'], bytes)).streams;
        assert.deepEqual([tracks[0].width, tracks[0].height, tracks[1].codec_name], [1440, 2560, 'aac']);
        assert.deepEqual(await edge.read(), { accepted: true, size: original.length });
    } finally {
        await browser.close();
        for (const host of [edge, receiver]) if (host.child.exitCode === null) host.child.kill();
        await Promise.all([edge.closed, receiver.closed]);
    }
}
const source = rankDouyinSources([{
    bit_rate: [rendition(720, 1280, ['preview.mp4'], 9000000),
        rendition(1440, 2560, ['mirror1.mp4', 'mirror2.mp4'], 2000000)],
}]);

test('Studio selects resolution before bitrate and retains only highest-tier picture mirrors', () => {
    assert.equal(source.resolution, 1440);
    assert.deepEqual(source.urls, [cdn + 'mirror1.mp4', cdn + 'mirror2.mp4']);
});

function run(command, args, input) {
    const result = spawnSync(command, args, { input, windowsHide: true });
    assert.equal(result.status, 0, result.error?.message || result.stderr?.toString());
    return result.stdout;
}

function encode(size, audio) {
    return run('ffmpeg', ['-v', 'error',
        ...(size ? ['-f', 'lavfi', '-i', 'color=s=' + size + ':r=2'] : []),
        ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=500', '-c:a', 'aac'] : []),
        ...(size ? ['-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast'] : []),
        '-t', '1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
}

const hasTools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { windowsHide: true }).status === 0);
test('Studio verifies the files and keeps the original high-resolution picture with sound', { skip: !hasTools }, async t => {
    const low = encode('720x1280', true);
    const high = encode('1440x2560', true);
    await t.test('measures unlabeled renditions before ranking their pictures', async () => {
        const videos = [{ bit_rate: [rendition(0, 0, ['small.mp4'], 9000000),
            rendition(0, 0, ['large.mp4'], 1000000)] }];
        const missing = rankDouyinSources(videos).unidentified;
        const measured = await measureUnlabeledRenditions(missing, async url =>
            new Response(url.endsWith('large.mp4') ? high : low, { headers: { 'content-type': 'video/mp4' } }));
        const ranked = rankDouyinSources(videos, measured);
        assert.equal(ranked.resolution, 1440);
        assert.deepEqual(ranked.unidentified, []);
        assert.deepEqual(ranked.urls, [cdn + 'large.mp4']);
    });
    await t.test('finds the high-resolution backup behind an unlabeled download address', async () => {
        const videos = [{ download_addr: { url_list: [cdn + 'expired.mp4', cdn + 'low.mp4', cdn + 'high.mp4'] } }];
        const measured = await measureUnlabeledRenditions(rankDouyinSources(videos).unidentified, async url => {
            if (url.endsWith('expired.mp4')) return new Response(null, { status: 403 });
            return new Response(url.endsWith('high.mp4') ? high : low);
        });
        const ranked = rankDouyinSources(videos, measured);
        assert.equal(ranked.unreadable, false);
        assert.equal(ranked.resolution, 1440);
        assert.deepEqual(ranked.urls, [cdn + 'high.mp4']);
    });
    await t.test('rejects a mislabeled mirror and transfers the original highest file byte for byte', async () => {
        const requests = [];
        const blob = await downloadDouyinMp4(source, { fetchFn: async url => {
            requests.push(url);
            return new Response(url.endsWith('mirror2.mp4') ? high : low);
        } });
        assert.deepEqual(requests, source.urls);
        assert.deepEqual(await inspectStudioFile(blob, source.resolution, source.pixels), { width: 1440, height: 2560 });
        assert.deepEqual(Buffer.from(await blob.arrayBuffer()), high);
    });
    await t.test('refuses to stage the file when both top mirrors serve the preview', async () => {
        const requests = [];
        await assert.rejects(downloadDouyinMp4(source, { fetchFn: async url => {
            requests.push(url);
            return new Response(low);
        } }), /720×1280/);
        assert.deepEqual(requests, source.urls);
    });
    await t.test('combines a separate high-resolution video track and audio for upload', async () => {
        const pictures = encode('1440x2560', false);
        const audio = encode(null, true);
        const split = rankDouyinSources([{ bit_rate: [rendition(1440, 2560, ['video.m4v'], 2000000)],
            audio_addr: { url_list: [cdn + 'sound.m4a'] } }]);
        const blob = await downloadDouyinMp4(split, { fetchFn: async url => new Response(url.endsWith('.m4a') ? audio : pictures) });
        const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'],
            Buffer.from(await blob.arrayBuffer()))).streams;
        assert.deepEqual(tracks.map(track => track.codec_name), ['h264', 'aac']);
        assert.deepEqual([tracks[0].width, tracks[0].height], [1440, 2560]);
    });
    await t.test('recovers audio from the same post when its highest MP4 contains only pictures', async () => {
        const pictures = encode('1440x2560', false);
        const blob = await downloadDouyinMp4(source, { fetchFn: async url => new Response(
            url.endsWith('preview.mp4') ? low : pictures) });
        const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'],
            Buffer.from(await blob.arrayBuffer()))).streams;
        assert.deepEqual(tracks.map(track => track.codec_name), ['h264', 'aac']);
        assert.deepEqual([tracks[0].width, tracks[0].height], [1440, 2560]);
    });
    await t.test('preserves sound when only the second rendition at the highest tier has audio', async () => {
        const pictures = encode('1440x2560', false);
        const sameTier = rankDouyinSources([{ bit_rate: [rendition(1440, 2560, ['silent.mp4'], 8000000),
            rendition(1440, 2560, ['with-audio.mp4'], 2000000)] }]);
        const blob = await downloadDouyinMp4(sameTier, {
            fetchFn: async url => new Response(url.endsWith('/silent.mp4') ? pictures : high),
        });
        const tracks = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'],
            Buffer.from(await blob.arrayBuffer()))).streams;
        assert.deepEqual(tracks.map(track => track.codec_name), ['h264', 'aac']);
        assert.deepEqual([tracks[0].width, tracks[0].height], [1440, 2560]);
    });
});
