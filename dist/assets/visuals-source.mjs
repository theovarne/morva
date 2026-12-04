// Rendering mechanics retain the original canvas/hover/pin language. All geometry
// and fingerprint values now come from the selected archive's verified public body.
export class ArchiveVisuals {
  constructor(controller) {
    this.controller = controller;
    this.canvas = document.getElementById('body-canvas');
    this.metrics = document.getElementById('metabolism-canvas');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.visible = true; this.nodes = []; this.links = []; this.points = [];
    this.hovered = -1; this.pinned = -1; this.selectedByte = null; this.frame = 0; this.signature = '';
    const observer = new IntersectionObserver(entries => { this.visible = entries[0].isIntersecting; this.schedule(); });
    observer.observe(this.canvas);
    document.addEventListener('visibilitychange', () => this.schedule());
    this.reduced.addEventListener('change', () => this.schedule());
    window.addEventListener('resize', () => this.schedule());
    this.canvas.addEventListener('pointermove', event => {
      this.hovered = this.nearest(event);
      if (this.hovered >= 0) this.inspect(this.hovered, false);
      else this.restoreReadout();
      this.schedule();
    });
    this.canvas.addEventListener('pointerleave', () => { this.hovered = -1; this.restoreReadout(); this.schedule(); });
    this.canvas.addEventListener('click', event => {
      const index = this.nearest(event);
      if (index >= 0) this.selectNode(index);
    });
    this.canvas.tabIndex = 0;
    this.canvas.addEventListener('keydown', event => {
      if (!['ArrowRight','ArrowLeft','Enter',' '].includes(event.key)) return;
      event.preventDefault();
      if (!this.nodes.length) return;
      let index = this.pinned;
      if (event.key === 'ArrowLeft') index = index < 0 ? this.nodes.length - 1 : (index + this.nodes.length - 1) % this.nodes.length;
      else if (event.key === 'ArrowRight') index = index < 0 ? 0 : (index + 1) % this.nodes.length;
      else if (index < 0) index = 0;
      // Enter/Space commit the current node; they never silently advance it.
      this.selectNode(index);
    });
    this.metrics.addEventListener('click', event => this.inspectMetric(event));
    controller.addEventListener('change', () => this.update());
  }
  update() {
    const state = this.controller.state();
    const key = `${state.archive?.specimen_id || ''}:${state.body?.digest || ''}`;
    if (key !== this.signature) {
      this.signature = key;
      this.nodes = (state.body?.nodes || []).map(node => ({ ...node, x: .12 + node.x / 1000 * .76, y: .2 + node.y / 1000 * .6, r: 1.4 + node.radius / 9 * 2.5 }));
      this.links = [];
      for (let i=0;i<this.nodes.length;i++) {
        const node=this.nodes[i];
        if (i && node.parent !== i) this.links.push([i,node.parent,node.phase/255]);
        for (let j=i+1;j<this.nodes.length;j++) if (Math.hypot(node.x-this.nodes[j].x,node.y-this.nodes[j].y)<.17) this.links.push([i,j,node.phase/255]);
      }
      this.pinned = this.hovered = -1; this.selectedByte = null;
      delete this.canvas.dataset.selectedNode;
      delete this.canvas.dataset.selectedByte;
      this.canvas.setAttribute('aria-label', 'Interactive public genome body');
      this.canvas.removeAttribute('aria-describedby');
      const inspector = document.getElementById('node-inspector');
      inspector.hidden = true;
      for (const field of ['nodeId', 'byteIndex', 'byteStart', 'byteEnd']) delete inspector.dataset[field];
      this.restoreReadout();
    }
    this.drawMetrics(); this.schedule();
  }
  nearest(event) {
    const rect=this.canvas.getBoundingClientRect(); const x=event.clientX-rect.left,y=event.clientY-rect.top;
    let selected=-1,distance=30;
    this.points.forEach((point,index)=>{const d=Math.hypot(point.x-x,point.y-y);if(d<distance){selected=index;distance=d;}});
    return selected;
  }
  selection(index, byteIndex) {
    const node = this.nodes[index], vector = this.controller.state().body?.vector;
    if (!node || !Number.isInteger(node.id) || node.id < 0 || !Array.isArray(vector) || vector.length !== 256) return null;
    const byteStart = node.id * 8, byteEnd = byteStart + 7;
    if (byteStart < 0 || byteEnd >= vector.length) return null;
    if (!Number.isInteger(byteIndex) || byteIndex < byteStart || byteIndex > byteEnd) byteIndex = byteStart;
    return { nodeId: node.id, byteIndex, byteStart, byteEnd };
  }
  selectByte(index) {
    const vector = this.controller.state().body?.vector;
    if (!Number.isInteger(index) || index < 0 || !Array.isArray(vector) || index >= vector.length || vector.length !== 256) return null;
    const nodeIndex = this.nodes.findIndex(node => node.id === Math.floor(index / 8));
    const selection = this.selection(nodeIndex, index);
    if (!selection) return null;
    this.pinned = nodeIndex; this.hovered = -1; this.selectedByte = index;
    this.inspect(nodeIndex, true, index); this.schedule();
    // Fingerprint -> body is a one-way call. Only direct body interactions emit
    // the selection event, so a UI listener can synchronize without recursion.
    return selection;
  }
  selectNode(index) {
    const selection = this.selection(index);
    if (!selection) return null;
    this.pinned = index; this.hovered = index; this.selectedByte = selection.byteIndex;
    this.inspect(index, true, selection.byteIndex); this.schedule();
    window.dispatchEvent(new CustomEvent('milono:genome-selection', { detail: { ...selection, source: 'body' } }));
    return selection;
  }
  restoreReadout() {
    if (this.pinned >= 0) this.inspect(this.pinned, false, this.selectedByte);
    else {
      document.getElementById('body-region').textContent = 'Select a body node';
      document.getElementById('body-variance').textContent = '—';
    }
  }
  inspect(index,pin,byteIndex) {
    const node=this.nodes[index]; if(!node) return;
    const vector=this.controller.state().body.vector;
    const selected = this.selection(index, byteIndex); if (!selected) return;
    document.getElementById('body-region').textContent=`GENOME[${selected.byteStart}:${selected.byteEnd}]`;
    document.getElementById('body-variance').textContent=String(vector[selected.byteIndex]);
    const inspector=document.getElementById('node-inspector');
    if(pin) {
      this.canvas.dataset.selectedNode = String(selected.nodeId);
      this.canvas.dataset.selectedByte = String(selected.byteIndex);
      this.canvas.setAttribute('aria-label', `Interactive public genome body. Selected node ${selected.nodeId}, genome bytes ${selected.byteStart} through ${selected.byteEnd}.`);
      this.canvas.setAttribute('aria-describedby', 'node-inspector');
      inspector.hidden=false;
      inspector.dataset.nodeId = String(selected.nodeId);
      inspector.dataset.byteIndex = String(selected.byteIndex);
      inspector.dataset.byteStart = String(selected.byteStart);
      inspector.dataset.byteEnd = String(selected.byteEnd);
      inspector.replaceChildren();
      const title=document.createElement('strong');title.textContent=`PUBLIC BODY NODE ${node.id}`;
      const list = document.createElement('dl');
      const rows = [
        ['genome', `${selected.byteStart}–${selected.byteEnd}`],
        ['selected byte', `${selected.byteIndex}: ${vector[selected.byteIndex]}`],
        ['canvas x / y', `${node.x.toFixed(3)} / ${node.y.toFixed(3)}`],
        ['mapping', `${selected.byteStart}: x · ${selected.byteStart+1}: y · ${selected.byteStart+2}: radius · ${selected.byteStart+3}: phase`],
        ['parent', node.id === 0 ? 'Root / fixed 0' : `${node.parent} (byte ${selected.byteStart+4})`],
        ['remaining', `${selected.byteStart+5}–${selected.byteEnd}: public genome bytes`],
      ];
      for (const [label,value] of rows) {
        const row=document.createElement('div'),term=document.createElement('dt'),detail=document.createElement('dd');
        term.textContent=label; detail.textContent=value; row.append(term,detail); list.append(row);
      }
      inspector.append(title,list);
    }
  }
  size(canvas) {
    const rect=canvas.getBoundingClientRect(),ratio=Math.min(devicePixelRatio||1,2);
    const width=Math.max(1,Math.round(rect.width*ratio)),height=Math.max(1,Math.round(rect.height*ratio));
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    return {width:rect.width,height:rect.height,ratio};
  }
  schedule() {
    if(this.frame) return;
    this.frame=requestAnimationFrame(time=>{this.frame=0;this.draw(time);});
  }
  draw(time) {
    if(document.hidden||!this.visible) return;
    const size=this.size(this.canvas),ctx=this.canvas.getContext('2d');
    const tun=this.controller.state().record?.payload.state==='TUN';
    const breath=this.reduced.matches?1:1+Math.sin(time*.00075)*(tun?.004:.018);
    const contraction=(tun?.94:1)*breath;
    ctx.clearRect(0,0,this.canvas.width,this.canvas.height);ctx.save();ctx.scale(size.ratio,size.ratio);
    this.points=this.nodes.map(node=>({x:size.width/2+(node.x-.5)*size.width*contraction,y:size.height/2+(node.y-.5)*size.height*contraction}));
    for(const [a,b,phase] of this.links) {
      const hot=[a,b].includes(this.pinned)||[a,b].includes(this.hovered);
      const pulse=this.reduced.matches?.12:.09+Math.max(0,Math.sin(time*.0015+phase*8))*.11;
      ctx.strokeStyle=`rgba(243,236,228,${hot?.55:pulse*(tun?.4:1)})`;ctx.lineWidth=hot?1.05:.65;
      ctx.beginPath();ctx.moveTo(this.points[a].x,this.points[a].y);ctx.lineTo(this.points[b].x,this.points[b].y);ctx.stroke();
    }
    this.nodes.forEach((node,i)=>{
      const selected=i===this.pinned,hot=i===this.hovered,point=this.points[i];
      ctx.fillStyle=i%7===0?`rgba(206,98,65,${selected?.95:hot?.82:.5})`:`rgba(243,236,228,${selected?.95:hot?.82:.4})`;
      ctx.beginPath();ctx.arc(point.x,point.y,node.r+(hot?1.4:selected?1:0),0,Math.PI*2);ctx.fill();
      if(selected){ctx.strokeStyle='#CE6241';ctx.lineWidth=.7;ctx.beginPath();ctx.arc(point.x,point.y,node.r+5,0,Math.PI*2);ctx.stroke();}
    });
    ctx.restore();
    if(!this.reduced.matches) this.schedule();
  }
  drawMetrics() {
    const records=this.controller.state().archive?.records || []; const size=this.size(this.metrics),ctx=this.metrics.getContext('2d');
    const sizes=records.map(record=>new TextEncoder().encode(JSON.stringify(record)).length),maximum=Math.max(1,...sizes);
    ctx.clearRect(0,0,this.metrics.width,this.metrics.height);ctx.save();ctx.scale(size.ratio,size.ratio);ctx.strokeStyle='#CE6241';ctx.lineWidth=1.1;
    ctx.beginPath();sizes.forEach((value,i)=>{const x=18+i/Math.max(1,sizes.length-1)*(size.width-36),y=size.height-18-value/maximum*(size.height-36);i?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.stroke();
    sizes.forEach((value,i)=>{ctx.fillStyle='#F3ECE4';ctx.beginPath();ctx.arc(18+i/Math.max(1,sizes.length-1)*(size.width-36),size.height-18-value/maximum*(size.height-36),2.4,0,Math.PI*2);ctx.fill();});ctx.restore();
  }
  inspectMetric(event) {
    const records=this.controller.state().archive?.records || [];if(!records.length)return;
    const rect=this.metrics.getBoundingClientRect();const index=Math.max(0,Math.min(records.length-1,Math.round((event.clientX-rect.left)/rect.width*(records.length-1))));
    const record=records[index],node=document.getElementById('metabolism-inspector');node.hidden=false;node.textContent=`#${record.payload.sequence} ${record.payload.record_type} · ${new TextEncoder().encode(JSON.stringify(record)).length.toLocaleString('en-US')} signed bytes`;
  }
}
