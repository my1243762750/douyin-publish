import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function openHost(exe, role) {
    const child = spawn(exe, [role], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(child, 'close');
    async function* frames() {
        let buffer = Buffer.alloc(0);
        for await (const chunk of child.stdout) {
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
                const end = 4 + buffer.readUInt32LE(0);
                yield JSON.parse(buffer.toString('utf8', 4, end));
                buffer = buffer.subarray(end);
            }
        }
    }
    const replies = frames();
    return { child, closed, read: async () => (await replies.next()).value, send(value) {
        const body = Buffer.from(JSON.stringify(value));
        const length = Buffer.alloc(4);
        length.writeUInt32LE(body.length);
        child.stdin.write(Buffer.concat([length, body]));
    } };
}

export async function compileTestHost(dir) {
    const compiler = join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const exe = join(dir, 'StudioHost.exe');
    const stub = join(dir, 'TestBrowser.exe');
    const compile = (...args) => {
        const result = spawnSync(compiler, ['/nologo', '/codepage:65001', ...args], { windowsHide: true });
        assert.equal(result.status, 0, result.error?.message || result.stdout?.toString());
    };
    compile('/reference:System.Web.Extensions.dll', '/out:' + exe, fileURLToPath(new URL('../bridge/StudioHost.cs', import.meta.url)));
    await writeFile(join(dir, 'TestBrowser.cs'), 'class TestBrowser { static void Main() {} }');
    compile('/out:' + stub, join(dir, 'TestBrowser.cs'));
    await writeFile(join(dir, 'config.json'), JSON.stringify({ edgeOrigin: 'edge', chromeOrigin: 'chrome',
        profile: 'Default', chrome: stub }));
    await mkdir(join(dir, 'jobs'));
    return exe;
}
