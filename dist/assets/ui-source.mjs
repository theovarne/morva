import { ArchiveController, ViewOperation, easternTime, shortHash, bytesOf } from './archive-store-source.mjs';
import { ArchiveVisuals } from './visuals-source.mjs';
import { SITE_CONFIG } from './site-config.js';
import { validateMintAccount, createRpcClient, explorerUrl } from '../../lib/solana.mjs';

const byId = id => document.getElementById(id);
const text = (id,value) => { const node=byId(id); if(node) node.textContent=value ?? '—'; };
const controller=new ArchiveController();
let ledgerIndex=0,selectedTrace='source',fingerprintKey='',selectedByte=0,dialogMode='create',keyFile=null;
let activeOperation=null,ledgerIdentity='',ledgerFollowLatest=false,selectionPinned=false,selectionNode=0,walletReturnScope='creation';
let feedbackView=-1;
const exportsByHead=new Map();
const eventLabel=type=>({GENESIS:'Birth',TUN:'Enter Tun',WAKE:'Wake Specimen'}[type] || type);
const exportBytes=archive=>new TextEncoder().encode(JSON.stringify(archive,null,2)).length;
const labels={schema:'Archive format',body:'Public body reproduced',identity:'Birth identity',known_identity:'Known identity anchor',record_hashes:'Signed content hashes',signatures:'Record signature',history:'History linked',ownership:'Wallet ownership proof',registry:`Latest registered with ${SITE_CONFIG.name}`,checkpoint:'Solana checkpoint'};
const appendTerminal=(message,error=false)=>{
  const line=document.createElement('div');line.className='terminal-entry'+(error?' is-error':'');line.textContent=message;
  const output=byId('terminal-output');output.append(line);while(output.children.length>100)output.firstElementChild.remove();output.scrollTop=output.scrollHeight;
};
function feedback(scope,phase,message,next='') {
  if(scope==='terminal'){if(message)appendTerminal(message,phase==='error');if(next)appendTerminal(`Next: ${next}`);return;}
  const node=byId(`${scope}-feedback`);if(!node)return;
  node.dataset.phase=phase;node.replaceChildren(document.createTextNode(message || ''));
  if(next){const hint=document.createElement('span');hint.className='feedback-next';hint.textContent=`Next: ${next}`;node.append(hint);}
  if(byId('action-dialog').open&&((scope==='creation'&&dialogMode==='create')||(scope==='key'&&dialogMode==='unlock')))text('dialog-feedback',message);
}
function recoveryHint() {
  const item=controller.state().current;
  if(item?.pending || item?.uncertain)return 'Use Retry / synchronize in My Archive to check the same signed submission.';
  if(item?.draft)return 'Your draft is retained in My Archive. Retry ownership when ready.';
  return 'Your saved archive is unchanged. Review the condition and try again.';
}
async function run(operation,{scope='archive',pending='Working…',success,next=''}={}) {
  if(activeOperation){feedback(scope,'error','Another operation is still running.','Wait for its result before trying again.');return null;}
  const token={scope,lastMessage:controller.message,view:new ViewOperation(controller)};activeOperation=token;
  const current=()=>activeOperation===token&&token.view.isCurrent();
  const changeView=action=>token.view.change(action);
  feedback(scope,'busy',pending);render();
  try {
    const result=await operation({isCurrent:current,changeView});
    if(!current())return null;
    const message=typeof success==='function'?success(result):success || controller.message;
    const failed=(scope==='verification'&&result?.valid===false)||['failed','expired','rejected'].includes(result?.status);
    const pendingResult=['pending','approval_pending','status_unknown'].includes(result?.status);
    feedback(scope,failed?'error':pendingResult?'pending':result?.status==='empty'?'empty':'success',message,pendingResult?'Keep the original transaction and check its status before another attempt.':next);
    return result;
  } catch(error) {
    if(error.code==='VIEW_CHANGED'||!current())return null;
    controller.emit(error.message);feedback(scope,'error',error.message,recoveryHint());
    if(scope!=='terminal')appendTerminal(error.message,true);
    return null;
  } finally {
    if(activeOperation===token)activeOperation=null;
    render();
    if(token.view.isCurrent()&&byId('action-dialog').open&&['creation','key'].includes(scope))byId('key-password').focus();
  }
}
function identifier(node,value) {
  const raw=String(value ?? '—');
  node.dataset.fullValue=raw;node.replaceChildren();
  const digest=/^(milono:)?[a-f0-9]{48,}$/i.test(raw);
  if(!digest&&raw.length<=96){node.textContent=raw;return;}
  const compact=document.createElement('span');compact.textContent=digest?shortHash(raw,16):`${raw.slice(0,64)}…`;node.append(compact);
  const disclosure=document.createElement('details'),summary=document.createElement('summary'),code=document.createElement('code'),copy=document.createElement('button');
  disclosure.className='value-details';summary.textContent='Full';code.textContent=raw;copy.type='button';copy.className='copy-button';copy.textContent='Copy';copy.setAttribute('aria-label','Copy complete value');
  copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(raw);copy.textContent='Copied';}catch{copy.textContent='Copy unavailable';code.tabIndex=0;code.focus();}});
  disclosure.append(summary,code,copy);node.append(disclosure);
}
function hash(id,value){const node=byId(id);if(node)identifier(node,value);}
function details(node,rows) {
  node.replaceChildren();
  for(const [label,value] of rows){const row=document.createElement('div'),term=document.createElement('dt'),detail=document.createElement('dd');term.textContent=label;identifier(detail,value);row.append(term,detail);node.append(row);}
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
    head:[['application head',registry?.record_hash || 'Not checked'],['registered / Eastern',easternTime(registry?.registered_at)],['last checked / Eastern',current.registeredFresh?easternTime(current.registryCheckedAt):'Not checked in this session'],['archive head',record.record_hash],['latest registered',current.registeredFresh&&registry?.record_hash===record.record_hash?'Matches the observed current head':'Not established by offline verification']],
    checkpoint:[['network','Solana devnet'],['attachments',archive.checkpoints.length],['fresh RPC check',current.freshCheckpoint?.status || 'Not checked'],['transaction',current.checkpointPending?.signature || 'Not submitted'],['block time / Eastern',easternTime(archive.checkpoints.find(checkpoint=>checkpoint.signature===current.checkpointPending?.signature)?.block_time)],['confirmation / Eastern',easternTime(archive.checkpoints.find(checkpoint=>checkpoint.signature===current.checkpointPending?.signature)?.confirmed_at)],['scope','Selected record hash and expected wallet memo; not full SLH-DSA on-chain verification']],
  };
  text('trace-inspector-title',key.toUpperCase());details(byId('trace-inspector-data'),entries[key] || []);
  document.querySelectorAll('[data-trace]').forEach(node=>node.classList.toggle('is-selected',node.dataset.trace===key));
  const paths={generation:['source','sample','body','fingerprint','genesis'],signing:['identity','key','signature','genesis'],history:['genesis','head','checkpoint']};
  document.querySelectorAll('[data-trace-path]').forEach(path=>{const active=paths[path.dataset.tracePath].includes(key);path.classList.toggle('is-active',active);path.querySelectorAll('[data-trace]').forEach(node=>node.classList.toggle('is-related',active));});
}
function inspectByte(index,commit=false) {
  const body=controller.state().body;if(!body||index<0||index>255)return;
  if(!commit&&selectionPinned&&index!==selectedByte)return;
  selectedByte=index;selectionNode=Math.floor(index/8);
  if(commit){selectionPinned=true;visuals.selectByte(index);}
  const value=body.vector[index];document.querySelector('.weight-index').textContent=`GENOME[${index}]`;
  text('weight-value',`${value} / 0x${value.toString(16).padStart(2,'0')}`);text('weight-layer',(value/255).toFixed(5));text('weight-origin',`Node ${selectionNode} · bytes ${selectionNode*8}–${selectionNode*8+7}`);text('weight-stability',shortHash(controller.state().archive.records[0].payload.data.source.sample_digest));
  byId('weight-inspector').dataset.nodeId=String(selectionNode);byId('weight-inspector').dataset.byteIndex=String(index);
  [...byId('fingerprint-grid').children].forEach((node,i)=>{node.classList.toggle('is-locked',selectionPinned&&i===index);node.classList.toggle('is-associated',selectionPinned&&Math.floor(i/8)===selectionNode);node.classList.toggle('is-preview',!selectionPinned&&i===index);node.setAttribute('aria-pressed',String(selectionPinned&&i===index));});
  if(selectedTrace==='fingerprint')inspectTrace('fingerprint');
}
function renderFingerprint(body) {
  if(!body)return;
  const identity=`${controller.state().archive.specimen_id}:${body.digest}`;
  if(identity!==fingerprintKey){
    fingerprintKey=identity;selectedByte=0;selectionNode=0;selectionPinned=false;
    const buttons=body.vector.map((value,index)=>{const button=document.createElement('button');button.type='button';button.className='weight-cell';button.dataset.byteIndex=String(index);button.setAttribute('aria-label',`Genome byte ${index}: ${value}`);button.style.setProperty('--cell',String(12+value/255*88));button.addEventListener('pointerenter',()=>inspectByte(index));button.addEventListener('focus',()=>inspectByte(index));button.addEventListener('click',()=>inspectByte(index,true));button.addEventListener('keydown',event=>{const step={ArrowRight:1,ArrowLeft:-1,ArrowDown:16,ArrowUp:-16}[event.key];if(step){event.preventDefault();byId('fingerprint-grid').children[(index+step+256)%256].focus();}});return button;});
    byId('fingerprint-grid').replaceChildren(...buttons);
  }
  inspectByte(selectedByte);text('fingerprint-root',shortHash(body.digest));text('fingerprint-size','256 bytes');text('fingerprint-rule',body.schema_version);text('fingerprint-source',shortHash(controller.state().archive.records[0].payload.data.source.sample_digest));
  const counts=new Map();body.vector.forEach(value=>counts.set(value,(counts.get(value)||0)+1));let distribution=0;for(const count of counts.values()){const p=count/256;distribution-=p*Math.log2(p);}
  text('body-entropy',`${distribution.toFixed(3)} bits / byte`);text('body-variance',body.vector[selectedByte]);text('body-drift',shortHash(body.digest,8));
}
function renderLedger(archive) {
  if(ledgerIdentity!==archive.specimen_id){ledgerIdentity=archive.specimen_id;ledgerFollowLatest=!controller.state().current.reference;ledgerIndex=ledgerFollowLatest?archive.records.length-1:0;}
  if(ledgerFollowLatest)ledgerIndex=archive.records.length-1;
  ledgerIndex=Math.max(0,Math.min(ledgerIndex,archive.records.length-1));
  const strip=byId('ledger-strip');
  const signature=archive.records.map(record=>record.record_hash).join('');
  if(strip.dataset.records!==signature){
    strip.dataset.records=signature;
    const entries=[];
    archive.records.forEach((record,index)=>{
      if(index){const link=document.createElement('button');link.type='button';link.className='ledger-link';link.setAttribute('aria-label',`Inspect signed link ${index-1} to ${index}`);link.title=record.payload.previous_record_hash;link.addEventListener('click',()=>{ledgerFollowLatest=false;ledgerIndex=index;renderLedger(archive);});entries.push(link);}
      const button=document.createElement('button');button.type='button';button.className='ledger-block';const title=document.createElement('span'),detail=document.createElement('small');title.textContent=`#${record.payload.sequence} ${record.payload.record_type}`;detail.textContent=record.payload.state;button.append(title,detail);button.addEventListener('click',()=>{ledgerFollowLatest=false;ledgerIndex=index;renderLedger(archive);});entries.push(button);
    });strip.replaceChildren(...entries);
  }
  [...strip.querySelectorAll('.ledger-block')].forEach((node,index)=>node.classList.toggle('is-selected',index===ledgerIndex));
  const record=archive.records[ledgerIndex],p=record.payload;
  text('ledger-viewing',`Viewing record #${p.sequence} of #${archive.records.at(-1).payload.sequence}${ledgerIndex===archive.records.length-1?' · latest saved record':''}`);
  text('transition-number',`#${p.sequence}`);text('transition-time',easternTime(p.created_at));text('transition-event',eventLabel(p.record_type));text('transition-state',ledgerIndex?`${archive.records[ledgerIndex-1].payload.state} → ${p.state}`:`Saved state: ${p.state}`);hash('transition-sensor',p.specimen_id);hash('transition-weight',p.body_digest);hash('transition-previous',p.previous_record_hash || 'Genesis / no predecessor');hash('transition-current',record.record_hash);hash('transition-genesis',p.genesis_record_hash || 'This genesis record');text('transition-algorithm',record.envelope.algorithm);
  text('checkpoint-target',`Selected record #${p.sequence} · ${eventLabel(p.record_type)} · Solana devnet · ${shortHash(record.record_hash)}`);
  byId('ledger-previous').disabled=ledgerIndex===0;byId('ledger-next').disabled=ledgerIndex===archive.records.length-1;
  byId('ledger-latest').disabled=ledgerIndex===archive.records.length-1;
}
function render() {
  const state=controller.state(),{current,archive,record,body,wallet,health}=state;
  if(feedbackView!==state.viewRevision){
    feedbackView=state.viewRevision;
    for(const scope of ['creation','origin','verification','chamber','states','archive','key','lifecycle','checkpoint'])feedback(scope,'idle','');
    text('dialog-feedback','');
    text('survival-integrity','Not tested');text('survival-stability','Original copy');text('survival-margin','Unchanged');text('survival-state',record?.payload.state || '—');
    text('chamber-message','Test a copy of this specimen. Its signed archive remains unchanged.');
    byId('tamper-position').value='0';byId('tamper-diff').hidden=true;byId('tamper-diff').replaceChildren();byId('tamper-details').hidden=true;byId('tamper-checks').replaceChildren();
    keyFile=null;
  }
  const busy=state.busy||Boolean(activeOperation),caps=state.capabilities || {};
  text('operation-status',state.message);text('wallet-status',wallet.connected?`SOLANA DEVNET · ${wallet.walletName} · ${shortHash(wallet.address,8)}`:'SOLANA DEVNET · WALLET DISCONNECTED');
  byId('connect-wallet').textContent=wallet.connected?'Disconnect wallet':'Connect wallet';
  document.querySelectorAll('.archive-actions button,[data-reference],#create-specimen,#dialog-submit').forEach(button=>button.disabled=busy);
  byId('connect-wallet').disabled=busy;byId('verify-proof').disabled=busy;byId('refresh-services').disabled=busy;byId('reset-copy').disabled=busy;
  const keyBusy=busy&&byId('action-dialog').open&&['creation','key'].includes(activeOperation?.scope);
  byId('key-password').disabled=keyBusy;byId('save-consent').disabled=keyBusy;byId('action-form').setAttribute('aria-busy',String(keyBusy));
  byId('create-specimen').disabled=busy||health?.registry?.available!==true;
  byId('create-specimen').title=caps.create?.reason || '';
  byId('create-specimen').classList.toggle('primary',health?.registry?.available===true);
  byId('explore-specimen').classList.toggle('primary',health?.registry?.available!==true);
  text('creation-availability',!health?'Checking registration availability…':health.registry?.available?'Connect a Solana wallet to create your specimen. Public browsing needs no wallet.':'New registrations are currently unavailable. Explore a specimen or verify a public archive.');
  if(!archive||!record)return;
  const verification=current.verification;
  const pending=current.draft || current.uncertain || current.saveUnconfirmed;
  const lifecycle=pending?'PENDING':record.payload.state;document.body.dataset.lifecycle=lifecycle;
  text('live-state',current.draft?'Not registered':record.payload.state);
  text('specimen-label',`${current.imported?'Public archive':current.reference?'Reference Specimen':current.draft?'Creation draft':'My Specimen'} / ${archive.specimen_id.slice(-8).toUpperCase()}`);
  document.querySelector('.live-specimen .module-meta').textContent=current.reference?'REFERENCE ARCHIVE / READ ONLY':current.draft?'NOT YET COMMITTED':'SIGNED ARCHIVE';
  hash('live-identity',archive.specimen_id);text('live-epoch',record.payload.sequence);text('live-source',archive.records[0].payload.data.source.provider_name);text('live-weight-root',shortHash(record.payload.body_digest));text('live-signature',signatureStatus(verification));text('live-last-transition',easternTime(record.payload.created_at));text('live-view',current.imported?'Public import / read-only':current.reference?'Reference / read-only':current.draft?'Pending registration':'Personal device archive');
  text('live-signal',current.pending||current.uncertain?'SUBMISSION AWAITING CHECK':current.draft?'CREATION DRAFT / NOT REGISTERED':record.payload.state==='TUN'?'SEALED SNAPSHOT':'SIGNED ACTIVE STATE');
  document.querySelector('.body-stage').dataset.state=record.payload.state.toLowerCase();
  renderFingerprint(body);renderLedger(archive);inspectTrace();
  text('metabolism-reserve',`${bytesOf(archive).toLocaleString('en-US')} bytes`);text('metrics-export-size',`${exportBytes(archive).toLocaleString('en-US')} bytes`);text('metrics-signatures',`${verification?.signatureBytes?.toLocaleString('en-US') || '—'} bytes`);text('metabolism-current',verification?`${verification.durationMs.toFixed(1)} ms`:'Not measured');text('metabolism-average',archive.records.length);text('metabolism-mode',controller.activities[0]?.message || 'Archive opened');
  text('proof-commitment',shortHash(archive.records[0].record_hash));text('proof-weight-root',shortHash(record.payload.body_digest));text('proof-public-key',shortHash(archive.records[0].payload.data.public_key));text('proof-result',signatureStatus(verification));
  const headMatches=current.registeredFresh===true&&current.registeredHead?.record_hash===record.record_hash;
  const registryCheck=state.registryQuery?.specimenId===archive.specimen_id?state.registryQuery:{status:'idle'};
  const registryStatus=registryCheck.status;
  text('registry-result',registryStatus==='checking'?'Checking the latest registered record…':registryStatus==='empty'?'No registered archive found for this specimen.':registryStatus==='error'?`Registration check failed · ${registryCheck.message}`:registryStatus==='found'&&headMatches?`Latest registered with ${SITE_CONFIG.name}`:current.draft?'Not registered':current.registeredHead?'Cached registration / check latest':'Not checked');
  byId('registry-result').dataset.phase=registryStatus;
  const identityCheck=verification?.checks.find(check=>check.id==='known_identity');
  text('known-identity-result',identityCheck?.status==='pass'?'Matches trusted birth anchor':identityCheck?.status==='fail'?'Does not match known identity':'No trusted identity supplied');
  text('checkpoint-result',current.freshCheckpoint?.status==='confirmed'?`Solana checkpoint confirmed / ${shortHash(current.checkpointPending?.recordHash || current.checkedCheckpoint?.recordHash)}`:archive.checkpoints.length?'Receipt attached / RPC not checked':'No confirmed checkpoint');
  byId('proof-sequence').replaceChildren(...(verification?.checks || []).map(check=>{const li=document.createElement('li');li.dataset.status=check.status;li.textContent=`${labels[check.id]||check.id}: ${check.status==='pass'?'PASS':check.status==='fail'?'FAIL':'NOT CHECKED'} · ${check.message}`;return li;}));
  text('comparison-name',current.reference?'Reference Specimen / read-only':current.draft?'Creation draft':'My Specimen');text('comparison-identity',archive.specimen_id);text('comparison-variance',easternTime(archive.records[0].payload.data.source.collected_at));text('comparison-stability',shortHash(record.payload.body_digest));text('comparison-bias',archive.records.length);text('comparison-efficiency',bytesOf(archive).toLocaleString('en-US'));
  document.querySelectorAll('[data-reference]').forEach(button=>button.setAttribute('aria-selected',String(controller.references[Number(button.dataset.reference)]?.id===current.id)));
  byId('tamper-position').max=String(Math.max(0,archive.records.length-1));
  updateTamperTarget();
  const prepared=exportsByHead.get(record.record_hash);
  text('device-copy',current.savedAt?`Read back ${easternTime(current.savedAt)}`:current.reference?'Public file / no personal save claim':'Not saved');text('application-copy',headMatches?`Registered ${easternTime(current.registeredHead.registered_at)}`:current.draft?'Not registered':'Not checked');text('export-status',prepared?`Prepared ${easternTime(prepared.at)} · ${prepared.bytes.toLocaleString('en-US')} bytes`:'Not prepared in this session');text('archive-export-size',`${exportBytes(archive).toLocaleString('en-US')} bytes · indented JSON`);text('key-status',state.unlocked?'Matching signing key unlocked on this device':current.encryptedKey?'Encrypted key saved / locked':'No encrypted signing key on this device');
  text('archive-mode',current.imported?'Public import · read-only. Restore its matching encrypted key to regain signing authority.':current.reference?'Reference view · read-only. You can export or import a public file, or open your saved specimen below.':'Personal specimen · keep a public archive and its encrypted key backup as separate files.');
  const list=byId('archive-list');list.replaceChildren();
  if(!state.items.length){const p=document.createElement('p');p.className='module-intro';p.textContent='No personal specimen is saved here. Import a public archive to inspect it, or create your own when registration is available.';list.append(p);}
  for(const item of state.items){const button=document.createElement('button');button.type='button';button.disabled=busy;button.setAttribute('aria-current',String(item.id===current.id));button.textContent=`${item.draft?'DRAFT':item.archive.records.at(-1).payload.state} · ${shortHash(item.id,10)} · ${item.archive.records.length} signed events`;button.addEventListener('click',()=>run(({changeView})=>changeView(()=>controller.select(item.id)),{scope:'archive',pending:'Opening and verifying your saved specimen…',success:'Personal specimen opened and locally verified.',next:'Unlock its key when you want to sign another state.'}));list.append(button);}
  const conditions=[['seal-button','seal'],['wake-button','wake'],['anchor-checkpoint','anchor'],['check-latest','checkLatest'],['retry-submission','retry'],['unlock-key','unlock'],['export-archive','exportPublic'],['export-key','exportBackup']];
  for(const [id,action] of conditions){byId(id).disabled=busy||caps[action]?.allowed!==true;byId(id).title=caps[action]?.reason || '';}
  byId('lock-key').disabled=busy||!state.unlocked;byId('import-key').disabled=busy||Boolean(current.reference&&!current.imported);
  text('lifecycle-help',current.reference?current.imported?'This public archive is read-only. Restore its matching key backup in My Archive to continue its registered history.':'Reference Specimens are read-only. Create or open your own specimen to save a new state.':current.pending||pending?'A saved draft or submission needs reconciliation before another event can be signed.':!state.unlocked?'Your specimen is saved. Unlock its matching key in My Archive before sealing or waking.':!health?.registry?.available?'Your saved archive can be checked and exported. Registration is temporarily unavailable.':record.payload.state==='TUN'?'Your signed TUN snapshot is saved. Wake it to continue the same history.':'Your specimen is ACTIVE. Enter Tun to sign and save its next state.');
  text('states-current',`Current state: ${current.draft?'not registered':record.payload.state}. The ledger may show an older record.`);
  document.querySelectorAll('.states .snode').forEach((node,index)=>node.setAttribute('aria-disabled',String(busy||index<2&&!caps[index===0?'wake':'seal']?.allowed)));
  text('checkpoint-help',caps.anchor?.allowed?'The bound wallet can register the selected saved record on Solana devnet.':caps.anchor?.reason || 'Open a personal registered specimen to anchor a checkpoint.');
  const checkpointEvidence=current.checkpointPending || current.checkedCheckpoint || archive.checkpoints.at(-1);
  byId('check-checkpoint').disabled=busy||!checkpointEvidence?.signature;
  const explorer=byId('checkpoint-explorer');explorer.hidden=!checkpointEvidence?.signature;if(checkpointEvidence?.signature)explorer.href=explorerUrl(checkpointEvidence.signature);
  if(current.checkpointPending && current.freshCheckpoint?.status!=='confirmed')text('checkpoint-result',`${current.checkpointPending.status.replaceAll('_',' ')} · ${current.checkpointPending.reason || 'Check original transaction'}`);
  text('status-format',archive.schema_version);text('status-source',easternTime(archive.records[0].payload.data.source.collected_at));text('status-saved',easternTime(current.savedAt));text('status-check',verification?`${signatureStatus(verification)} / ${verification.durationMs.toFixed(1)} ms`:'Not checked');text('status-network','Solana devnet');text('status-registry',health?.registry?.available?'Available':'Currently unavailable');
}
const visuals=new ArchiveVisuals(controller);
controller.addEventListener('change',()=>{activeOperation?.view.followOwnedView();render();if(activeOperation&&activeOperation.view.isCurrent()&&controller.message!==activeOperation.lastMessage){activeOperation.lastMessage=controller.message;feedback(activeOperation.scope,'busy',controller.message);}});

