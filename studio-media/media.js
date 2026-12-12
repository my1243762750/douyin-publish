function readVideoMetadata(id, { signal, refresh } = {}) {
    return new Promise(resolve => {
        if (signal?.aborted) {
            resolve(null);
            return;
        }
        const node = document.createElement('div');
        node.hidden = true;
        node.setAttribute('data-freshdouyin-quality-id', id);
        if (refresh) node.setAttribute('data-freshdouyin-quality-refresh', '');
        document.documentElement.appendChild(node);
        const finish = (data) => {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', abort);
            node.remove();
            resolve(data);
        };
        const abort = () => finish(null);
        const timeout = setTimeout(() => finish(null), 4500);
        signal?.addEventListener('abort', abort, { once: true });
        node.addEventListener('freshdouyin:quality-response', () => {
            try {
                const response = JSON.parse(node.textContent);
                finish(response.id === id && Array.isArray(response.videos) ? response : null);
            } catch {
                finish(null);
            }
        }, { once: true });
        node.dispatchEvent(new Event('freshdouyin:quality-request', { bubbles: true }));
    });
}

export function douyinMediaUrl(value, base = 'https://www.douyin.com') {
    if (typeof value !== 'string' || !value) return null;
    try {
        const url = new URL(value, base);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
        const douyin = /(^|\.)douyin\.com$/i.test(url.hostname);
        const cdn = /(^|\.)(douyinvod\.com|bytecdn\.cn|bytecdn\.com|snssdk\.com|amemv\.com|douyinpic\.com)$/i.test(url.hostname);
        if (douyin || /\/aweme\/v\d+\//i.test(url.pathname)) {
            return (douyin || cdn) && /^\/aweme\/v\d+\/play\/?$/i.test(url.pathname) ? url : null;
        }
        return cdn && !/\.(?:gif|jpe?g|webp|png|svg|html?)$/i.test(url.pathname) ? url : null;
    } catch {
        return null;
    }
}

function douyinMediaKind(url) {
    const type = url.searchParams.get('mime_type') || '';
    if (/\.m3u8$/i.test(url.pathname) || /(?:mpegurl|m3u8)/i.test(type)) return 'hls';
    if (/\.mpd$/i.test(url.pathname) || /(?:dash|mpd)/i.test(type)) return 'dash';
    if (/media-audio-|\.(?:m4a|mp3|aac)$/i.test(url.pathname) || /^audio(?:_|\/)/i.test(type)) return 'audio';
    if (/media-video-|\.m4v$/i.test(url.pathname)) return 'video';
    return 'mp4';
}

function addressUrls(address) {
    if (typeof address === 'string') return [address];
    if (Array.isArray(address)) return address.flatMap(addressUrls);
    const urls = address?.url_list ?? address?.urlList ?? address?.UrlList;
    return Array.isArray(urls) ? urls : [address?.src ?? address?.url];
}

const qualityLabels = new Map([
    ...[144, 240, 270, 360, 480, 540, 576, 720, 900, 960, 1080, 1440, 2160, 4320]
        .map(height => [`${height}p`, height]),
    ['2k', 1440], ['4k', 2160], ['8k', 4320],
]);

function qualityFromLabel(value) {
    // URL keys also contain opaque IDs and bitrates. Only standalone quality labels are meaningful.
    const tokens = String(value || '').toLowerCase().split(/[^a-z0-9]+/);
    return tokens.map(token => qualityLabels.get(token)).find(Boolean) || 0;
}

// The player rounds slightly cropped encodes to the nominal quality tier.
export function meetsDouyinResolution(resolution, target) {
    return resolution >= target * 0.98;
}

