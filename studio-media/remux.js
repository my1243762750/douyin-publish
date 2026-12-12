import { douyinMediaUrl } from './media.js';
import { parseStaticDash } from './dash.js';

export async function douyinFetch(url, init, fetchFn) {
    const address = douyinMediaUrl(url);
    if (!address) throw new Error('视频地址不属于抖音媒体服务');
    const response = await fetchFn(address.href, { ...init, credentials: 'same-origin' });
    if (response.url && !douyinMediaUrl(response.url)) {
        await response.body?.cancel().catch(() => {});
        throw new Error('视频服务器返回了非抖音地址');
    }
    return response;
}

async function readDouyinManifest(response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('视频清单为空');
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return text + decoder.decode();
            size += value.byteLength;
            if (size > 2 * 1024 * 1024) throw new Error('视频清单过大');
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

export async function prepareDouyinStream(stream, { signal, fetchFn }) {
    const mb = await import('./vendor/mediabunny.min.mjs');
    if (stream.kind === 'dash') {
        const response = await douyinFetch(stream.url, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)].filter(Boolean)),
        }, fetchFn);
        if (!response.ok) throw new Error(`读取 DASH 清单失败（HTTP ${response.status}）`);
        const tracks = parseStaticDash(await readDouyinManifest(response), response.url || stream.url, douyinMediaUrl);
        const [best] = tracks.video;
        return { ...tracks, resolution: best.resolution, pixels: best.width * best.height, kind: 'dash' };
    }
    const input = new mb.Input({
        formats: mb.HLS_FORMATS,
        source: new mb.UrlSource(stream.url, {
            getRetryDelay: () => null,
            fetchFn: async (url, init) => {
                const address = typeof url === 'string' ? url : url.url || url.href;
                const response = await douyinFetch(address, {
                    ...init, signal: AbortSignal.any([signal, init?.signal, AbortSignal.timeout(30000)].filter(Boolean)),
                }, fetchFn);
                if (response.ok && response.body && (/\.m3u8(?:[?#]|$)/i.test(address) ||
                    /mpegurl/i.test(response.headers.get('content-type') || ''))) {
                    try {
                        const playlist = await readDouyinManifest(response.clone());
                        if (/^#EXT-X-(?:SESSION-KEY|KEY):(?!(?:[^\r\n]*?\bMETHOD=NONE(?:,|\s|$)))/m.test(playlist)) {
                            throw new Error('此 HLS 视频使用受保护的媒体清单');
                        }
                    } catch (error) {
                        await response.body?.cancel().catch(() => {});
                        throw error;
                    }
                }
                return response;
            },
        }),
    });
    try {
        const video = await input.getPrimaryVideoTrack({
            sortBy: async track => [
                mb.desc(Math.min(await track.getDisplayWidth(), await track.getDisplayHeight())),
                mb.desc(await track.getDisplayWidth() * await track.getDisplayHeight()),
                mb.desc((await track.getBitrate()) || 0),
            ],
        });
        if (!video || await video.isLive()) throw new Error('HLS 视频无法下载或正在直播');
        const [width, height] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight()]);
        const audio = await video.getPrimaryPairableAudioTrack();
        if (audio && await audio.isLive()) throw new Error('HLS 音频仍在直播');
        return { kind: 'hls', input, video, audio, resolution: Math.min(width, height), pixels: width * height };
    } catch (error) {
        input.dispose();
        throw error;
    }
}
