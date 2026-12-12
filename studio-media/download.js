import { douyinMediaUrl, meetsDouyinResolution } from './media.js';
import { douyinFetch, prepareDouyinStream } from './remux.js';
import { fetchMp4, fetchMp4Representation, openMp4Tracks, remuxMp4Tracks, verifyMp4 } from './mp4.js';

async function checkResolution(video, expectedResolution, expectedPixels = 0) {
    if (!video) throw new Error('MP4 缺少视频轨道');
    const [width, height] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight()]);
    if (!width || !height || !meetsDouyinResolution(Math.min(width, height), expectedResolution) ||
        width * height < expectedPixels) {
        throw new Error(`服务器实际返回 ${width}×${height}，低于所选最高档 ${expectedResolution}p`);
    }
    return { width, height };
}

function fetchDouyinMp4(url, options, audio) {
    return fetchMp4(url, { ...options, fetchMedia: (url, init) => douyinFetch(url, init, options.fetchFn) }, audio);
}

// Some detail responses provide a bitrate and mirrors, but omit dimensions on every rendition.
// A backup URL can serve a different encode. Measure each distinct address.
export async function measureUnlabeledRenditions(groups, fetchFn = fetch) {
    const mb = await import('./vendor/mediabunny.min.mjs');
    const measured = new Map();
    const attempted = new Set();
    for (const mirrors of groups) {
        for (const url of mirrors) {
            if (attempted.has(url)) continue;
            attempted.add(url);
            const signal = AbortSignal.timeout(8000);
            const input = new mb.Input({ formats: [mb.MP4], source: new mb.UrlSource(url, {
                getRetryDelay: () => null, fetchFn: (address, init) => douyinFetch(
                    typeof address === 'string' ? address : address.url || address.href,
                    { ...init, signal: AbortSignal.any([signal, init?.signal].filter(Boolean)) }, fetchFn),
            }) });
            try {
                const { width, height } = await checkResolution(await input.getPrimaryVideoTrack(), 0);
                measured.set(url, { resolution: Math.min(width, height), pixels: width * height });
            } catch {
                // Try another mirror when a signed URL has expired or returns an invalid file.
                measured.set(url, null);
            } finally {
                input.dispose();
            }
        }
    }
    return measured;
}

function stageDashTrack(representation, options, audio) {
    return fetchMp4Representation(representation, { ...options,
        fetchMedia: (url, init) => douyinFetch(url, init, options.fetchFn),
    }, audio);
}

async function downloadDouyinDash(stream, resolution, pixels, options) {
    let failure;
    const { signal } = options;
    for (const videoRep of stream.video) {
        if (!meetsDouyinResolution(videoRep.resolution, resolution)) continue;
        let videoFile;
        try {
            videoFile = await openMp4Tracks(await stageDashTrack(videoRep, options, false));
            const { video, audio } = videoFile;
            await checkResolution(video, resolution, pixels);
            if (audio || !stream.audio.length) return await remuxMp4Tracks(video, audio, options);
            for (const audioRep of stream.audio) {
                let audioFile;
                try {
                    audioFile = await openMp4Tracks(await stageDashTrack(audioRep, options, true));
                    if (!audioFile.audio) throw new Error('DASH 音轨没有音频数据');
                    return await remuxMp4Tracks(video, audioFile.audio, options);
                } catch (error) {
                    signal?.throwIfAborted();
                    failure = error;
                } finally {
                    audioFile?.input.dispose();
                }
            }
        } catch (error) {
            signal?.throwIfAborted();
            failure = error;
        } finally {
            videoFile?.input.dispose();
        }
    }
    throw failure || new Error('DASH 缺少匹配的视频或音频轨道');
}

async function downloadDouyinProgressive(url, source, resolution, options) {
    const { signal } = options;
    let blob;
    try {
        blob = await fetchDouyinMp4(url, options);
    } catch (error) {
        // A network interruption gets one fresh attempt at the same rendition.
        if ((!(error instanceof TypeError) && error.name !== 'TimeoutError') || signal?.aborted) throw error;
        blob = await fetchDouyinMp4(url, options);
    }
    return completeStudioFile(blob, url, source, resolution, options);
}

