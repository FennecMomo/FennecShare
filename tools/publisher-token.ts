import fs from 'node:fs/promises';
import path from 'node:path';
import { loadPublisherConfig } from '../server/config.js';
import { issueToken, readTokens, publicPolicy, revokeToken, validatePolicy } from '../server/publisher/tokens.js';

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
async function main(): Promise<void> {
  const { dataDir } = loadPublisherConfig();
  if (args[0] === 'issue') {
    const policy = flag('--policy'); const out = flag('--out');
    if (!policy || !out) throw new Error('issue 需要 --policy policy.json --out token.txt；不会向终端输出密钥');
    const parsed = validatePolicy(JSON.parse(await fs.readFile(policy, 'utf8')));
    const target = path.resolve(out);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const handle = await fs.open(target, 'wx', 0o600);
    let issuedId: string | undefined;
    try {
      const result = await issueToken(dataDir, parsed);
      issuedId = result.record.id;
      await handle.writeFile(`${result.token}\n`);
      console.log(JSON.stringify({ ...publicPolicy(result.record), tokenFile: target }, null, 2));
    } catch (error) {
      if (issuedId) await revokeToken(dataDir, issuedId);
      await handle.close();
      await fs.rm(target, { force: true });
      throw error;
    } finally { await handle.close(); }
  } else if (args[0] === 'list') {
    console.log(JSON.stringify((await readTokens(dataDir)).map(publicPolicy), null, 2));
  } else if (args[0] === 'revoke' && flag('--id')) {
    await revokeToken(dataDir, flag('--id')!); console.log('令牌已撤销');
  } else {
    console.log('node dist/tools/publisher-token.js issue --policy policy.json --out token.txt\nnode dist/tools/publisher-token.js list\nnode dist/tools/publisher-token.js revoke --id <id>');
    if (args[0] && args[0] !== '--help') process.exitCode = 2;
  }
}
main().catch(() => { console.error('令牌操作失败：请检查策略格式、参数、文件权限及输出文件是否已存在。'); process.exitCode = 1; });
