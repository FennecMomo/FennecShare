import { build } from 'esbuild';
await build({ entryPoints:['tools/client/share-client.ts'],outfile:'dist/integration/client.mjs',bundle:true,platform:'node',target:'node22',format:'esm',legalComments:'none' });
