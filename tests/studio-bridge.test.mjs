import assert from 'node:assert/strict';
import { openHost, compileTestHost } from './studio-host-fixture.mjs';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

test('Windows connector waits for a complete Chrome receipt and reports interrupted transfers', {
    skip: process.platform !== 'win32', timeout: 30000,
}, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'freshdouyin-bridge-'));
    const hosts = [];
    try {
        const exe = await compileTestHost(dir);
        await mkdir(join(dir, 'FreshDouyin'));
        const path = join(dir, 'FreshDouyin/12345.mp4');
        const video = Buffer.alloc(400 * 1024, 0x5b); // At least two native messages.
        const start = role => { const host = openHost(exe, role); hosts.push(host); return host; };
        for (const mode of ['success', 'interrupted', 'changed-size']) {
            await t.test(mode, async () => {
                await writeFile(path, video);
                const edge = start('edge');
                edge.send({ op: 'ping' });
                assert.equal((await edge.read()).protocol, 2);
                edge.send({ op: 'send', vid: '12345', path, size: String(video.length), caption: 'test' });
                let job;
                for (let i = 0; i < 120 && !job; i++) {
                    [job] = (await readdir(join(dir, 'jobs'))).filter(name => name.endsWith('.json'));
                    if (!job) await delay(25);
                }
                assert.ok(job);
                if (mode === 'changed-size') await writeFile(path, video.subarray(0, 10));
                const chrome = start('chrome');
                chrome.send({ op: 'open', token: job.slice(0, -5) });
                const info = await chrome.read();
                if (mode === 'changed-size') {
                    assert.match(info.error, /大小已改变/);
                    assert.match((await edge.read()).error, /未接收完整/);
                    return;
                }
                assert.equal(info.size, video.length);
                chrome.send({ op: 'next' });
                const first = Buffer.from((await chrome.read()).bytes, 'base64');
                if (mode === 'interrupted') {
                    chrome.child.stdin.end();
                    assert.match((await edge.read()).error, /未接收完整/);
                    return;
                }
                chrome.send({ op: 'next' });
                const second = Buffer.from((await chrome.read()).bytes, 'base64');
                assert.deepEqual(Buffer.concat([first, second]), video);
                const receipt = edge.read();
                assert.equal(await Promise.race([receipt, delay(100, 'pending')]), 'pending');
                chrome.send({ op: 'received', size: String(video.length) });
                assert.equal((await chrome.read()).accepted, true);
                assert.deepEqual(await receipt, { accepted: true, size: video.length });
            });
        }
    } finally {
        for (const host of hosts) if (host.child.exitCode === null) host.child.kill();
        await Promise.all(hosts.map(host => host.closed));
        await rm(dir, { recursive: true, force: true });
    }
});