export function rankDouyinSources(snapshots, measured = new Map()) {
    const candidates = [];
    const audio = [];
    const unidentified = [];
    const add = (address, variant = {}, playback = true, kind) => {
        const urlKey = address?.url_key ?? address?.urlKey ?? address?.UrlKey;
        const gear = variant.gear_name ?? variant.gearName ?? variant.GearName;
        const width = Number(address?.width ?? address?.Width ?? variant.width ?? variant.Width) || 0;
        const height = Number(address?.height ?? address?.Height ?? variant.height ?? variant.Height) || 0;
        const hasDimensions = Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0;
        const pixels = hasDimensions ? width * height : 0;
        const edge = hasDimensions ? Math.min(width, height) : 0;
        const mirrors = [];
        for (const value of addressUrls(address)) {
            const url = douyinMediaUrl(value);
            if (!url) continue;
            const resolution = edge || qualityFromLabel(url.searchParams.get('ratio')) ||
                qualityFromLabel(urlKey) || qualityFromLabel(gear);
            const bitrate = Number(variant.bit_rate ?? variant.bitRate ?? variant.BitRate ??
                url.searchParams.get('br')) || 0;
            const mediaKind = kind || douyinMediaKind(url);
            if (mediaKind === 'audio') audio.push({ url: url.href, bitrate });
            else {
                const actual = measured.get(url.href);
                candidates.push({ url: url.href, resolution: actual?.resolution || resolution,
                    pixels: actual?.pixels || pixels, bitrate, playback, kind: mediaKind });
                if (['mp4', 'video'].includes(mediaKind)) mirrors.push(url.href);
            }
        }
        if (mirrors.length) unidentified.push(mirrors);
    };
    for (const video of snapshots || []) {
        if (!video || typeof video !== 'object') continue;
        for (const list of [video.bit_rate, video.bitRate, video.bitrateInfo, video.bitRateList]) {
            if (!Array.isArray(list)) continue;
            for (const variant of list) {
                if (!variant) continue;
                add(variant.play_addr ?? variant.playAddr ?? variant.PlayAddr, variant, true,
                    variant.is_audio || variant.isAudio ? 'audio' : undefined);
            }
        }
        for (const address of [video.play_addr, video.playAddr, video.play_addr_h264, video.playAddrH264,
            video.play_addr_h265, video.playAddrH265]) add(address);
        for (const address of [video.download_addr, video.downloadAddr]) add(address, {}, false);
        for (const address of [video.audio_addr, video.audioAddr]) add(address, {}, true, 'audio');
        for (const list of [video.bit_rate_audio, video.bitRateAudio, video.bitrateAudioInfo]) {
            if (!Array.isArray(list)) continue;
            for (const variant of list) {
                add(variant?.play_addr ?? variant?.playAddr ?? variant?.PlayAddr ?? variant, variant || {}, true, 'audio');
            }
        }
        for (const address of [video.hls, video.hls_url, video.hlsUrl]) add(address, {}, true, 'hls');
        for (const address of [video.dash, video.dash_url, video.dashUrl]) add(address, {}, true, 'dash');
    }
    candidates.sort((a, b) => b.resolution - a.resolution || b.pixels - a.pixels ||
        Number(b.playback) - Number(a.playback) || b.bitrate - a.bitrate);
    const best = candidates[0];
    if (!best) return null;
    const knownUrls = new Set(candidates.filter(candidate => candidate.resolution).map(candidate => candidate.url));
    const tracks = candidates.filter(candidate => candidate.resolution === best.resolution &&
        (candidate.kind === 'mp4' || candidate.kind === 'video'));
    const streams = new Map();
    for (const candidate of candidates) {
        if ((candidate.kind === 'hls' || candidate.kind === 'dash') && !streams.has(candidate.url)) {
            streams.set(candidate.url, candidate);
        }
    }
    return {
        urls: [...new Set(tracks.map(candidate => candidate.url))],
        videoOnlyUrls: [...new Set(tracks.filter(candidate => candidate.kind === 'video').map(candidate => candidate.url))],
        audioUrls: [...new Set(audio.sort((a, b) => b.bitrate - a.bitrate).map(candidate => candidate.url))],
        audioCompanions: [...new Set(candidates.filter(candidate => candidate.kind === 'mp4' &&
            candidate.playback).map(candidate => candidate.url))],
        streams: [...streams.values()],
        resolution: best.resolution,
        pixels: best.pixels,
        unidentified: unidentified.map(group => group.filter(url => !knownUrls.has(url) && !measured.has(url)))
            .filter(group => group.length),
        unreadable: unidentified.some(group => group.every(url => measured.has(url) && !knownUrls.has(url))),
    };
}

function studioPlayer(id) {
    const active = document.querySelector('[data-e2e="feed-active-video"]');
    if (active?.getAttribute('data-e2e-vid') === id) return active.querySelector('video');
    return document.querySelector(`[data-e2e="player-container"].video_${id} video`);
}

const waitForPlayer = () => new Promise(resolve => setTimeout(resolve, 150));

function qualityGear(video) {
    return video?.closest('.xgplayer')?.querySelector('.xgplayer-playclarity-setting .gear, .gear');
}

function qualityChoices(gear) {
    return Array.from(gear?.querySelectorAll('.virtual > :not([disabled], [aria-disabled="true"], .disabled)') || [])
        .map(element => ({ element, resolution: qualityFromLabel(element.textContent) }))
        .filter(choice => choice.resolution)
        .sort((a, b) => b.resolution - a.resolution);
}

async function highestPlayerChoice(id, checkPage, waitForGear) {
    let gear = qualityGear(studioPlayer(id));
    for (let i = 0; waitForGear && !gear && i < 15; i++) {
        await waitForPlayer();
        checkPage();
        gear = qualityGear(studioPlayer(id));
    }
    if (!gear) return null;
    let [highest] = qualityChoices(gear);
    if (highest) return highest;
    // Some player versions mount their choices only when the clarity menu opens.
    gear.querySelector('.btn')?.click();
    for (let i = 0; i < 12; i++) {
        await waitForPlayer();
        checkPage();
        gear = qualityGear(studioPlayer(id));
        [highest] = qualityChoices(gear);
        if (highest) return highest;
    }
    throw new Error('未读到播放器的最高画质，已停止发送，请稍后重试');
}

