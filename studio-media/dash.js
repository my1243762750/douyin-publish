function child(element, name) {
    return Array.from(element.children).find(node => node.localName === name);
}

function durationSeconds(value) {
    const match = value?.match(/^P(?:(\d+(?:\.\d+)?)D)?T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/);
    if (!match) return 0;
    return match.slice(1).reduce((total, n, index) => total + (Number(n) || 0) * [86400, 3600, 60, 1][index], 0);
}

function segmentTemplate(chain, base, duration, representation, resolveMediaUrl) {
    const templates = chain.map(node => child(node, 'SegmentTemplate')).filter(Boolean);
    if (!templates.length) return null;
    const attributes = Object.assign({}, ...templates.map(template =>
        Object.fromEntries(Array.from(template.attributes, attr => [attr.name, attr.value]))));
    const timeline = templates.map(template => child(template, 'SegmentTimeline')).filter(Boolean).at(-1);
    const scale = Number(attributes.timescale || 1);
    let number = Number(attributes.startNumber || 1);
    const offset = Number(attributes.presentationTimeOffset || 0);
    if (!attributes.initialization || !attributes.media || !Number.isSafeInteger(scale) || scale < 1 ||
        !Number.isSafeInteger(number) || number < 0 || !Number.isSafeInteger(offset) || offset < 0) {
        throw new Error('DASH 分段信息不完整');
    }
    const format = (pattern, time) => resolveMediaUrl(pattern.replace(/\$\$|\$(RepresentationID|Bandwidth|Number|Time)(?:%0(\d+)d)?\$/g,
        (token, field, digits) => {
            if (token === '$$') return '$';
            const values = {
                RepresentationID: representation.getAttribute('id'),
                Bandwidth: representation.getAttribute('bandwidth'),
                Number: number,
                Time: time,
            };
            if (values[field] == null || Number(digits) > 16) throw new Error('DASH 分段参数无效');
            return String(values[field]).padStart(Number(digits) || 0, '0');
        }), base);
    const urls = [format(attributes.initialization, offset)];
    let time = 0;
    const entries = timeline ? Array.from(timeline.children).filter(node => node.localName === 'S') : [];
    if (!timeline) {
        const step = Number(attributes.duration);
        if (!duration || !Number.isSafeInteger(step) || step < 1) throw new Error('DASH 缺少分段时长');
        const count = Math.ceil(duration * scale / step);
        if (count < 1 || count > 20000) throw new Error('DASH 分段数量无效');
        for (let index = 0; index < count; index++, number++) urls.push(format(attributes.media, index * step));
        return urls;
    }
    for (const [index, entry] of entries.entries()) {
        const step = Number(entry.getAttribute('d'));
        time = entry.hasAttribute('t') ? Number(entry.getAttribute('t')) : time;
        let repeat = Number(entry.getAttribute('r') || 0);
        if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(step) || step < 1 ||
            !Number.isSafeInteger(repeat) || repeat < -1) throw new Error('DASH 分段时间无效');
        if (repeat === -1) {
            const next = entries[index + 1]?.getAttribute('t');
            const end = next != null ? Number(next) : offset + duration * scale;
            repeat = Math.ceil((end - time) / step) - 1;
        }
        if (!Number.isSafeInteger(repeat) || repeat < 0 || urls.length + repeat > 20000) {
            throw new Error('DASH 分段数量无效');
        }
        for (let count = 0; count <= repeat; count++, number++, time += step) urls.push(format(attributes.media, time));
    }
    if (urls.length < 2) throw new Error('DASH 缺少视频分段');
    return urls;
}

// A static, unencrypted MPD with complete ISO BMFF representations.
export function parseStaticDash(text, manifestUrl, validateMediaUrl) {
    function resolveMediaUrl(value, base) {
        const url = validateMediaUrl(value, base);
        if (!url) throw new Error('DASH 包含不受支持的媒体地址');
        return url.href;
    }
    if (/<!DOCTYPE/i.test(text)) throw new Error('服务器返回了无效的 DASH 清单');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const mpd = doc.documentElement;
    if (mpd.localName !== 'MPD' || doc.doctype || doc.getElementsByTagNameNS('*', 'parsererror').length) {
        throw new Error('服务器返回了无效的 DASH 清单');
    }
    if (mpd.getAttribute('type') === 'dynamic' || doc.getElementsByTagNameNS('*', 'ContentProtection').length) {
        throw new Error('此 DASH 视频为直播或受保护内容');
    }
    const periods = Array.from(mpd.children).filter(node => node.localName === 'Period');
    if (periods.length !== 1) throw new Error('暂不支持包含多个时段的 DASH 清单');
    const [period] = periods;
    const duration = durationSeconds(period.getAttribute('duration') || mpd.getAttribute('mediaPresentationDuration'));
    const video = [];
    const audio = [];
    for (const group of Array.from(period.children).filter(node => node.localName === 'AdaptationSet')) {
        for (const rendition of Array.from(group.children).filter(node => node.localName === 'Representation')) {
            const mime = rendition.getAttribute('mimeType') || group.getAttribute('mimeType') || '';
            const type = mime.split('/')[0] || rendition.getAttribute('contentType') || group.getAttribute('contentType');
            if (!['video', 'audio'].includes(type) || (mime && !mime.endsWith('/mp4'))) continue;
            const chain = [mpd, period, group, rendition];
            let base = manifestUrl;
            for (const node of chain) {
                const value = child(node, 'BaseURL')?.textContent.trim();
                if (value) base = resolveMediaUrl(value, base);
            }
            const list = chain.map(node => child(node, 'SegmentList')).filter(Boolean).at(-1);
            let urls;
            if (list) {
                const initialization = child(list, 'Initialization')?.getAttribute('sourceURL');
                const segments = Array.from(list.children).filter(node => node.localName === 'SegmentURL');
                if (!initialization || !segments.length || segments.length > 20000 ||
                    segments.some(node => !node.hasAttribute('media') || node.hasAttribute('mediaRange')) ||
                    child(list, 'Initialization').hasAttribute('range')) {
                    throw new Error('DASH 分段列表缺少独立的媒体地址');
                }
                urls = [initialization, ...segments.map(node => node.getAttribute('media'))].map(value => resolveMediaUrl(value, base));
            } else {
                urls = segmentTemplate(chain, base, duration, rendition, resolveMediaUrl) ||
                    (base !== manifestUrl && !new URL(base).pathname.endsWith('/') ? [base] : []);
            }
            if (!urls.length) continue;
            const width = Number(rendition.getAttribute('width') || group.getAttribute('width')) || 0;
            const height = Number(rendition.getAttribute('height') || group.getAttribute('height')) || 0;
            (type === 'video' ? video : audio).push({
                urls, width, height, resolution: Math.min(width, height),
                size: Number(rendition.getAttribute('FBContentLength')) || 0,
                bitrate: Number(rendition.getAttribute('bandwidth')) || 0,
            });
        }
    }
    video.sort((a, b) => b.resolution - a.resolution || b.width * b.height - a.width * a.height || b.bitrate - a.bitrate);
    audio.sort((a, b) => b.bitrate - a.bitrate);
    if (!video.length) throw new Error('DASH 清单没有可用的视频轨');
    return { video, audio };
}
