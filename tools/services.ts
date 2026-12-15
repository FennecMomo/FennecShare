import path from 'node:path';
import fs from 'node:fs/promises';
import { loadPublisherConfig } from '../server/config.js';
import { publishUpdate, readUpdates, updateView } from '../server/services/updates.js';
const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
async function main() {
    if (args[0] !== 'publish-update') {
        console.log('node dist/tools/services.js publish-update --slug <slug> --file <original> --platform <windows|android|...> --version <version> [--channel stable] [--notes-file notes.txt]');
        return;
    }
    const slug = flag('--slug'), file = flag('--file'), platform = flag('--platform'), version = flag('--version');
    if (!slug || !file || !platform || !version)
        throw new Error('Missing slug/file/platform/version');
    const config = loadPublisherConfig();
    const result = await publishUpdate(config, slug, { filePath: path.resolve(file), fileName: path.basename(file), platform, version, channel: flag('--channel'), notes: flag('--notes-file') ? await fs.readFile(flag('--notes-file')!, 'utf8') : '' });
    console.log(JSON.stringify(result, null, 2));
    if (result.state === 'building') {
        for (;;) {
            await new Promise(r => setTimeout(r, 500));
            const state = (await readUpdates(config, slug)).find(r => r.id === result.id);
            if (state?.state !== 'building') {
                console.log(JSON.stringify(state ? updateView(state) : null, null, 2));
                if (state?.state !== 'ready')
                    process.exitCode = 1;
                break;
            }
        }
    }
}
main().catch(() => { console.error('更新发布未完成，请检查参数、文件、项目状态和发布记录'); process.exitCode = 1; });
