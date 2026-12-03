// Explicit offline publishing tool. Public sources are previously collected real
// QRNG records. New specimen keys stay in process memory and are never written.
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { generateKeyPair,createGenesis,createEvent,makeArchive,verifyArchive } from '../lib/protocol.mjs';
const root=resolve(import.meta.dirname,'..');
const sources=JSON.parse(await readFile(resolve(root,'.local/reference-sources.json'),'utf8'));
if(sources.length!==3)throw new Error('Three collected public sources are required.');
const manifest=[];await mkdir(resolve(root,'dist/references'),{recursive:true});
for(let index=0;index<3;index++){
  const pair=await generateKeyPair();
  const genesis=await createGenesis({source:sources[index],publicKey:pair.publicKey,nonce:randomBytes(32).toString('hex'),createdAt:new Date().toISOString()},pair.secretKey);
  let archive=makeArchive([genesis]);
  for(const type of ['TUN','WAKE']){const record=await createEvent({archive,type,createdAt:new Date().toISOString()},pair.secretKey);archive=makeArchive([...archive.records,record]);}
  pair.secretKey='';
  if(!(await verifyArchive(archive)).valid)throw new Error('Reference verification failed.');
  const file=`reference-${'abc'[index]}.json`;
  await writeFile(resolve(root,'dist/references',file),JSON.stringify(archive,null,2)+'\n');
  manifest.push({label:`Reference Specimen ${'ABC'[index]}`,file,id:archive.specimen_id,genesis_hash:genesis.record_hash});
}
await writeFile(resolve(root,'dist/references/index.json'),JSON.stringify(manifest,null,2)+'\n');
console.log('Generated three read-only, signed public reference archives. No signing keys were saved or application registration claimed.');
