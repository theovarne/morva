import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const root=resolve(import.meta.dirname,'..');
await mkdir(resolve(root,'dist/assets'),{recursive:true});
for(const [entry,output] of [['dist/assets/ui-source.mjs','dist/assets/app.js'],['dist/assets/crypto-worker-source.mjs','dist/assets/crypto-worker.js']]) {
  await build({entryPoints:[resolve(root,entry)],outfile:resolve(root,output),bundle:true,format:'esm',platform:'browser',target:['es2022'],minify:true,legalComments:'linked',sourcemap:false,define:{'process.env.NODE_ENV':'"production"'}});
}
const manifest=JSON.parse(await readFile(resolve(root,'dist/site.webmanifest'),'utf8'));
manifest.name='MILONO';manifest.short_name='MILONO';manifest.description='Quantum Life Archive. Quantum-born. Identity endures.';
await writeFile(resolve(root,'dist/site.webmanifest'),JSON.stringify(manifest,null,2)+'\n');
await import('./validate-quantum.mjs');
console.log('MILONO Quantum Life Archive browser and worker bundles built.');