function updateTamperTarget() {
  const archive=controller.state().archive;if(!archive)return;
  const input=byId('tamper-position');input.value=String(Math.min(Number(input.value),archive.records.length-1));
  const record=archive.records[Number(input.value)];text('tamper-position-output',input.value);
  text('tamper-target',`Test copy of record #${record.payload.sequence} · ${eventLabel(record.payload.record_type)} · saved state ${record.payload.state}`);
}
function showExperiment(result) {
  const experiment=result.experiment;
  if(experiment){byId('tamper-position').value=String(experiment.index);updateTamperTarget();}
  text('survival-integrity',result.valid?'Accepted':'Rejected');
  const bytePosition=experiment&&['signature','key'].includes(experiment.kind)?' · byte 0':'';
  text('survival-stability',experiment?`Record #${experiment.index} · ${experiment.path}${bytePosition}`:'Original copy');
  text('survival-margin','Unchanged');text('survival-state',controller.state().record.payload.state);
  const explanation={field:'The changed timestamp no longer matches its signed record.',signature:'The changed signature cannot authenticate this record.',gap:'Removing an interior event breaks this archive’s signed sequence.',key:'The replacement key does not match the trusted birth identity.'};
  text('chamber-message',experiment?(result.valid?'This modified copy passed the displayed checks.':explanation[experiment.kind]):result.valid?'The original copy is valid.':'This copy did not pass verification.');
  byId('tamper-diff').hidden=!experiment;
  const display=value=>value===null?'Removed from the test copy':typeof value==='object'?JSON.stringify(value):value;
  details(byId('tamper-diff'),experiment?[['original',display(experiment.before)],['test copy',display(experiment.after)]]:[]);
  const failures=result.checks.filter(check=>check.status==='fail');
  byId('tamper-details').hidden=!failures.length;
  byId('tamper-checks').replaceChildren(...failures.map(check=>{const li=document.createElement('li');li.textContent=`${check.id}: ${check.message}`;return li;}));
}
function testCopy(kind,scope='chamber') {
  return run(async({isCurrent})=>{const result=await controller.tamper(kind,Number(byId('tamper-position').value));if(isCurrent())showExperiment(result);return result;},{scope,pending:'Checking the modified copy…',success:result=>result.valid?'The copy passed its checks.':'The changed copy was rejected. Your original archive is unchanged.',next:'Try another change, or reset the copy.'});
}
function resetCopy(scope='chamber') {
  return run(async({isCurrent})=>{const result=await controller.verify(structuredClone(controller.state().archive));if(isCurrent()){showExperiment(result);text('chamber-message','Original copy restored and checked. No signed event was added.');}return result;},{scope,pending:'Restoring and checking an original copy…',success:'Original copy restored. The specimen and its history are unchanged.',next:'Choose a record and try another test.'});
}
function openKeyDialog(mode) {
  dialogMode=mode;const create=mode==='create';
  text('dialog-title',create?'Create Specimen':'Unlock signing key');
  text('dialog-description',create?'A recorded source shapes your public body. A separate signing key is encrypted and saved on this device before ownership registration.':'Choose the matching encrypted backup and enter its password. The registered history is synchronized before another event can be signed.');
  text('dialog-submit',create?'Create and register':'Unlock and synchronize');text('dialog-feedback','');
  byId('key-password').value='';byId('key-password').maxLength=1024;
  byId('key-password').autocomplete=create?'new-password':'current-password';
  byId('save-consent').checked=false;byId('save-consent').required=create;byId('save-consent-label').hidden=!create;
  byId('action-dialog').showModal();byId('key-password').focus();
}
function connectWallet(returnScope='creation') {
  walletReturnScope=returnScope;
  const entries=controller.wallet.discover();const choices=byId('wallet-choices');choices.replaceChildren();
  for(const wallet of entries){
    const button=document.createElement('button');button.type='button';button.className='lab-button';button.textContent=wallet.name;
    button.addEventListener('click',()=>run(async()=>{try{await controller.wallet.connect(wallet.id);byId('wallet-dialog').close();controller.emit('Solana wallet connected. Network: devnet.');feedback(walletReturnScope,'success','Solana wallet connected. Network: devnet.','Create your specimen when registration is available.');}catch(error){feedback(walletReturnScope,'error',error.message,'Continue public browsing or try the wallet again.');throw error;}},{scope:'wallet',pending:'Approve the Solana connection in your wallet…',success:'Solana wallet connected. Network: devnet.',next:'Create your specimen when registration is available.'}));choices.append(button);
  }
  text('wallet-feedback',entries.length?'Choose an available Solana wallet.':'No compatible Solana wallet was detected. You can continue public browsing without one.');
  byId('wallet-next-steps').hidden=entries.length>0;
  byId('wallet-dialog').showModal();controller.emit('Wallet chooser opened. Public archives remain available without a wallet.');
}
function beginCreation(scope='creation') {
  if(controller.busy)throw new Error('Wait for the current operation to finish.');
  if(controller.health?.registry?.available!==true)throw new Error('New registrations are currently unavailable. Explore a specimen, verify a public archive, or check availability again.');
  const current=controller.state().current;
  if(current&&!current.reference&&(current.draft||current.pending||current.uncertain)){controller.emit('Your saved draft is retained. Use Retry / synchronize in My Archive to continue the same submission.');byId('my-archive').scrollIntoView({behavior:'smooth'});return;}
  if(!controller.wallet.getState().connected){connectWallet(scope);feedback(scope,'idle','Connect a compatible Solana wallet to continue.','Public browsing and verification do not require a wallet.');return;}
  openKeyDialog('create');controller.emit('Create panel opened. Complete the encrypted-key settings to register your specimen.');
}
function exportArchive() {
  controller.exportPublic();const state=controller.state();exportsByHead.set(state.record.record_hash,{at:new Date().toISOString(),bytes:exportBytes(state.archive)});
  controller.emit('Public archive download prepared. No signing authority is included.');
}
const checkLatest=()=>controller.checkLatest();
byId('refresh-services').addEventListener('click',()=>run(async()=>{await controller.refreshHealth();return controller.health;},{scope:'creation',pending:'Checking registration service…',success:health=>health.registry?.available?'Registration is available. Connect a Solana wallet to create your specimen.':'Registration is still unavailable. Public browsing and archive verification are available.'}));
byId('connect-wallet').addEventListener('click',()=>run(async()=>{if(controller.wallet.getState().connected){await controller.wallet.disconnect();controller.emit('Wallet disconnected. Your encrypted archive remains on this device.');}else connectWallet();},{scope:'creation',pending:'Checking your wallet connection…'}));
byId('create-specimen').addEventListener('click',()=>run(()=>beginCreation(),{scope:'creation',pending:'Preparing specimen creation…'}));
byId('explore-specimen').addEventListener('click',()=>run(async({changeView})=>{if(controller.references[0])await changeView(()=>controller.select(controller.references[0].id));byId('live-title').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});},{scope:'creation',pending:'Opening and verifying Reference A…',success:'Reference A opened with its trusted birth identity.',next:'Inspect its origin, body and saved history.'}));
document.querySelector('.dialog-close').addEventListener('click',()=>byId('action-dialog').close());
document.querySelector('.wallet-close').addEventListener('click',()=>byId('wallet-dialog').close());
byId('wallet-continue-public').addEventListener('click',()=>{byId('wallet-dialog').close();feedback('creation','idle','Public browsing remains available without a wallet.','Explore a reference specimen or import a public archive.');});
byId('action-dialog').addEventListener('close',()=>{byId('key-password').value='';keyFile=null;});
byId('action-form').addEventListener('submit',event=>{
  event.preventDefault();const password=byId('key-password').value,backup=keyFile;
  const create=dialogMode==='create';
  run(async({changeView})=>{try{
    if(create){const current=controller.state().current;if(current?.draft&&!current.reference)await changeView(()=>controller.retry());else await changeView(()=>controller.create(password));}
    else await changeView(()=>controller.unlock(password,backup || undefined));
    byId('action-dialog').close();
  }catch(error){if(error.code==='VIEW_CHANGED')throw error;text('dialog-feedback',error.message);if(create&&controller.state().current?.draft)text('dialog-submit','Retry saved draft');throw error;}
  finally{byId('key-password').value='';}},{scope:create?'creation':'key',pending:create?'Creating and saving your specimen…':'Checking the encrypted backup and registered history…',next:create?'Your specimen is selected. Enter Tun to save its next state.':'Continue your saved specimen from the Lifecycle area.'});
});
const transition=(type,scope='lifecycle')=>run(()=>controller.transition(type),{scope,pending:type==='TUN'?'Signing and saving a TUN snapshot…':'Verifying and signing a WAKE event…',success:()=>controller.message,next:type==='TUN'?'Export the public archive and keep its key backup separately.':'Your specimen continues the same signed history.'});
byId('seal-button').addEventListener('click',()=>transition('TUN'));
byId('wake-button').addEventListener('click',()=>transition('WAKE'));
byId('verify-proof').addEventListener('click',()=>run(()=>controller.verify(),{scope:'verification',pending:'Checking identity, body, signatures and linked history…',success:result=>result.valid?'Archive integrity and signatures are valid. Known identity uses its separate trusted context.':'Archive verification failed. Review the check details.',next:'Check registered history or Solana evidence separately when needed.'}));
byId('check-latest').addEventListener('click',()=>run(checkLatest,{scope:'verification',pending:'Checking the latest registered record…',next:'The application registration result is separate from offline signature checks.'}));
byId('retry-submission').addEventListener('click',()=>run(()=>controller.retry(),{scope:'archive',pending:'Looking up the original submission receipt…',next:'Sign another event only after this submission is resolved.'}));
byId('export-archive').addEventListener('click',()=>run(exportArchive,{scope:'archive',pending:'Preparing the public JSON file…',success:'Public archive download prepared.',next:'Save the file, then re-import it to verify the exported history.'}));
byId('export-key').addEventListener('click',()=>run(()=>controller.exportBackup(),{scope:'key',pending:'Preparing the encrypted key-backup file…',next:'Keep this file separately from its password and the public archive.'}));
byId('lock-key').addEventListener('click',()=>run(()=>controller.lock(),{scope:'key',pending:'Locking the signing key…',next:'The public archive remains readable. Unlock the matching backup to sign again.'}));
byId('unlock-key').addEventListener('click',()=>openKeyDialog('unlock'));
byId('import-archive').addEventListener('click',()=>byId('archive-file').click());
byId('import-key').addEventListener('click',()=>byId('key-file').click());
byId('archive-file').addEventListener('change',event=>{
  const input=event.target;run(async({isCurrent,changeView})=>{try{const file=input.files[0];if(!file)return;if(file.size>10*1024*1024)throw new Error('Archive exceeds the 10 MiB limit.');const value=await file.text();if(!isCurrent())return;await changeView(()=>controller.importPublic(value));}finally{input.value='';}},{scope:'archive',pending:'Reading and verifying the public file…',success:'Public archive verified and opened read-only.',next:'Inspect or export it. A matching encrypted backup is required to restore signing authority.'});
});
byId('key-file').addEventListener('change',event=>{
  const input=event.target;run(async({isCurrent})=>{try{const file=input.files[0];if(!file)return;if(file.size>16384)throw new Error('Key backup exceeds the supported size.');const backup=await file.text();if(!isCurrent())return;openKeyDialog('unlock');keyFile=backup;}finally{input.value='';}},{scope:'key',pending:'Opening the encrypted key-backup file…',success:'Encrypted backup selected. Enter its password in the dialog.'});
});
byId('anchor-checkpoint').addEventListener('click',()=>run(()=>controller.anchor(controller.state().archive?.records[ledgerIndex]?.record_hash),{scope:'checkpoint',pending:'Review the selected record’s devnet Memo in your bound wallet…'}));
byId('check-checkpoint').addEventListener('click',()=>run(()=>controller.checkCheckpoint(),{scope:'checkpoint',pending:'Checking the original transaction’s network, signer, Memo and confirmation…'}));
for(const node of document.querySelectorAll('[data-trace]'))node.addEventListener('click',()=>inspectTrace(node.dataset.trace));
for(const node of document.querySelectorAll('[data-reference]'))node.addEventListener('click',()=>run(({changeView})=>changeView(()=>controller.select(controller.references[Number(node.dataset.reference)]?.id)),{scope:'origin',pending:'Opening and checking the reference birth identity…',success:'Reference specimen opened with its matching trusted birth anchor.'}));
window.addEventListener('milono:genome-selection',event=>{const index=event.detail?.byteIndex;if(Number.isInteger(index))inspectByte(index,true);});
byId('ledger-previous').addEventListener('click',()=>{ledgerFollowLatest=false;ledgerIndex--;renderLedger(controller.state().archive);});
byId('ledger-next').addEventListener('click',()=>{ledgerFollowLatest=false;ledgerIndex++;renderLedger(controller.state().archive);});
byId('ledger-latest').addEventListener('click',()=>{ledgerFollowLatest=true;renderLedger(controller.state().archive);});
byId('tamper-position').addEventListener('input',updateTamperTarget);
for(const button of document.querySelectorAll('[data-tamper]'))button.addEventListener('click',()=>testCopy(button.dataset.tamper));
byId('reset-copy').addEventListener('click',()=>resetCopy());
for(const [index,node] of [...document.querySelectorAll('.states .snode')].entries()){
  node.setAttribute('role','button');node.setAttribute('tabindex','0');node.setAttribute('aria-label',index===0?'Wake specimen':index===1?'Seal specimen':'Check an invalid archive copy');
  const activate=()=>index===0?transition('WAKE','states'):index===1?transition('TUN','states'):testCopy('signature','states');
  node.addEventListener('click',activate);node.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();activate();}});
}
const commands={
  help:async()=>controller.emit('status · inspect source|identity|body|history · create · seal · verify · wake · export · connect · latest · retry · anchor · lock'),
  status:async()=>{const state=controller.state();controller.emit(`${state.current?.reference?'READ ONLY':state.current?.draft?'DRAFT':'PERSONAL ARCHIVE'} / ${state.archive?.specimen_id || 'no archive'} / ${state.record?.payload.state || 'not opened'} / ${state.archive?.records.length || 0} signed events / key ${state.unlocked?'unlocked':'locked'} / Solana devnet`);},
  create:async()=>beginCreation('terminal'),seal:()=>controller.transition('TUN'),'enter tun':()=>controller.transition('TUN'),
  verify:async()=>{const result=await controller.verify();controller.emit(result.valid?'Archive signatures and linked history are valid. Registry and Solana results are separate.':'Archive verification failed.');return result;},
  wake:()=>controller.transition('WAKE'),export:async()=>exportArchive(),connect:async()=>connectWallet('terminal'),latest:checkLatest,retry:()=>controller.retry(),anchor:()=>controller.anchor(),lock:()=>controller.lock(),
};
byId('terminal-form').addEventListener('submit',event=>{
  event.preventDefault();const command=byId('terminal-input').value.trim().toLowerCase();byId('terminal-input').value='';if(!command)return;
  const recognized=Object.hasOwn(commands,command)||/^inspect (source|identity|body|history)$/.test(command);
  const prompt=`${SITE_CONFIG.slug || 'qunorin'}@archive:~$`;
  appendTerminal(recognized?`${prompt} ${command}`:`${prompt} [unrecognized command]`);
  run(async()=>{
    if(command.startsWith('inspect ')){
      const type=command.slice(8),state=controller.state(),values={source:state.archive?.records[0].payload.data.source,identity:{specimen_id:state.archive?.specimen_id,public_key:state.archive?.records[0].payload.data.public_key,genesis_hash:state.archive?.records[0].record_hash},body:state.body,history:state.archive?.records.map(record=>({sequence:record.payload.sequence,type:record.payload.record_type,record_hash:record.record_hash}))};
      if(!Object.hasOwn(values,type))throw new Error('Supported inspections: source, identity, body, history.');
      appendTerminal(JSON.stringify(values[type],null,2));controller.emit(`Public ${type} inspection complete.`);
    }else if(Object.hasOwn(commands,command))return commands[command]();
    else throw new Error('Unknown command. Type help. Passwords belong only in the encrypted-key dialog.');
  },{scope:'terminal',pending:'Running the archive operation…'});
});

