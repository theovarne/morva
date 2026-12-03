import { ArchiveController, easternTime, shortHash, bytesOf } from './archive-store-source.mjs';
import { ArchiveVisuals } from './visuals-source.mjs';
import { SITE_CONFIG } from './site-config.js';
import { validateMintAccount, createRpcClient, explorerUrl } from '../../lib/solana.mjs';

const byId = id => document.getElementById(id);
const text = (id,value) => { const node=byId(id); if(node) node.textContent=value ?? '—'; };
const controller=new ArchiveController();
let ledgerIndex=0,selectedTrace='source',fingerprintKey='',selectedByte=0,dialogMode='create',keyFile=null,lastExport=null;
const labels={schema:'Archive format',body:'Public body reproduced',identity:'Birth identity',known_identity:'Known identity anchor',record_hashes:'Signed content hashes',signatures:'Record signature',history:'History linked',ownership:'Wallet ownership proof',registry:'Latest registered with MILONO',checkpoint:'Solana checkpoint'};
const appendTerminal=(message,error=false)=>{
  const line=document.createElement('div');line.className='terminal-entry'+(error?' is-error':'');line.textContent=message;
  const output=byId('terminal-output');output.append(line);while(output.children.length>100)output.firstElementChild.remove();output.scrollTop=output.scrollHeight;
};
const run=async operation=>{try{return await operation();}catch(error){controller.emit(error.message);appendTerminal(error.message,true);return null;}};
function details(node,rows) {
  node.replaceChildren();
  for(const [label,value] of rows){const row=document.createElement('div'),term=document.createElement('dt'),detail=document.createElement('dd');term.textContent=label;detail.textContent=value ?? '—';row.append(term,detail);node.append(row);}
}
function signatureStatus(verification) { const check=verification?.checks.find(item=>item.id==='signatures');return check?.status==='pass'?'Signature valid':check?.status==='fail'?'Signature invalid':'Not checked'; }
function eventSize(record) { return record?bytesOf(record):0; }
function inspectTrace(key=selectedTrace) {
  selectedTrace=key;
  const {archive,current,record,body}=controller.state();if(!archive)return;
  const genesis=archive.records[0],source=genesis.payload.data.source,publicKey=genesis.payload.data.public_key;
  const registry=current.registeredHead;
  const entries={
    source:[['provider',source.provider_name],['endpoint',source.endpoint_id],['collected / Eastern',easternTime(source.collected_at)],['collected / UTC',source.collected_at],['collection id',source.collection_id],['provider receipt',source.provider_receipt?JSON.stringify(source.provider_receipt):'No independent device receipt supplied']],
    sample:[['public sample',source.sample_bytes],['sample SHA-256',source.sample_digest],['length','32 bytes'],['use','Public body generation only; never a secret key']],
    key:[['algorithm',genesis.payload.data.algorithm],['fixed public key',publicKey],['fingerprint',genesis.payload.signer_key_id],['signing authority',controller.state().unlocked?'Matching key unlocked on this device':'No unlocked signing key']],
    identity:[['specimen id',archive.specimen_id],['birth nonce',genesis.payload.data.creation_nonce],['genesis hash',genesis.record_hash],['association','Algorithm, public key and independent creation nonce']],
    body:[['rule',body?.schema_version],['KDF','HKDF-SHA-256'],['salt','MILONO Quantum Life Archive / Body Schema v1'],['info','milono/body/v1'],['body digest',genesis.payload.body_digest]],
    fingerprint:[['vector','256 public bytes'],['selected byte',selectedByte],['value',body?.vector[selectedByte]],['digest',body?.digest],['entropy scope','Expansion is deterministic; it does not add independent entropy']],
    genesis:[['created / Eastern',easternTime(genesis.payload.created_at)],['record hash',genesis.record_hash],['state',genesis.payload.state],['signature bytes',genesis.envelope.signature.length/2],['view',current.reference?'Reference Specimen / read-only':current.draft?'Creation draft / not registered':'Device archive']],
    signature:[['result',signatureStatus(current.verification)],['algorithm',record.envelope.algorithm],['signature bytes',record.envelope.signature.length/2],['signed content','RFC 8785 canonical payload with milono/record/v1 context'],['record hash',record.record_hash]],
    head:[['application head',registry?.record_hash || 'Not checked'],['registered / Eastern',easternTime(registry?.registered_at)],['archive head',record.record_hash],['latest registered',registry?.record_hash===record.record_hash?'Matches this archive':'Not established by offline verification']],
    checkpoint:[['network','Solana devnet'],['attachments',archive.checkpoints.length],['fresh RPC check',current.freshCheckpoint?.status || 'Not checked'],['transaction',current.checkpointPending?.signature || 'Not submitted'],['block time / Eastern',easternTime(archive.checkpoints.find(checkpoint=>checkpoint.signature===current.checkpointPending?.signature)?.block_time)],['confirmation / Eastern',easternTime(archive.checkpoints.find(checkpoint=>checkpoint.signature===current.checkpointPending?.signature)?.confirmed_at)],['scope','Selected record hash and expected wallet memo; not full SLH-DSA on-chain verification']],
  };
  text('trace-inspector-title',key.toUpperCase());details(byId('trace-inspector-data'),entries[key] || []);
  document.querySelectorAll('[data-trace]').forEach(node=>node.classList.toggle('is-selected',node.dataset.trace===key));
}
function inspectByte(index) {
  const body=controller.state().body;if(!body)return;selectedByte=index;
  const value=body.vector[index];document.querySelector('.weight-index').textContent=`GENOME[${index}]`;
  text('weight-value',`${value} / 0x${value.toString(16).padStart(2,'0')}`);text('weight-layer',(value/255).toFixed(5));text('weight-origin',`HKDF byte ${index}`);text('weight-stability',shortHash(controller.state().archive.records[0].payload.data.source.sample_digest));
  [...byId('fingerprint-grid').children].forEach((node,i)=>{node.classList.toggle('is-locked',i===index);node.setAttribute('aria-pressed',String(i===index));});
}
function renderFingerprint(body) {
  if(!body)return;
  if(body.digest!==fingerprintKey){
    fingerprintKey=body.digest;selectedByte=0;
    const buttons=body.vector.map((value,index)=>{const button=document.createElement('button');button.type='button';button.className='weight-cell';button.setAttribute('aria-label',`Genome byte ${index}: ${value}`);button.style.setProperty('--cell',String(12+value/255*88));button.addEventListener('pointerenter',()=>inspectByte(index));button.addEventListener('focus',()=>inspectByte(index));button.addEventListener('click',()=>inspectByte(index));button.addEventListener('keydown',event=>{const step={ArrowRight:1,ArrowLeft:-1,ArrowDown:16,ArrowUp:-16}[event.key];if(step){event.preventDefault();byId('fingerprint-grid').children[(index+step+256)%256].focus();}});return button;});
    byId('fingerprint-grid').replaceChildren(...buttons);
  }
  inspectByte(selectedByte);text('fingerprint-root',shortHash(body.digest));text('fingerprint-size','256 bytes');text('fingerprint-rule',body.schema_version);text('fingerprint-source',shortHash(controller.state().archive.records[0].payload.data.source.sample_digest));
  const counts=new Map();body.vector.forEach(value=>counts.set(value,(counts.get(value)||0)+1));let distribution=0;for(const count of counts.values()){const p=count/256;distribution-=p*Math.log2(p);}
  text('body-entropy',`${distribution.toFixed(3)} bits / byte`);text('body-variance',body.vector[selectedByte]);text('body-drift',shortHash(body.digest,8));
}
function renderLedger(archive) {
  ledgerIndex=Math.max(0,Math.min(ledgerIndex,archive.records.length-1));
  const strip=byId('ledger-strip');
  const signature=archive.records.map(record=>record.record_hash).join('');
  if(strip.dataset.records!==signature){
    strip.dataset.records=signature;
    const entries=[];
    archive.records.forEach((record,index)=>{
      if(index){const link=document.createElement('button');link.type='button';link.className='ledger-link';link.setAttribute('aria-label',`Inspect signed link ${index-1} to ${index}`);link.title=record.payload.previous_record_hash;link.addEventListener('click',()=>{ledgerIndex=index;renderLedger(archive);});entries.push(link);}
      const button=document.createElement('button');button.type='button';button.className='ledger-block';const title=document.createElement('span'),detail=document.createElement('small');title.textContent=`#${record.payload.sequence} ${record.payload.record_type}`;detail.textContent=record.payload.state;button.append(title,detail);button.addEventListener('click',()=>{ledgerIndex=index;renderLedger(archive);});entries.push(button);
    });strip.replaceChildren(...entries);
  }
  [...strip.querySelectorAll('.ledger-block')].forEach((node,index)=>node.classList.toggle('is-selected',index===ledgerIndex));
  const record=archive.records[ledgerIndex],p=record.payload;
  text('transition-number',`#${p.sequence}`);text('transition-time',easternTime(p.created_at));text('transition-state',`${p.record_type} → ${p.state}`);text('transition-sensor',p.specimen_id);text('transition-weight',p.body_digest);text('transition-previous',p.previous_record_hash || 'Genesis / no predecessor');text('transition-current',record.record_hash);text('transition-genesis',p.genesis_record_hash || 'This genesis record');text('transition-algorithm',record.envelope.algorithm);
  text('checkpoint-target',`Selected checkpoint: #${p.sequence} ${p.record_type} · Solana devnet · ${record.record_hash}`);
  byId('ledger-previous').disabled=ledgerIndex===0;byId('ledger-next').disabled=ledgerIndex===archive.records.length-1;
}
function render() {
  const state=controller.state(),{current,archive,record,body,wallet,busy,health}=state;
  text('operation-status',state.message);text('wallet-status',wallet.connected?`SOLANA DEVNET · ${wallet.walletName} · ${shortHash(wallet.address,8)}`:'SOLANA DEVNET · WALLET DISCONNECTED');
  byId('connect-wallet').textContent=wallet.connected?'Disconnect wallet':'Connect wallet';
  document.querySelectorAll('.archive-actions button,[data-reference],#create-specimen,#dialog-submit').forEach(button=>button.disabled=busy);
  if(!archive||!record)return;
  const verification=current.verification;
  const pending=current.draft || current.uncertain || current.saveUnconfirmed;
  const lifecycle=pending?'PENDING':record.payload.state;document.body.dataset.lifecycle=lifecycle;
  text('live-state',current.draft?'DRAFT':current.uncertain||current.saveUnconfirmed?'CHECKING SUBMISSION':record.payload.state);
  text('specimen-label',`${current.reference?'Reference Specimen':current.draft?'Creation draft':'My Specimen'} / ${archive.specimen_id.slice(-8).toUpperCase()}`);
  document.querySelector('.live-specimen .module-meta').textContent=current.reference?'REFERENCE ARCHIVE / READ ONLY':current.draft?'NOT YET COMMITTED':'SIGNED ARCHIVE';
  text('live-identity',archive.specimen_id);text('live-epoch',record.payload.sequence);text('live-source',archive.records[0].payload.data.source.provider_name);text('live-weight-root',shortHash(record.payload.body_digest));text('live-signature',signatureStatus(verification));text('live-last-transition',easternTime(record.payload.created_at));text('live-view',current.reference?'Reference / read-only':current.draft?'Pending registration':'Device + registered copy');
  text('live-signal',current.draft?'CREATION DRAFT / NOT REGISTERED':record.payload.state==='TUN'?'SEALED SNAPSHOT':'SIGNED ACTIVE STATE');
  document.querySelector('.body-stage').dataset.state=record.payload.state.toLowerCase();
  renderFingerprint(body);renderLedger(archive);inspectTrace();
  text('metabolism-reserve',`${bytesOf(archive).toLocaleString('en-US')} bytes`);text('metrics-signatures',`${verification?.signatureBytes?.toLocaleString('en-US') || '—'} bytes`);text('metabolism-current',verification?`${verification.durationMs.toFixed(1)} ms`:'Not measured');text('metabolism-average',archive.records.length);text('metabolism-mode',controller.activities[0]?.message || 'Archive opened');
  text('proof-commitment',shortHash(archive.records[0].record_hash));text('proof-weight-root',shortHash(record.payload.body_digest));text('proof-public-key',shortHash(archive.records[0].payload.data.public_key));text('proof-result',signatureStatus(verification));
  const headMatches=current.registeredHead?.record_hash===record.record_hash;
  text('registry-result',headMatches?'Latest registered with MILONO':current.draft?'Not registered':'Not checked');
  text('checkpoint-result',current.freshCheckpoint?.status==='confirmed'?`Solana checkpoint confirmed / ${shortHash(current.checkpointPending?.recordHash || current.checkedCheckpoint?.recordHash)}`:archive.checkpoints.length?'Receipt attached / RPC not checked':'No confirmed checkpoint');
  byId('proof-sequence').replaceChildren(...(verification?.checks || []).map(check=>{const li=document.createElement('li');li.dataset.status=check.status;li.textContent=`${labels[check.id]||check.id}: ${check.status==='pass'?'PASS':check.status==='fail'?'FAIL':'NOT CHECKED'} · ${check.message}`;return li;}));
  text('comparison-name',current.reference?'Reference Specimen / read-only':current.draft?'Creation draft':'My Specimen');text('comparison-identity',archive.specimen_id);text('comparison-variance',easternTime(archive.records[0].payload.data.source.collected_at));text('comparison-stability',shortHash(record.payload.body_digest));text('comparison-bias',archive.records.length);text('comparison-efficiency',bytesOf(archive).toLocaleString('en-US'));
  document.querySelectorAll('[data-reference]').forEach(button=>button.setAttribute('aria-selected',String(controller.references[Number(button.dataset.reference)]?.id===current.id)));
  byId('tamper-position').max=String(Math.max(0,archive.records.length-1));
  text('device-copy',current.savedAt?`Read back ${easternTime(current.savedAt)}`:current.reference?'Reference file / no device claim':'Not saved');text('application-copy',headMatches?`Registered ${easternTime(current.registeredHead.registered_at)}`:current.draft?'Not registered':'Not checked');text('export-status',lastExport || 'Not exported in this session');text('key-status',state.unlocked?'Matching signing key unlocked on this device':current.encryptedKey?'Encrypted key saved / locked':'No encrypted signing key on this device');
  const list=byId('archive-list');list.replaceChildren();
  if(!state.items.length){const p=document.createElement('p');p.className='module-intro';p.textContent='No personal specimen is saved on this device.';list.append(p);}
  for(const item of state.items){const button=document.createElement('button');button.type='button';button.setAttribute('aria-current',String(item.id===current.id));button.textContent=`${item.draft?'DRAFT':item.archive.records.at(-1).payload.state} · ${shortHash(item.id,10)} · ${item.archive.records.length} signed events`;button.addEventListener('click',()=>run(()=>controller.select(item.id)));list.append(button);}
  const canSign=state.unlocked&&!current.reference&&!pending&&!current.pending;
  byId('seal-button').disabled=busy||!canSign||record.payload.state!=='ACTIVE';byId('wake-button').disabled=busy||!canSign||record.payload.state!=='TUN';
  byId('anchor-checkpoint').disabled=busy||current.reference||pending||Boolean(current.pending)||!headMatches||!wallet.connected||wallet.address!==archive.ownership_proofs[0]?.payload.wallet||['approval_pending','pending','status_unknown'].includes(wallet.checkpoint?.status);
  const checkpointEvidence=current.checkpointPending || current.checkedCheckpoint || archive.checkpoints.at(-1);
  byId('check-checkpoint').disabled=busy||!checkpointEvidence?.signature;
  const explorer=byId('checkpoint-explorer');explorer.hidden=!checkpointEvidence?.signature;if(checkpointEvidence?.signature)explorer.href=explorerUrl(checkpointEvidence.signature);
  if(current.checkpointPending && current.freshCheckpoint?.status!=='confirmed')text('checkpoint-result',`${current.checkpointPending.status.replaceAll('_',' ')} · ${current.checkpointPending.reason || 'Check original transaction'}`);
  text('creation-availability',health?.registry?.available?'A compatible Solana wallet is required to register your specimen.':'New registrations are currently unavailable. Explore or verify a public archive.');
  byId('export-key').disabled=busy||!current.encryptedKey;
  text('status-format',archive.schema_version);text('status-source',easternTime(archive.records[0].payload.data.source.collected_at));text('status-saved',easternTime(current.savedAt));text('status-check',verification?`${signatureStatus(verification)} / ${verification.durationMs.toFixed(1)} ms`:'Not checked');text('status-network','Solana devnet');text('status-registry',health?.registry?.available?'Available':'Currently unavailable');
}
const visuals=new ArchiveVisuals(controller);
controller.addEventListener('change',render);

