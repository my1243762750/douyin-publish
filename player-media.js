(() => {
    const videos = new Map();
    const originalFetch = window.fetch;
    const detailRequests = new Map();

    function collect(data, requestedId = null) {
        const pending = [data];
        let remaining = 16000;
        while (pending.length && remaining-- > 0) {
            const item = pending.pop();
            if (!item || typeof item !== 'object') continue;
            const id = [item.aweme_id, item.awemeId, item.aweme_id_str, item.awemeIdStr]
                .find(value => typeof value === 'string' && /^\d{1,24}$/.test(value));
            const video = item.video;
            if (id && video && (!requestedId || requestedId === id)) {
                const fields = [
                    'bit_rate', 'bitRate', 'bitrateInfo', 'bitRateList', 'play_addr', 'playAddr',
                    'play_addr_h264', 'playAddrH264', 'play_addr_h265', 'playAddrH265',
                    'download_addr', 'downloadAddr',
                    'bit_rate_audio', 'bitRateAudio', 'bitrateAudioInfo', 'audio_addr', 'audioAddr',
                    'hls', 'hls_url', 'hlsUrl', 'dash', 'dash_url', 'dashUrl',
                ];
                const metadata = Object.fromEntries(fields.filter(key => video[key]).map(key => [key, video[key]]));
                if (Object.keys(metadata).length) {
                    const previous = videos.get(id) || [];
                    const signature = JSON.stringify(metadata);
                    const snapshots = [metadata, ...previous.filter(value => JSON.stringify(value) !== signature)];
                    videos.delete(id);
                    videos.set(id, snapshots.slice(0, 3));
                    if (videos.size > 150) videos.delete(videos.keys().next().value);
                }
                continue;
            }
            for (const value of Object.values(item)) {
                if (value && typeof value === 'object') pending.push(value);
            }
        }
    }

    function videoRequest(input) {
        try {
            const url = new URL(input?.url ?? input, location.href);
            if (url.origin !== location.origin || !/^\/aweme\/v\d+\/web\//.test(url.pathname)) return null;
            if (url.pathname.endsWith('/aweme/detail/')) {
                const id = url.searchParams.get('aweme_id');
                return /^\d{1,24}$/.test(id || '') ? { id } : null;
            }
            return /(?:feed|aweme\/post|follow)\//.test(url.pathname) ? { id: null } : null;
        } catch {
            return false;
        }
    }

    // Use the same feed and detail responses the page uses to populate its player.
    window.fetch = function(input) {
        const result = originalFetch.apply(this, arguments);
        const request = videoRequest(input);
        if (request) {
            result.then(response => {
                if (response.ok) return response.clone().json().then(data => collect(data, request.id));
            }).catch(() => {});
        }
        return result;
    };

    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    const videoRequests = new WeakMap();
    XMLHttpRequest.prototype.open = function(method, url) {
        videoRequests.set(this, videoRequest(url));
        return originalOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function() {
        const request = videoRequests.get(this);
        if (request) {
            this.addEventListener('load', () => {
                try {
                    if (videoRequests.get(this) === request && this.status >= 200 && this.status < 300) {
                        collect(this.responseType === 'json' ? this.response : JSON.parse(this.responseText), request.id);
                    }
                } catch { /* Non-JSON responses do not describe video renditions. */ }
            }, { once: true });
        }
        return originalSend.apply(this, arguments);
    };

    let readInitialData = false;
    function collectInitialData() {
        if (readInitialData) return;
        readInitialData = true;
        const renderData = document.getElementById('RENDER_DATA')?.textContent;
        if (renderData) {
            try {
                collect(JSON.parse(renderData.startsWith('%') ? decodeURIComponent(renderData) : renderData));
            } catch { /* Some routes load all data from the API. */ }
        }
        if (window._ROUTER_DATA?.loaderData) collect(window._ROUTER_DATA.loaderData);
    }

    function readDetail(id) {
        if (!detailRequests.has(id)) {
            const params = new URLSearchParams({
                aweme_id: id,
                aid: '6383',
                device_platform: 'webapp',
                channel: 'channel_pc_web',
                request_source: '600',
                origin_type: 'video_page',
            });
            // Use the page's fetch here so the site's own request handling still applies.
            const request = (async () => {
                const response = await window.fetch('/aweme/v1/web/aweme/detail/?' + params, {
                    credentials: 'same-origin',
                    signal: AbortSignal.timeout(4000),
                });
                if (response.ok) collect(await response.json(), id);
            })().catch(() => {}).finally(() => detailRequests.delete(id));
            detailRequests.set(id, request);
        }
        return detailRequests.get(id);
    }

    // Existing single-file download path is passive; only Studio requests the full quality ladder.
    document.addEventListener('freshdouyin:request-media', ({ detail: id }) => {
        if (location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1] !== id) return;
        const urls = (videos.get(id) || []).flatMap(video =>
            [video.play_addr, video.playAddr, video.play_addr_h264, video.download_addr, video.downloadAddr]
                .flatMap(address => address?.url_list || address?.urlList || []))
            .filter(value => typeof value === 'string' && value.startsWith('https://'));
        if (urls.length) document.dispatchEvent(new CustomEvent('freshdouyin:media', { detail: { vid: id, urls } }));
    });

    document.addEventListener('freshdouyin:quality-request', async event => {
        const node = event.target;
        const id = node.getAttribute?.('data-freshdouyin-quality-id');
        if (!id || !/^\d{1,24}$/.test(id)) return;
        const pageId = location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1] ||
            document.querySelector('[data-e2e="feed-active-video"]')?.getAttribute('data-e2e-vid');
        if (pageId !== id) return;
        collectInitialData();
        const requestDetail = node.hasAttribute('data-freshdouyin-quality-refresh') ||
            !videos.get(id)?.some(video => [video.bit_rate, video.bitRate, video.bitrateInfo, video.bitRateList]
                .some(list => Array.isArray(list) && list.length));
        if (requestDetail) {
            await readDetail(id);
        }
        if (!node.isConnected) return;
        node.textContent = JSON.stringify({ id, videos: videos.get(id) || [], detailRequested: requestDetail });
        node.dispatchEvent(new Event('freshdouyin:quality-response'));
    });
})();