text('contract-address','');
if(SITE_CONFIG.ca) run(async()=>{const checked=await validateMintAccount({rpc:createRpcClient(),address:SITE_CONFIG.ca,network:SITE_CONFIG.network});if(checked.valid){text('contract-address',SITE_CONFIG.ca);byId('copy-contract-address').hidden=false;}},{scope:'creation',pending:'Checking the configured contract address…'});
byId('copy-contract-address').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(SITE_CONFIG.ca);byId('copy-contract-address').textContent='Copied';}catch{feedback('creation','error','The address could not be copied. Select its full value instead.');}});
// A compatibility read API exposes public state only, never plaintext key material.
window.Milono=Object.freeze({getArchive:()=>structuredClone(controller.state().archive),getState:()=>({specimenId:controller.state().archive?.specimen_id,state:controller.state().record?.payload.state,reference:Boolean(controller.state().current?.reference),busy:controller.busy}),verify:()=>controller.verify()});
window.Qunorin=window.Milono;
run(async({changeView})=>{await changeView(()=>controller.initialize());const route=location.pathname.match(/^\/specimen\/(milono:[a-f0-9]{64})$/);if(route)await changeView(()=>controller.openRegistered(route[1]));if(location.pathname==='/verify')byId('proof-title').scrollIntoView();},{scope:'bootstrap',pending:'Opening and verifying saved or reference archives…',success:()=>controller.message});