function playerFile(video) {
    const url = douyinMediaUrl(video?.currentSrc || video?.src);
    const edge = url && douyinMediaKind(url) === 'mp4' && video.readyState >= 2 ?
        Math.min(video.videoWidth, video.videoHeight) : 0;
    return { url, edge, pixels: edge ? video.videoWidth * video.videoHeight : 0 };
}

async function selectPlayerFile(id, checkPage, choice) {
    const before = playerFile(studioPlayer(id));
    choice.element.click();
    for (let i = 0; i < 60; i++) {
        await waitForPlayer();
        checkPage();
        const video = studioPlayer(id);
        const file = playerFile(video);
        if (qualityFromLabel(qualityGear(video)?.querySelector('.btn')?.textContent) === choice.resolution &&
            meetsDouyinResolution(file.edge, choice.resolution) &&
            (file.url?.href !== before.url?.href || meetsDouyinResolution(before.edge, choice.resolution))) return file;
    }
    throw new Error(`播放器未就绪，无法核验最高档 ${choice.resolution}p，已停止发送`);
}

export async function studioSource(id) {
    if (!/^\d{1,24}$/.test(id)) throw new Error('作品 ID 无效');
    const checkPage = () => {
        const pageId = location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1];
        if (pageId ? pageId !== id : !studioPlayer(id)) throw new Error('当前作品已切换，请重新选择');
    };
    checkPage();
    // Merge fresh details with the feed/initial-data snapshots for this exact post.
    const metadata = await readVideoMetadata(id, { refresh: true });
    checkPage();
    let source = rankDouyinSources(metadata?.videos);
    if (source?.unidentified.length) {
        const { measureUnlabeledRenditions } = await import('./download.js');
        const measured = await measureUnlabeledRenditions(source.unidentified);
        source = rankDouyinSources(metadata.videos, measured);
        checkPage();
    }
    const hasLadder = metadata?.videos?.some(video =>
        [video.bit_rate, video.bitRate, video.bitrateInfo, video.bitRateList].some(list => Array.isArray(list) && list.length));
    const choice = await highestPlayerChoice(id, checkPage, !hasLadder && !source?.streams.length);
    checkPage();
    const menu = choice?.resolution || 0;
    if (!menu && !source?.streams.length && (!hasLadder || source?.unreadable)) {
        throw new Error('无法确认最高画质，已停止发送，请等原视频加载后重试');
    }
    let file = playerFile(studioPlayer(id));
    const needPlayer = menu && !meetsDouyinResolution(file.edge, menu) &&
        (!source?.urls.length || !meetsDouyinResolution(source.resolution, menu)) && !source?.streams.length;
    if (needPlayer) file = await selectPlayerFile(id, checkPage, choice);
    const { url: direct, edge: directEdge } = file;
    const resolution = Math.max(source?.resolution || 0, directEdge, menu);
    const urls = source && meetsDouyinResolution(source.resolution, resolution) ? [...source.urls] : [];
    if (directEdge && meetsDouyinResolution(directEdge, resolution) && !urls.includes(direct.href)) urls.unshift(direct.href);
    const streams = [...(source?.streams || [])];
    if (direct && ['hls', 'dash'].includes(douyinMediaKind(direct)) && !streams.some(s => s.url === direct.href)) {
        streams.push({ url: direct.href, kind: douyinMediaKind(direct), resolution: 0 });
    }
    if (!source?.resolution && !menu && !streams.length) {
        throw new Error('未读到这条作品的画质列表，请刷新原视频后重试');
    }
    if (!streams.length && (!resolution || !urls.length)) {
        throw new Error(resolution ? `未取得这条作品最高档 ${resolution}p 的文件` : '无法确认这条作品的最高分辨率');
    }
    const result = { ...source, resolution, urls, streams,
        pixels: Math.max(meetsDouyinResolution(source?.resolution || 0, resolution) ? source?.pixels || 0 : 0,
            directEdge && meetsDouyinResolution(directEdge, resolution) ? file.pixels : 0) };
    if (!needPlayer && choice && meetsDouyinResolution(menu, resolution) && !meetsDouyinResolution(directEdge, resolution)) {
        result.refresh = async () => {
            checkPage();
            const current = qualityChoices(qualityGear(studioPlayer(id))).find(option => option.resolution === menu);
            if (!current) throw new Error('作品画质选项已改变，请重新发送');
            const selected = await selectPlayerFile(id, checkPage, current);
            return { ...source, resolution, pixels: Math.max(result.pixels, selected.pixels), urls: [selected.url.href], streams: [] };
        };
    }
    return result;
}
