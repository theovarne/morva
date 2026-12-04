import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildBrand } from './build-brand.mjs';
const root=resolve(import.meta.dirname,'..');
await mkdir(resolve(root,'dist/assets'),{recursive:true});
const metadata = await buildBrand();
for(const [entry,output] of [['dist/assets/ui-source.mjs','dist/assets/app.js'],['dist/assets/crypto-worker-source.mjs','dist/assets/crypto-worker.js']]) {
  await build({entryPoints:[resolve(root,entry)],outfile:resolve(root,output),bundle:true,format:'esm',platform:'browser',target:['es2022'],minify:true,legalComments:'linked',sourcemap:false,define:{'process.env.NODE_ENV':'"production"'}});
}
await import('./validate-quantum.mjs');
console.log(`${metadata.title} browser and worker bundles built (${metadata.preview?'preview / noindex':metadata.url}).`);
