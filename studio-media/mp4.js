export async function verifyMp4(blob, signal) {
    let hasMetadata = false;
    let hasMedia = false;
    // Read box headers only, so even a large media-data box stays in Blob storage.
    for (let offset = 0; offset < blob.size;) {
        signal?.throwIfAborted();
        const header = new DataView(await blob.slice(offset, offset + 16).arrayBuffer());
        if (header.byteLength < 8) throw new Error('MP4 数据不完整');
        const shortSize = header.getUint32(0);
        const type = String.fromCharCode(...new Uint8Array(header.buffer, 4, 4));
        if (offset === 0 && type !== 'ftyp') throw new Error('服务器未返回有效的 MP4 视频');
        const headerSize = shortSize === 1 ? 16 : 8;
        if (header.byteLength < headerSize) throw new Error('MP4 数据不完整');
        const size = shortSize === 1 ? Number(header.getBigUint64(8)) : shortSize || blob.size - offset;
        if (!Number.isSafeInteger(size) || size < headerSize || size > blob.size - offset) {
            throw new Error('MP4 数据不完整');
        }
        if (type === 'moov' && size > headerSize) hasMetadata = true;
        if (type === 'mdat' && size > headerSize) hasMedia = true;
        offset += size;
    }
    if (!hasMetadata || !hasMedia) throw new Error('MP4 缺少视频数据');
}

export async function fetchMp4(url, { signal, onProgress = () => {}, fetchMedia }, audio = false) {
    const watchdog = new AbortController();
    const requestSignal = AbortSignal.any([signal, watchdog.signal].filter(Boolean));
    let lastActivity = Date.now();
    const timer = setInterval(() => {
        if (Date.now() - lastActivity >= 30000) {
            watchdog.abort(new DOMException('视频服务器响应超时', 'TimeoutError'));
        }
    }, 1000);
    try {
        requestSignal.throwIfAborted();
        const response = await fetchMedia(url, { signal: requestSignal });
        const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const encoding = response.headers.get('content-encoding');
        const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/);
        let reason;
        if (!response.ok) reason = `HTTP ${response.status}`;
        else if (!response.body || (mime && !['video/mp4', 'application/mp4', 'application/octet-stream',
            ...(audio ? ['audio/mp4', 'audio/x-m4a', 'audio/m4a'] : [])].includes(mime))) {
            reason = '服务器未返回 MP4 视频';
        } else if (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2]))) {
            reason = '服务器只返回了视频片段';
        }
        if (reason) {
            await response.body?.cancel().catch(() => {});
            throw new Error(reason);
        }
        const total = response.status === 206 ? Number(range[2]) :
            (!encoding || encoding === 'identity') && Number(response.headers.get('content-length')) || 0;
        let received = 0;
        lastActivity = Date.now();
        const stream = response.body.pipeThrough(new TransformStream({
            transform(chunk, output) {
                lastActivity = Date.now();
                received += chunk.byteLength;
                onProgress(received, total);
                output.enqueue(chunk);
            },
        }), { signal: requestSignal });
        const blob = await new Response(stream, { headers: { 'content-type': 'video/mp4' } }).blob();
        requestSignal.throwIfAborted();
        if (total && received !== total) throw new Error('MP4 数据不完整');
        clearInterval(timer);
        await verifyMp4(blob, signal);
        return blob;
    } catch (error) {
        requestSignal.throwIfAborted();
        throw error;
    } finally {
        clearInterval(timer);
    }
}

export async function fetchMp4Representation(representation, options, audio) {
    const { signal, fetchMedia, onProgress = () => {} } = options;
    if (representation.urls.length === 1) return fetchMp4(representation.urls[0], options, audio);
    const output = new TransformStream();
    const blob = new Response(output.readable, { headers: { 'content-type': 'video/mp4' } }).blob();
    void blob.catch(() => {});
    try {
        for (const [index, url] of representation.urls.entries()) {
            signal?.throwIfAborted();
            const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)].filter(Boolean));
            const response = await fetchMedia(url, { signal: requestSignal });
            if (response.status !== 200 || !response.body || /html|json|text\//i.test(response.headers.get('content-type') || '')) {
                await response.body?.cancel().catch(() => {});
                throw new Error(`DASH 分段无法读取（HTTP ${response.status}）`);
            }
            await response.body.pipeTo(output.writable, { preventClose: true, signal: requestSignal });
            onProgress(index + 1, representation.urls.length);
        }
        await output.writable.close();
        const file = await blob;
        await verifyMp4(file, signal);
        return file;
    } catch (error) {
        await output.writable.abort().catch(() => {});
        throw error;
    }
}