function openKeyDialog(mode) {
  dialogMode=mode;const create=mode==='create';
  text('dialog-title',create?'Create Specimen':'Unlock signing key');text('dialog-description',create?'A source sample shapes the public body. Your independent specimen key is encrypted locally before ownership registration.':'Only a matching encrypted key backup can restore this specimen’s signing authority.');
  text('dialog-submit',create?'Create and register':'Unlock and synchronize');text('dialog-feedback','');byId('key-password').value='';byId('save-consent').checked=false;byId('save-consent').required=create;byId('save-consent-label').hidden=!create;
  byId('action-dialog').showModal();
}
function connectWallet() {
  const wallets=controller.wallet.discover();const choices=byId('wallet-choices');choices.replaceChildren();
  const entries=Array.isArray(wallets)?wallets:controller.wallet.getState().availableWallets;
  for(const wallet of entries){const button=document.createElement('button');button.className='lab-button';button.textContent=wallet.name || wallet.walletName || 'Solana wallet';button.addEventListener('click',()=>run(async()=>{text('wallet-feedback','Approve the Solana connection in your wallet…');await controller.wallet.connect(wallet.id || wallet.name);byId('wallet-dialog').close();controller.emit('Solana wallet connected. Network: devnet.');}));choices.append(button);}
  text('wallet-feedback',entries.length?'Choose an available Solana wallet.':'No compatible Solana wallet was detected. Open this page in a wallet-enabled browser, then try again.');byId('wallet-dialog').showModal();
}
byId('connect-wallet').addEventListener('click',()=>run(async()=>{if(controller.wallet.getState().connected){await controller.wallet.disconnect();controller.emit('Wallet disconnected. Your encrypted archive remains on this device.');}else connectWallet();}));
byId('create-specimen').addEventListener('click',()=>{if(controller.health && !controller.health.registry?.available){controller.emit('New registrations are currently unavailable. Your existing archives can still be explored and verified.');return;}if(!controller.wallet.getState().connected)connectWallet();else openKeyDialog('create');});
byId('explore-specimen').addEventListener('click',()=>run(async()=>{if(controller.references[0])await controller.select(controller.references[0].id);byId('live-title').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});}));
document.querySelector('.dialog-close').addEventListener('click',()=>byId('action-dialog').close());document.querySelector('.wallet-close').addEventListener('click',()=>byId('wallet-dialog').close());
byId('action-dialog').addEventListener('close',()=>{byId('key-password').value='';keyFile=null;});
byId('action-form').addEventListener('submit',event=>{event.preventDefault();run(async()=>{const password=byId('key-password').value;try{if(dialogMode==='create')await controller.create(password);else await controller.unlock(password,keyFile || undefined);byId('action-dialog').close();}catch(error){text('dialog-feedback',error.message);throw error;}finally{byId('key-password').value='';}});});
byId('seal-button').addEventListener('click',()=>run(()=>controller.transition('TUN')));byId('wake-button').addEventListener('click',()=>run(()=>controller.transition('WAKE')));
byId('verify-proof').addEventListener('click',()=>run(()=>controller.verify()));byId('check-latest').addEventListener('click',()=>run(()=>controller.refreshRegisteredHead()));
byId('retry-submission').addEventListener('click',()=>run(()=>controller.retry()));
byId('export-archive').addEventListener('click',()=>run(async()=>{controller.exportPublic();lastExport=easternTime(new Date().toISOString());render();}));
byId('export-key').addEventListener('click',()=>run(()=>controller.exportBackup()));byId('lock-key').addEventListener('click',()=>run(()=>controller.lock()));byId('unlock-key').addEventListener('click',()=>openKeyDialog('unlock'));
byId('import-archive').addEventListener('click',()=>byId('archive-file').click());byId('import-key').addEventListener('click',()=>byId('key-file').click());
byId('archive-file').addEventListener('change',event=>run(async()=>{const file=event.target.files[0];if(!file)return;if(file.size>10*1024*1024)throw new Error('Archive exceeds the 10 MiB limit.');await controller.importPublic(await file.text());event.target.value='';}));
byId('key-file').addEventListener('change',event=>run(async()=>{const file=event.target.files[0];if(!file)return;if(file.size>16384)throw new Error('Key backup exceeds the supported size.');const backup=await file.text();openKeyDialog('unlock');keyFile=backup;event.target.value='';}));
byId('anchor-checkpoint').addEventListener('click',()=>run(()=>controller.anchor(controller.state().archive?.records[ledgerIndex]?.record_hash)));
byId('check-checkpoint').addEventListener('click',()=>run(()=>controller.checkCheckpoint()));
for(const node of document.querySelectorAll('[data-trace]'))node.addEventListener('click',()=>inspectTrace(node.dataset.trace));
for(const node of document.querySelectorAll('[data-reference]'))node.addEventListener('click',()=>run(()=>controller.select(controller.references[Number(node.dataset.reference)]?.id)));
byId('ledger-previous').addEventListener('click',()=>{ledgerIndex--;renderLedger(controller.state().archive);});byId('ledger-next').addEventListener('click',()=>{ledgerIndex++;renderLedger(controller.state().archive);});
byId('tamper-position').addEventListener('input',event=>text('tamper-position-output',event.target.value));
for(const button of document.querySelectorAll('[data-tamper]'))button.addEventListener('click',()=>run(async()=>{text('chamber-message','Checking the modified copy…');const result=await controller.tamper(button.dataset.tamper,Number(byId('tamper-position').value));text('survival-integrity',result.valid?'Accepted':'Rejected');text('survival-stability',result.checks.filter(check=>check.status==='fail').map(check=>check.id).join(', ') || 'None');text('survival-margin','Unchanged');text('survival-state',controller.state().record.payload.state);text('chamber-message',result.checks.filter(check=>check.status==='fail').map(check=>check.message).join(' · ') || 'No failure detected.');}));
for(const [index,node] of [...document.querySelectorAll('.states .snode')].entries()){node.setAttribute('role','button');node.setAttribute('tabindex','0');node.setAttribute('aria-label',index===0?'Wake specimen':index===1?'Seal specimen':'Check an invalid archive copy');const activate=()=>run(()=>index===0?controller.transition('WAKE'):index===1?controller.transition('TUN'):controller.tamper('signature'));node.addEventListener('click',activate);node.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();activate();}});}