async function completeStudioFile(blob, url, source, resolution, options) {
    const file = await openMp4Tracks(blob);
    try {
        await checkResolution(file.video, resolution, source.pixels);
        const audioUrls = source.audioUrls || [];
        const requiresAudio = audioUrls.length || source.videoOnlyUrls?.includes(url);
        if (file.audio) return blob;
        const companions = (source.audioCompanions || []).filter(address => address !== url);
        if (!requiresAudio && !companions.length) return blob;
        let failure = new Error('最高画质缺少匹配的音轨');
        let confirmedSilent = false;
        for (const address of new Set([...audioUrls, ...companions])) {
            let audioFile;
            try {
                audioFile = await openMp4Tracks(await fetchDouyinMp4(address, options, true));
                if (!audioFile.audio) {
                    if (audioFile.video && companions.includes(address)) confirmedSilent = true;
                    throw new Error('服务器返回的文件没有音频轨道');
                }
                return await remuxMp4Tracks(file.video, audioFile.audio, options);
            } catch (error) {
                options.signal?.throwIfAborted();
                failure = error;
            } finally {
                audioFile?.input.dispose();
            }
        }
        if (!requiresAudio && confirmedSilent) return blob;
        throw failure;
    } finally {
        file.input.dispose();
    }
}

export async function downloadDouyinMp4(info, {
    signal, onProgress = () => {}, onQuality = () => {}, fetchFn = fetch,
} = {}) {
    const attempted = new Set();
    const options = { signal, onProgress, fetchFn };
    let resolution = info.resolution;
    let failure;
    const recordFailure = error => {
        signal?.throwIfAborted();
        failure = error;
    };
    const trySources = async source => {
        const prepared = [];
        try {
            for (const stream of source.streams || []) {
                signal?.throwIfAborted();
                if (attempted.has(stream.url)) continue;
                attempted.add(stream.url);
                try {
                    prepared.push(await prepareDouyinStream(stream, options));
                } catch (error) {
                    recordFailure(error);
                    // An unreadable master can contain a higher tier than the direct file.
                    if (!stream.resolution || stream.resolution > resolution) throw error;
                }
            }
            resolution = Math.max(resolution, source.resolution, ...prepared.map(stream => stream.resolution));
            if (!resolution) throw new Error('无法确认这条作品的最高分辨率');
            const pixels = Math.max(0, ...[source, ...prepared]
                .filter(candidate => meetsDouyinResolution(candidate.resolution, resolution))
                .map(candidate => candidate.pixels || 0));
            onQuality(resolution, pixels);
            for (const value of source.urls) {
                signal?.throwIfAborted();
                if (!meetsDouyinResolution(source.resolution, resolution)) break;
                const url = douyinMediaUrl(value);
                const attempt = JSON.stringify([url?.href, source.audioUrls, source.audioCompanions]);
                if (!url || attempted.has(attempt)) continue;
                attempted.add(attempt);
                onProgress(0, 0);
                try {
                    return await downloadDouyinProgressive(url.href, { ...source, pixels }, resolution, options);
                } catch (error) {
                    recordFailure(error);
                }
            }
            for (const stream of prepared.sort((a, b) => b.resolution - a.resolution)) {
                if (!stream.resolution || !meetsDouyinResolution(stream.resolution, resolution)) continue;
                try {
                    if (stream.kind === 'hls') await checkResolution(stream.video, resolution, pixels);
                    const blob = stream.kind === 'hls'
                        ? await remuxMp4Tracks(stream.video, stream.audio, options)
                        : await downloadDouyinDash(stream, resolution, pixels, options);
                    await verifyMp4(blob, signal);
                    return await completeStudioFile(blob, stream.url, { ...source, pixels }, resolution, options);
                } catch (error) {
                    recordFailure(error);
                }
            }
        } finally {
            for (const stream of prepared) stream.input?.dispose();
        }
        return null;
    };
    const first = await trySources(info);
    if (first) return first;
    const fresh = await info.refresh?.();
    const result = fresh && await trySources(fresh);
    if (result) return result;
    const detail = failure instanceof TypeError ? '视频连接中断' : failure?.message;
    throw new Error(`抖音视频下载失败${detail ? `（${detail}）` : ''}，请刷新页面后重试`);
}

export async function inspectStudioFile(blob, resolution, pixels) {
    const file = await openMp4Tracks(blob);
    try {
        return await checkResolution(file.video, resolution, pixels);
    } finally {
        file.input.dispose();
    }
}
