import { readFile,access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { verifyArchive } from '../lib/protocol.mjs';
import { SITE_CONFIG } from '../dist/assets/site-config.js';
const root=resolve(import.meta.dirname,'..');
const html=await readFile(resolve(root,'dist/index.html'),'utf8');
for(const file of ['dist/assets/app.js','dist/assets/crypto-worker.js','dist/assets/styles.css','dist/brand/qunorin-mark.png','api/quantum.mjs','lib/protocol.mjs','lib/solana.mjs','vercel.json'])await access(resolve(root,file));
for(const text of [SITE_CONFIG.name,SITE_CONFIG.tagline,'id="contract-address"></span>','Genome fingerprint','My Archive','Signature verifier'])if(!html.includes(text))throw new Error('Missing UI marker: '+text);
for(const destination of [SITE_CONFIG.x,SITE_CONFIG.github].filter(Boolean))if(!html.includes(destination))throw new Error('Missing configured public destination.');
if(!SITE_CONFIG.x && /href="https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//.test(html))throw new Error('Unconfigured X destination.');
if(!SITE_CONFIG.github && /href="https:\/\/github\.com\//.test(html))throw new Error('Unconfigured GitHub destination.');
if((html.match(/id="contract-address"/g)||[]).length!==1)throw new Error('The homepage must have one CA slot.');
for(const text of ['SIMULATED PASS','LOCAL PASS','218,441','SimulationProvider','Groth16','99.998%','did:morva'])if(html.includes(text))throw new Error('Retired simulated UI marker: '+text);
const references=JSON.parse(await readFile(resolve(root,'dist/references/index.json'),'utf8'));
for(const item of references){const archive=JSON.parse(await readFile(resolve(root,'dist/references',item.file),'utf8'));const check=await verifyArchive(archive,{expectedSpecimenId:item.id,expectedGenesisHash:item.genesis_hash});if(!check.valid)throw new Error('Reference archive invalid: '+item.file);}
console.log(`${SITE_CONFIG.name} validation passed: ${references.length} real signed reference archives, one CA slot, browser worker and API sources.`);
