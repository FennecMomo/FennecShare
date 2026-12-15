import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { sha256File } from './hash.js';
const BLOCK = 65536;
async function readBlock(handle: fs.FileHandle, offset: number, length: number): Promise<Buffer> {
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
        const r = await handle.read(bytes, read, length - read, offset + read);
        if (!r.bytesRead)
            throw new Error('Unexpected end of file');
        read += r.bytesRead;
    }
    return bytes;
}
/** FAD1 wire format: gzip(FAD1, copy[1,int64LE offset,int32LE size] | literal[2,int32LE size,bytes], end[0]). */
export async function generateDelta(base: string, target: string, output: string): Promise<void> {
    const old = await fs.open(base, 'r');
    const next = await fs.open(target, 'r');
    try {
        const sourceSize = (await old.stat()).size, targetSize = (await next.stat()).size;
        const index = new Map<string, number>();
        const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
        for (let offset = 0; offset < sourceSize; offset += BLOCK) {
            const b = await readBlock(old, offset, Math.min(BLOCK, sourceSize - offset));
            index.set(`${b.length}:${digest(b)}`, offset);
        }
        async function* instructions() {
            yield Buffer.from('FAD1');
            for (let offset = 0; offset < targetSize; offset += BLOCK) {
                const bytes = await readBlock(next, offset, Math.min(BLOCK, targetSize - offset));
                const source = index.get(`${bytes.length}:${digest(bytes)}`);
                if (source !== undefined) {
                    const op = Buffer.alloc(13);
                    op[0] = 1;
                    op.writeBigInt64LE(BigInt(source), 1);
                    op.writeInt32LE(bytes.length, 9);
                    yield op;
                }
                else {
                    const op = Buffer.alloc(5);
                    op[0] = 2;
                    op.writeInt32LE(bytes.length, 1);
                    yield op;
                    yield bytes;
                }
            }
            yield Buffer.from([0]);
        }
        await pipeline(Readable.from(instructions()), createGzip({ level: 6 }), createWriteStream(output, { flags: 'wx' }));
    }
    finally {
        await old.close();
        await next.close();
    }
}
export async function applyDelta(base: string, patch: string, output: string, expectedSize: number, expectedHash: string, signal?: AbortSignal): Promise<void> {
    const tmp = `${output}.${randomBytes(6).toString('hex')}.tmp`;
    const old = await fs.open(base, 'r');
    const out = await fs.open(tmp, 'wx');
    const stream = createReadStream(patch).pipe(createGunzip());
    const iterator = stream[Symbol.asyncIterator]();
    let pending = Buffer.alloc(0);
    let written = 0;
    async function read(n: number): Promise<Buffer> {
        const pieces: Buffer[] = [];
        let remaining = n;
        while (remaining) {
            if (!pending.length) {
                const r = await iterator.next();
                if (r.done)
                    throw new Error('Truncated FAD1 patch');
                pending = Buffer.from(r.value);
            }
            const count = Math.min(remaining, pending.length);
            pieces.push(pending.subarray(0, count));
            pending = pending.subarray(count);
            remaining -= count;
        }
        return Buffer.concat(pieces, n);
    }
    try {
        const baseSize = (await old.stat()).size;
        if ((await read(4)).toString() !== 'FAD1')
            throw new Error('Unsupported delta format');
        for (;;) {
            if (signal?.aborted)
                throw new Error('Cancelled');
            const op = (await read(1))[0];
            if (op === 0)
                break;
            if (op !== 1 && op !== 2)
                throw new Error('Invalid FAD1 operation');
            let offset = 0;
            if (op === 1) {
                const value = (await read(8)).readBigInt64LE();
                if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
                    throw new Error('Invalid copy offset');
                offset = Number(value);
            }
            const length = (await read(4)).readInt32LE();
            if (length <= 0 || written + length > expectedSize || (op === 1 && offset + length > baseSize))
                throw new Error('Invalid delta length');
            for (let cursor = 0; cursor < length; cursor += BLOCK) {
                const count = Math.min(BLOCK, length - cursor);
                await out.writeFile(op === 1 ? await readBlock(old, offset + cursor, count) : await read(count));
            }
            written += length;
        }
        if (pending.length || !(await iterator.next()).done || written !== expectedSize)
            throw new Error('Delta output length mismatch');
        await out.close();
        if (await sha256File(tmp) !== expectedHash)
            throw new Error('Delta reconstructed hash mismatch');
        await fs.rename(tmp, output);
    }
    finally {
        stream.destroy();
        await old.close();
        await out.close();
        await fs.rm(tmp, { force: true });
    }
}