export async function openMp4Tracks(blob) {
    const mb = await import('./vendor/mediabunny.min.mjs');
    const input = new mb.Input({ source: new mb.BlobSource(blob), formats: [mb.MP4] });
    try {
        const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
        return { input, video, audio };
    } catch (error) {
        input.dispose();
        throw error;
    }
}

export async function remuxMp4Tracks(video, audio, { signal, onProgress }) {
    const mb = await import('./vendor/mediabunny.min.mjs');
    signal?.throwIfAborted();
    let position = 0;
    const headerWrites = [];
    const outputBytes = new TransformStream({
        transform(chunk, controller) {
            if (chunk.position < position && chunk.position + chunk.data.byteLength <= position &&
                chunk.position + chunk.data.byteLength <= 4096) {
                headerWrites.push({ position: chunk.position, data: chunk.data.slice() });
                return;
            }
            if (chunk.position !== position) throw new Error('MP4 输出片段顺序无效');
            position += chunk.data.byteLength;
            controller.enqueue(chunk.data);
        },
    });
    const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: false }),
        target: new mb.StreamTarget(outputBytes.writable),
    });
    const tracks = audio ? [video, audio] : [video];
    const [codecs, configs, starts, ends] = await Promise.all([
        Promise.all(tracks.map(track => track.getCodec())),
        Promise.all(tracks.map(track => track.getDecoderConfig())),
        Promise.all(tracks.map(track => track.getFirstTimestamp())),
        Promise.all(tracks.map(track => track.computeDuration())),
    ]);
    if (codecs.some(codec => !codec) || configs.some(config => !config) ||
        !starts.every(Number.isFinite) || !ends.every(Number.isFinite)) throw new Error('音视频轨道格式无效');
    const durations = ends.map((end, index) => end - starts[index]);
    // Distribution renditions may have different encoder lead-ins, but must cover the same clip.
    if (audio && (Math.abs(starts[0] - starts[1]) > 1.5 || Math.abs(durations[0] - durations[1]) > 1.5)) {
        throw new Error('音轨与视频时长不匹配');
    }
    const sources = [new mb.EncodedVideoPacketSource(codecs[0])];
    output.addVideoTrack(sources[0], { rotation: await video.getRotation() });
    if (audio) {
        sources.push(new mb.EncodedAudioPacketSource(codecs[1]));
        output.addAudioTrack(sources[1]);
    }
    const duration = Math.max(...durations);
    const reading = new Response(outputBytes.readable, { headers: { 'content-type': 'video/mp4' } }).blob();
    // The reader rejects when output is cancelled. Observe it even before finalize.
    void reading.catch(() => {});
    const abort = () => {
        for (const track of tracks) track.input.dispose();
        void output.cancel().catch(() => {});
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
        signal?.throwIfAborted();
        await output.start();
        await Promise.all(tracks.map(async (track, index) => {
            let count = 0;
            for await (const packet of new mb.EncodedPacketSink(track).packets()) {
                signal?.throwIfAborted();
                // Normalize each rendition's encoder lead-in before writing the common timeline.
                const timestamp = packet.timestamp - starts[index];
                await sources[index].add(packet.clone({ timestamp }),
                    count === 0 ? { decoderConfig: configs[index] } : undefined);
                count++;
                if (index === 0 && duration > 0) onProgress(Math.max(0, timestamp), duration);
            }
            if (!count) throw new Error('音视频轨道数据为空');
            sources[index].close();
        }));
        await output.finalize();
        signal?.throwIfAborted();
        // The muxer patches the initial mdat header once the final size is known.
        // Apply its small seek-back writes without re-reading the media payload.
        let blob = await reading;
        for (const write of headerWrites) {
            blob = new Blob([blob.slice(0, write.position), write.data,
                blob.slice(write.position + write.data.byteLength)], { type: 'video/mp4' });
        }
        return blob;
    } catch (error) {
        await output.cancel().catch(() => {});
        signal?.throwIfAborted();
        throw error;
    } finally {
        signal?.removeEventListener('abort', abort);
    }
}