const commands={
  help:async()=>appendTerminal('status · inspect source|identity|body|history · create · seal · verify · wake · export · connect · anchor · lock'),
  status:async()=>{const s=controller.state();appendTerminal(`${s.current?.reference?'REFERENCE / READ ONLY':s.current?.draft?'DRAFT':'REGISTERED VIEW'} / ${s.archive?.specimen_id || 'no archive'} / ${s.record?.payload.state || 'not opened'} / ${s.archive?.records.length || 0} signed events / Solana devnet`);},
  create:async()=>{if(!controller.wallet.getState().connected)connectWallet();else openKeyDialog('create');},
  seal:()=>controller.transition('TUN'),
  'enter tun':()=>controller.transition('TUN'),
  verify:async()=>{const result=await controller.verify();appendTerminal(result.valid?'Signature valid / history linked; registry and checkpoint are separate checks.':result.failures.map(failure=>failure.message).join(' · '));},
  wake:()=>controller.transition('WAKE'),export:async()=>controller.exportPublic(),connect:async()=>connectWallet(),anchor:()=>controller.anchor(),lock:()=>controller.lock(),
};
byId('terminal-form').addEventListener('submit',event=>{event.preventDefault();const command=byId('terminal-input').value.trim().toLowerCase();byId('terminal-input').value='';if(!command)return;const recognized=Object.hasOwn(commands,command)||/^inspect (source|identity|body|history)$/.test(command);appendTerminal(recognized?`milono@archive:~$ ${command}`:'milono@archive:~$ [unrecognized command]');run(async()=>{if(command.startsWith('inspect ')){const type=command.slice(8),s=controller.state();const values={source:s.archive?.records[0].payload.data.source,identity:{specimen_id:s.archive?.specimen_id,public_key:s.archive?.records[0].payload.data.public_key,genesis_hash:s.archive?.records[0].record_hash},body:s.body,history:s.archive?.records.map(record=>({sequence:record.payload.sequence,type:record.payload.record_type,record_hash:record.record_hash}))};if(!Object.hasOwn(values,type))throw new Error('Supported inspections: source, identity, body, history.');appendTerminal(JSON.stringify(values[type],null,2));}else if(Object.hasOwn(commands,command))await commands[command]();else throw new Error('Unknown command. Type help. Passwords belong only in the encrypted-key dialog.');});});

text('contract-address','');
if(SITE_CONFIG.ca) run(async()=>{const checked=await validateMintAccount({rpc:createRpcClient(),address:SITE_CONFIG.ca,network:SITE_CONFIG.network});if(checked.valid)text('contract-address',SITE_CONFIG.ca);});
// A compatibility read API exposes public state only, never plaintext key material.
window.Milono=Object.freeze({getArchive:()=>structuredClone(controller.state().archive),getState:()=>({specimenId:controller.state().archive?.specimen_id,state:controller.state().record?.payload.state,reference:Boolean(controller.state().current?.reference),busy:controller.busy}),verify:()=>controller.verify()});
run(async()=>{await controller.initialize();const route=location.pathname.match(/^\/specimen\/(milono:[a-f0-9]{64})$/);if(route)await controller.openRegistered(route[1]);if(location.pathname==='/verify')byId('proof-title').scrollIntoView();});
