import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = process.cwd();
const source = path.join(root, 'docs/help');
const output = path.join(root, 'dist/help');
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const sha = text => createHash('sha256').update(text).digest('hex');
const reserved = new Set(['/help/all', '/help/index.json', '/help/schema.json']);
const pages = [];
async function discover(directory) {
    for (const item of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, item.name);
        if (item.isDirectory())
            await discover(file);
        else if (item.isFile() && item.name.endsWith('.md')) {
            const relative = path.relative(source, file).split(path.sep).join('/');
            if (!/^[a-z0-9][a-z0-9/-]*\.md$/.test(relative))
                throw new Error(`Invalid help page name: ${relative}`);
            const slug = relative.replace(/\.md$/, '').replace(/(^|\/)index$/, '');
            const url = slug ? `/help/${slug}` : '/help';
            if (reserved.has(url) || pages.some(p => p.url === url))
                throw new Error(`Duplicate/reserved help route: ${url}`);
            const body = (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
            const title = /^#\s+(.+)$/m.exec(body)?.[1];
            if (!title || !body.startsWith('# '))
                throw new Error(`Help page must start with a title: ${relative}`);
            const summary = body.split('\n').slice(1).find(line => line.trim() && !line.startsWith('#'))?.trim().slice(0, 200) ?? title;
            for (const match of body.matchAll(/\{\{([^}]+)\}\}/g))
                if (!['runtimeLimits', 'scopes', 'editableFields', 'enums'].includes(match[1]))
                    throw new Error(`Unknown help placeholder: ${match[1]}`);
            pages.push({ url, markdownUrl: url === '/help' ? '/help/index.md' : `${url}.md`, title, summary, file: relative, sha256: sha(body), body });
        }
    }
}
await discover(source);
pages.sort((a, b) => Number(b.url === '/help') - Number(a.url === '/help') || a.url.localeCompare(b.url, 'en'));
if (!pages.some(p => p.url === '/help'))
    throw new Error('Missing help overview');
const valid = new Set([...pages.map(p => p.url), ...reserved]);
for (const page of pages)
    for (const match of page.body.matchAll(/\]\((\/help(?:\/[a-z0-9/.\-]+)?)(?:#[^)]*)?\)/g)) {
        const canonical = match[1].replace(/\.md$/, '').replace(/\/index$/, '');
        if (!valid.has(match[1]) && !valid.has(canonical))
            throw new Error(`Broken help link in ${page.file}: ${match[1]}`);
    }
const content = createHash('sha256').update(String(pkg.version));
// Fingerprint this build's executable outputs and documentation, not Git state or private runtime data.
async function fingerprint(directory) {
    let items;
    try {
        items = await fs.readdir(directory, { withFileTypes: true });
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return;
        throw e;
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, item.name);
        if (item.isDirectory())
            await fingerprint(file);
        else if (item.isFile() && /\.(js|mjs|html|css|svg|json)$/.test(item.name)) {
            content.update(path.relative(root, file).split(path.sep).join('/'));
            content.update('\0');
            content.update(await fs.readFile(file));
            content.update('\0');
        }
    }
}
for (const directory of ['dist/server', 'dist/shared', 'dist/tools', 'dist/web', 'dist/integration'])
    await fingerprint(path.join(root, directory));
for (const page of pages) {
    content.update(page.url);
    content.update('\0');
    content.update(page.body);
    content.update('\0');
}
const manifest = { formatVersion: 1, product: 'Fennec Share', version: String(pkg.version), apiVersion: 1, buildId: content.digest('hex'), builtAt: new Date().toISOString(), pages: pages.map(({ body: _body, ...page }) => page) };
await fs.mkdir(output, { recursive: true });
for (const page of pages) {
    const target = path.join(output, page.file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, page.body);
}
await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`Built AI help: ${pages.length} pages, version ${manifest.version}, build ${manifest.buildId.slice(0, 12)}`);
