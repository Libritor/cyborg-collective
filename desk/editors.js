'use strict';

// Desktop projection of the same cables and score as the compact desk.
const patchGraph = (() => {
  const surface = $('graphSurface'), wires = $('graphWires');
  const wide = matchMedia('(min-width:1024px)');
  const names = {inputs:'Inputs', inputs2:'Recording 2', melody:'Melody', harmony:'Harmony', groove:'Groove', stereoOut:'Stereo Out',
    wave:'Slow wave', manual:'Hand dial', sampleHold:'Sample & hold'};
  const inputs = G.inputPorts, outputs = G.outputPorts;
  const trayPositions = {wave:{x:0,y:235}, manual:{x:0,y:455}, sampleHold:{x:0,y:640}};
  // D2c card sizes: compact sources, standard Slow wave, Inputs and Harmony, wider Melody, Groove and Stereo Out.
  const sizes = {manual:'compact', sampleHold:'compact', wave:'standard', inputs:'standard', harmony:'standard',
    melody:'wide', groove:'wide', stereoOut:'wide'};
  sizes.inputs2='standard';
  const optional=id=>Object.hasOwn(trayPositions,G.instanceType(id));
  for(const id of Object.keys(outputs)){
    if(optional(id)&&!names[id]){
      names[id]=G.patchSources[id];sizes[id]=sizes[G.instanceType(id)];
    }
  }
  // The face control each input moves, traced with its cable.
  const affects = {};
  const jackMeters = {};
  const cards = {}, ports = {}, trays = {}, cardMenus = {};
  const restoreMaster=[];
  let openMenu=null, traced=null;
  const pending=document.createElementNS('http://www.w3.org/2000/svg','path');
  pending.setAttribute('class','pending-wire');pending.setAttribute('aria-hidden','true');
  let opener=null, cancelTray=null, canceledTap=null;
  let list = false, station = null, gesture = null, locked = false, geometry = '';
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const scope=svg('svg'), trace=svg('path'), cursor=svg('circle');
  scope.setAttribute('viewBox','0 0 200 52');
  scope.setAttribute('role','img');scope.classList.add('wave-scope');
  trace.setAttribute('fill','none');trace.setAttribute('stroke','currentColor');
  cursor.setAttribute('r','3.5');cursor.setAttribute('fill','#f3bf77');
  scope.append(trace,cursor);$('waveEditor').querySelector('h3').after(scope);
  let previousShape='';
  function waveScope(phase){
    const {shape,periodBars}=project.sources[station];
    const y=p=>26-18*G.waveShape(shape,p);
    if(shape!==previousShape){
      trace.setAttribute('d',Array.from({length:193},(_,i)=>
        (i?'L':'M')+(4+i)+' '+y(i/192)).join(' '));
      previousShape=shape;
    }
    const p=phase??0;
    cursor.setAttribute('cx',4+192*p);cursor.setAttribute('cy',y(p));
    scope.setAttribute('aria-label',shape+' modulation, one cycle in '+periodBars+' bars');
  }
  const button = (label, fn, cls='') => {
    const el = make('button',cls,label);
    el.type = 'button'; el.onclick = fn;
    return el;
  };
  const active = () => wide.matches && !list && view === 'patch' && !station && !locked;
  let fallback={};
  const placed = id => project.layout[id] || fallback[id] || (project.routes.some(r => r.source === id) && trayPositions[id]);
  function point(id, pos) {
    const box = cards[id];
    return {x:Math.max(0,Math.min(pos.x,surface.clientWidth-box.offsetWidth-24)),
      y:Math.max(0,Math.min(pos.y,surface.clientHeight-box.offsetHeight-24))};
  }
  function position(id, pos) {
    const p = point(id,pos);
    Object.assign(cards[id].style,{left:(12+p.x)+'px',top:(12+p.y)+'px'});
    return p;
  }
  function layoutEdit(next, label) {
    if (locked || JSON.stringify(project.layout) === JSON.stringify(next)) return;
    dispatch(M.commands.setLayout(next,label));
  }
  function place(id, pos) {
    cards[id].hidden=false;
    layoutEdit({...project.layout,[id]:point(id,pos)},(placed(id)?'move ':'place ')+names[id]);
    cards[id].querySelector('.plate').focus();
  }
  // Keep module faces informative even on a dry, stopped patch.
  function faces(event){
    if(station&&G.instanceType(station)==='wave'&&project.sources[station]){waveScope(wavePosition(station,event));return;}
    if(!active())return;
    syncSourceFaces(event);
    const bar=event?.bar??selectedBar;
    const surprise=running?(shown?.sources?.markov??0):0;
    const text='Markov surprise '+Math.round(surprise*100)+'%';
    ports.markov.querySelector('.pval').textContent=Math.round(surprise*100)+'%';
    ports.markov.dataset.text=text;
    portLabel('markov',' output'+portState('markov'));
    const ev=event||liveEvent(bar*16);
    for(const key of G.sourceKeys(project)){
      if(key==='markov'||!ports[key]||(optional(key)&&!placed(key)))continue;
      const out=ports[key].querySelector('.pval'),ok=patchSourceOk(key,ev);
      const txt=ok?Math.round(patchSourceValue(key,ev)*100)+'%':'—';
      if(out.textContent!==txt)out.textContent=txt;
    }
    // Inputs with no face control of their own show their value on the socket
    // row while patched: pan as placed, lift as preview odds (or the bar's draw).
    const routed=k=>project.routes.some(r=>r.target===k);
    const lr=liftReadout(ev);
    const lift=!routed('lift')?'':lr.live?'Bar '+(lr.bar+1)+' · '+(lr.added?'pickup':'none')+' · '+Math.round(lr.chance*100)+'%':Math.round(lr.chance*100)+'% odds';
    const pan=!routed('pan')?'':Math.abs(ev.pan)<.005?'centre':Math.round(Math.abs(ev.pan)*100)+'% '+(ev.pan<0?'L':'R');
    for(const [k,txt] of [['lift',lift],['pan',pan]]){
      const out=ports[k].querySelector('.pval');
      if(out.textContent!==txt)out.textContent=txt;
    }
    for(const hit of wires.querySelectorAll('[data-surprise]')){
      const note=surpriseNoteLabel();
      const description=text+(note?' · '+note:'')+' → '+hit.dataset.surprise;
      hit.querySelector('title').textContent=description;
      hit.setAttribute('aria-label',description+', depth '+hit.dataset.depth+'%');
      hit.nextElementSibling.style.strokeOpacity=reducedMotion()||project.bypass||hit.nextElementSibling.classList.contains('off')?'1':String(.55+.45*surprise);
    }
    liftFaceShow(lr);
    ports.markov.style.setProperty('--level',(surprise*100).toFixed(1)+'%');
    markovFace(event,bar);
    outputMeter();
    const readouts={
      inputs:inputState('eeg').label+' · '+inputState('heart').label,
      inputs2:patchSourceOk('eeg2',ev)||patchSourceOk('heart2',ev)?'Following recording':'Open in Lab · second CSV',
      melody:(project.hookMode==='learned'?'Learned hook':'Written hook')+' · bar '+(bar+1),
      harmony:project.progression[bar]+' · bass + pad',
      groove:'16 steps · '+project.bpm+' BPM',
      stereoOut:'Master mix',
      wave:project.sources.wave.shape+' · '+project.sources.wave.periodBars+' bar cycle',
      manual:Math.round(project.sources.manual.value*100)+'%',
      sampleHold:'Seed '+project.sources.sampleHold.seed,
    };
    for(const [id,txt] of Object.entries(readouts)){
      const out=cards[id].querySelector('small');
      if(out.textContent!==txt)out.textContent=txt;
    }
  }
  // Melody face: chain graph, last move, odds for the next onset and jack meters.
  // faces() runs once per beat while playing, so nothing here updates faster.
  function markovFace(event,bar){
    const chord=running&&event?event.chord:project.progression[bar];
    renderChainSvg(chord,running?lastChainMove:null,$('faceChainSvg'));
    const ev=event||{bar,i:0,phase:0,motionStep:bar*16};
    const eff=liveEffectiveControls(ev);
    const norms=M.melodyMeterNorm(project.chain,eff), texts=M.melodyJackText(project.chain,eff);
    for(const [k,meter] of Object.entries(jackMeters)){
      meter.style.setProperty('--eff',norms[k].effective.toFixed(1)+'%');
      meter.style.setProperty('--chosen',norms[k].chosen.toFixed(1)+'%');
      portLabel(k,' input, '+texts[k]+portState(k));
    }
    const next=nextOnsetOddsForBar(bar,running&&event?event.i:0,eff);
    const text=M.nextOnsetOddsText({hookMode:project.hookMode,transitions:chainSnapshot.transitions,held:next.held,odds:next.odds,noteName:G.note});
    const box=$('faceOdds');
    if(box.dataset.text===text)return;
    box.dataset.text=text;box.setAttribute('aria-label',text);
    box.replaceChildren(...(next.odds||[]).slice(0,4).map(o=>{
      const row=make('span','odd');
      const bar=make('i');bar.style.setProperty('--p',Math.round(o.p*100)+'%');
      row.append(make('b','',G.note(o.midi)),bar,make('small','',Math.round(o.p*100)+'%'));
      return row;
    }));
    if(!next.odds)box.append(make('small','',text));
  }
  // Stereo Out: peak level per channel after the master level, −∞ when stopped.
  function outputMeter(){
    const levels=running&&sound?.meter?sound.meter.read():[-Infinity,-Infinity];
    const fmt=db=>Number.isFinite(db)?Math.round(db)+' dB':'−∞ dB';
    for(const [k,row] of [...$('outMeter').children].entries()){
      const db=levels[k];
      row.querySelector('i').style.setProperty('--level',(Number.isFinite(db)?Math.max(0,Math.min(100,(db+60)/60*100)):0).toFixed(0)+'%');
    }
    $('outMeter').setAttribute('aria-label','Output · after master level: left '+fmt(levels[0])+', right '+fmt(levels[1]));
    $('outMeter').title='Output · after master level';
  }
  function draw() {
    if (!active()) return;
    const origin = surface.getBoundingClientRect();
    // W4: one smooth curve per cable, from its two end points only. It never
    // reroutes around cards (it runs behind them), so dragging a card across a
    // wire never makes it jump. A cable that runs backwards gets a wider loop.
    const lines = project.routes.map(r => {
      // D2c: cables leave the square OUT jack's centre and enter the round IN socket's centre.
      const src = ports[r.source].querySelector('.jack').getBoundingClientRect(), dst = ports[r.target].querySelector('.socket').getBoundingClientRect();
      const x=src.left+src.width/2-origin.left, y=src.top+src.height/2-origin.top;
      const u=dst.left+dst.width/2-origin.left, v=dst.top+dst.height/2-origin.top;
      return {r,d:cablePath(x,y,u,v)};
    });
    const key=JSON.stringify([lines,project.bypass,currentCable()?.id,project.routes.map(r=>[r.shaper,r.bypass,r.depth])]);
    if(key===geometry)return;
    geometry=key;
    const focused=document.activeElement?.dataset.wire;
    wires.replaceChildren(pending);
    for(const {r,d} of lines){
      const hit=svg('path'), line=svg('path');
      hit.setAttribute('class','wire-hit');hit.setAttribute('d',d);
      hit.dataset.wire=r.id;hit.setAttribute('tabindex','0');hit.setAttribute('role','button');
      const off=r.bypass||project.bypass, inv=r.shaper==='invert'&&G.invertible(r.source,r.target);
      const state=(inv?', inverted':'')+(off?', bypassed':'');
      hit.setAttribute('aria-label',G.patchSources[r.source]+' → '+G.patchTargets[r.target]+', depth '+Math.round(r.depth*100)+'%'+state);
      hit.dataset.state=state;
      if(r.source==='markov'){
        hit.dataset.surprise=G.patchTargets[r.target];
        hit.dataset.depth=Math.round(r.depth*100);
        const title=svg('title');
        title.textContent=(ports.markov.dataset.text||'Markov surprise')+' → '+hit.dataset.surprise;
        hit.setAttribute('aria-label',title.textContent+', depth '+hit.dataset.depth+'%'+state);
        hit.append(title);
      }
      // W4: a pointer opens the pop-up at the click; the keyboard anchors it to the visible endpoint.
      hit.onclick=e=>openPopup(r.id,e.detail?{x:e.clientX,y:e.clientY}:null);
      // Pressing a long wire must not scroll it into view (the click would land elsewhere).
      hit.addEventListener('mousedown',e=>{if(e.button===0){e.preventDefault();hit.focus({preventScroll:true});}});
      hit.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();openPopup(r.id,null);}};
      for(const [type,on] of [['pointerenter',true],['focus',true],['pointerleave',false],['blur',false]])
        hit.addEventListener(type,()=>traceOn(on?{route:r.id}:null));
      line.setAttribute('class','graph-wire'+(currentCable()?.id===r.id?' selected':'')+(off?' off':'')+(inv?' inverted':''));
      line.dataset.route=r.id;
      line.setAttribute('d',d);wires.append(hit,line);
      // Idle cables carry no text; a bypassed one says so beside its dashes,
      // and an inverted one carries a minus mark, so both read in monochrome.
      if(off||inv){
        const at=line.getPointAtLength(line.getTotalLength()*(off?.5:.32));
        const tag=svg('text');tag.setAttribute('class','wire-tag'+(off?' bypassed':''));tag.setAttribute('aria-hidden','true');
        tag.setAttribute('x',at.x.toFixed(1));tag.setAttribute('y',(at.y-6).toFixed(1));
        tag.textContent=off&&inv?'bypassed · inverted':off?'bypassed':'− inverted';
        wires.append(tag);
      }
      if(focused===r.id)hit.focus({preventScroll:true});
    }
    applyTrace();
  }
  function cablePath(x,y,u,v){
    const r=n=>Math.round(n*10)/10;
    const dx=u-x, bend=dx>0?Math.max(34,Math.min(120,dx/2)):Math.min(220,60+Math.abs(dx)/3+Math.abs(v-y)/6);
    return 'M '+r(x)+' '+r(y)+' C '+r(x+bend)+' '+r(y)+' '+r(u-bend)+' '+r(v)+' '+r(u)+' '+r(v);
  }
  // D2c tracing: hovering or focusing a port or a cable lights both endpoints,
  // the wire and the face control it moves; a source also shows where it can go.
  // The port's accessible name is its visible text (IN + parameter, or value,
  // signal + OUT) plus a hidden state phrase, so the label stays in the name.
  function portLabel(key,extra){
    const sr=ports[key].querySelector('.sr-only');
    if(sr&&sr.textContent!==extra)sr.textContent=extra;
  }
  function portState(key){
    const n=project.routes.filter(r=>r.source===key||r.target===key).length;
    return n?', '+n+(n===1?' cable':' cables'):', free';
  }
  function compatible(source,target){
    return !(source==='markov'&&MELODY_TARGETS.has(target));
  }
  function traceOn(next){traced=next;applyTrace();}
  function applyTrace(){
    for(const el of surface.querySelectorAll('.traced,.compatible'))el.classList.remove('traced','compatible');
    const routes=!traced?[]:traced.route?project.routes.filter(r=>r.id===traced.route):
      project.routes.filter(r=>r.source===traced.key||r.target===traced.key);
    for(const r of routes){
      for(const el of [ports[r.source],ports[r.target],wires.querySelector(`.graph-wire[data-route="${r.id}"]`),...(affects[r.target]||[])])
        el?.classList.add('traced');
    }
    if(traced?.key)ports[traced.key]?.classList.add('traced');
    const source=armedSource||(traced?.key&&ports[traced.key]?.dataset.source);
    if(source)for(const [key,port] of Object.entries(ports))
      if(port.dataset.target&&compatible(source,key)&&!port.disabled)port.classList.add('compatible');
  }
  function refresh(isLocked=locked) {
    locked=isLocked;
    if(station&&optional(station)&&!project.sources[station])leaveStation();
    $('graphToggle').hidden=!wide.matches||!!station||locked;
    $('graphToggle').textContent=list?'Graph view':'List view';
    $('graphDesk').hidden=!active();
    $('patchBoard').hidden=locked||!!station||(wide.matches&&!list);
    $('waveEditor').hidden=!station||!optional(station);
    if(!$('waveEditor').hidden){
      const type=G.instanceType(station), settings=project.sources[station];
      scope.style.display=type==='wave'?'block':'none';
      if(type==='wave'){
        waveScope(wavePosition(station,shown?.event));
        $('graphShape').value=settings.shape;
        $('graphPeriod').value=String(settings.periodBars);
        stationPhase.value=String(Math.round((settings.phase||0)*360));
      }else $('sourceValue').value=type==='manual'?settings.value:settings.seed;
      for(const el of $('waveEditor').querySelectorAll('input, select'))el.disabled=locked;
      $('patchCableList').hidden=true;
    }
    $('view-patch').classList.toggle('in-station',!!station);
    const inspector=$('patchCableList');
    if(!active()){
      inspector.classList.remove('floating');inspector.style.left=inspector.style.top='';
      if(inspector.previousElementSibling!==$('patchBoard'))$('patchBoard').after(inspector);
      return;
    }
    if(!armedSource && !project.routes.length)$('patchHint').textContent='Add a module, then connect an OUT jack to an IN socket.';
    // Imported files may omit positions for numbered modules.
    fallback={};
    for(const id of G.optionalIds(project)){
      if(!project.layout[id]&&!trayPositions[id])fallback[id]=M.freePosition({...project.layout,...fallback});
    }
    surface.style.height=Math.max(1375,...Object.values({...project.layout,...fallback}).map(pos=>pos.y+260))+'px';
    for(const [id,card] of Object.entries(cards)){
      const pos=placed(id);
      card.hidden=!pos;
      if(pos && gesture?.id!==id)position(id,pos);
    }
    syncPalette();syncSelection();
    for(const [key,port] of Object.entries(ports)){
      const cable=currentCable();
      const n=project.routes.filter(r=>r.source===key||r.target===key).length;
      port.classList.toggle('endpoint',!!cable&&(cable.source===key||cable.target===key));
      port.classList.toggle('connected',n>0);
      if(port.dataset.source){press(port,armedSource===key);port.disabled=isLocked;}
      // Every socket stays usable: a free one waits for an output to be chosen.
      else port.disabled=isLocked||(!!armedSource&&!compatible(armedSource,key));
      if(key!=='markov'&&!jackMeters[key])portLabel(key,(port.dataset.source?' output':' input')+portState(key));
    }
    syncSourceFaces(shown?.event);
    if(liftFace){liftFace.ctl.set(Math.round(G.liftBase(project)*100));liftFace.ctl.disabled(isLocked);}
    faces(shown?.event);draw();applyTrace();placeInspector();
  }
  // W4: the connection pop-up. It opens on top of everything, at the click
  // point for a pointer selection, or beside the visible endpoint for a
  // keyboard or list selection, always fully inside the window (it may cover
  // cards). Escape or a click outside closes it; the selection stays.
  const inspectorEl=$('patchCableList');
  let popFor=null, popAnchor=null, popAt=null, lastCurrent, pendingAnchor=null, closedByPointer=null, justPlaced=false;
  // Called once the pop-up's content is filled in (views.js): a spot chosen in
  // this sync is chosen again at the final size; an older one is only re-clamped.
  function settle(){
    if(!active()||!popFor||inspectorEl.hidden){justPlaced=false;return;}
    if(justPlaced)popAt=null;
    placeInspector();justPlaced=false;
  }
  function openPopup(id,point){
    selectedCableId=id;armedSource=null;
    popFor=id;popAnchor=point?{point}:null;popAt=null;lastCurrent=id;pendingAnchor=null;
    sync();
    if(popFor===id&&!inspectorEl.hidden)$('signalDepth').focus({preventScroll:true});
  }
  // The next selection made by a click (socket, label, drop) opens at that point.
  function anchorNext(e){pendingAnchor=e&&e.detail!==0&&Number.isFinite(e.clientX)?{x:e.clientX,y:e.clientY}:null;}
  // keep: switching cables from inside the open pop-up leaves it where it is.
  function requestOpen(id,keep=false){
    const at=keep&&popFor?popAt:null;
    popFor=id;popAnchor=pendingAnchor?{point:pendingAnchor}:null;popAt=at;lastCurrent=id;pendingAnchor=null;
  }
  function closePopup(returnFocus=false){
    if(!popFor)return false;
    const id=popFor;popFor=null;popAt=null;
    inspectorEl.hidden=true;inspectorEl.classList.remove('floating');
    if(returnFocus)wires.querySelector(`[data-wire="${id}"]`)?.focus({preventScroll:true});
    return true;
  }
  function viewportBox(){
    const de=document.documentElement;
    return {l:8,t:8,r:(de.clientWidth||innerWidth)-8,b:(de.clientHeight||innerHeight)-8};
  }
  function popupSpot(w,h,cable){
    const vp=viewportBox();
    // Keep the header, tabs and graph tools above the graph uncovered when the window has room below them.
    const gTop=scroller.getBoundingClientRect().top;
    if(gTop>vp.t&&vp.b-gTop>=h)vp.t=gTop;
    const fit=c=>({x:Math.max(vp.l,Math.min(vp.r-w,c.x)),y:Math.max(vp.t,Math.min(vp.b-h,c.y))});
    if(popAnchor?.point){
      const {x,y}=popAnchor.point;
      // Beside the pointer: below-right first, flipped when that runs out of
      // window; a corner that leaves every card uncovered wins when there is one.
      const first=fit({x:x+14+w>vp.r?x-14-w:x+14,y:y+14+h>vp.b?y-14-h:y+14});
      const cardBoxes=Object.values(cards).filter(c=>!c.hidden).map(c=>c.getBoundingClientRect());
      const clear=c=>!cardBoxes.some(b=>c.x<b.right&&c.x+w>b.left&&c.y<b.bottom&&c.y+h>b.top);
      const near=[{x:x+14,y:y+14},{x:x-14-w,y:y+14},{x:x+14,y:y-14-h},{x:x-14-w,y:y-14-h}].map(fit)
        .filter(c=>Math.hypot(c.x+(c.x<x?w:0)-x,c.y+(c.y<y?h:0)-y)<80);
      return near.find(clear)||first;
    }
    // Keyboard or list: bring the graph's top to the window's top when the
    // pop-up would otherwise have to cover the header and tabs.
    if(gTop>vp.t&&vp.b-gTop<h){window.scrollBy({top:gTop-vp.t,behavior:'instant'});}
    const ends=[ports[cable.target],ports[cable.source]].map(p=>p.getBoundingClientRect());
    const seen=r=>r.bottom>vp.t&&r.top<vp.b&&r.right>vp.l&&r.left<vp.r&&r.width>0;
    const a=ends.find(seen)||ends[0];
    // Prefer the visible part of the graph, when the pop-up fits there.
    const g=scroller.getBoundingClientRect();
    const area={l:Math.max(vp.l,g.left),t:Math.max(vp.t,g.top),r:Math.min(vp.r,g.right),b:Math.min(vp.b,g.bottom)};
    const inside=(c,b)=>c.x>=b.l-.5&&c.y>=b.t-.5&&c.x+w<=b.r+.5&&c.y+h<=b.b+.5;
    const covers=c=>ends.some(j=>c.x<j.right+4&&c.x+w>j.left-4&&c.y<j.bottom+4&&c.y+h>j.top-4);
    const cands=[{x:a.right+12,y:a.top-8},{x:a.left-w-12,y:a.top-8},{x:a.left,y:a.bottom+10},{x:a.left,y:a.top-h-10},
      {x:a.right+12,y:a.bottom-h},{x:a.left-w-12,y:a.bottom-h}];
    const fitIn=b=>c=>({x:Math.max(b.l,Math.min(b.r-w,c.x)),y:Math.max(b.t,Math.min(b.b-h,c.y))});
    const roomy=area.r-area.l>=w&&area.b-area.t>=h;
    const order=[...(roomy?cands.map(fitIn(area)):[]),...cands.map(fit)];
    return order.find(c=>inside(c,vp)&&!covers(c))||fit(cands[0]);
  }
  function placeInspector(){
    const inspector=inspectorEl,cable=currentCable();
    if(!active())return;
    if(!cable)popFor=null;
    if(cable&&cable.id!==lastCurrent){
      // A new current cable (added, chosen from the list, a song loaded) opens
      // its pop-up beside its endpoint, or at the click that made it.
      lastCurrent=cable.id;
      if(!locked)requestOpen(cable.id);
    }
    pendingAnchor=null;
    if(!cable||locked||popFor!==cable.id){
      inspector.hidden=true;inspector.classList.remove('floating');
      return;
    }
    // On the page itself (document coordinates): placed inside the window, it
    // then scrolls with the page like the wire it belongs to, so it never sits
    // over the transport after the page is scrolled back up.
    if(inspector.previousElementSibling!==$('graphDesk'))$('graphDesk').after(inspector);
    inspector.hidden=false;inspector.classList.add('floating');
    const w=inspector.offsetWidth,h=inspector.offsetHeight;
    const vp=viewportBox(), sx=scrollX, sy=scrollY;
    if(!popAt){
      justPlaced=true;queueMicrotask(()=>{justPlaced=false;});   // settle() re-places only within this same sync
      const c=popupSpot(w,h,cable);popAt={x:c.x+sx,y:c.y+sy,w,h,vw:vp.r,vh:vp.b};
    }else if(popAt.w!==w||popAt.h!==h||popAt.vw!==vp.r||popAt.vh!==vp.b){
      // Same cable: keep the spot; after a size or window change pull it back inside the window if it is on screen.
      const x=popAt.x-sx,y=popAt.y-sy,onScreen=y<vp.b&&y+h>vp.t;
      if(onScreen)popAt={x:Math.max(vp.l,Math.min(vp.r-w,x))+sx,y:Math.max(vp.t,Math.min(vp.b-h,y))+sy};
      Object.assign(popAt,{w,h,vw:vp.r,vh:vp.b});
    }
    // Written relative to its offset parent (the page itself unless an ancestor is positioned).
    const op=inspector.offsetParent, base=op&&op!==document.body&&op!==document.documentElement?op.getBoundingClientRect():{left:-sx,top:-sy};
    inspector.style.left=Math.round(popAt.x-sx-base.left)+'px';inspector.style.top=Math.round(popAt.y-sy-base.top)+'px';
  }
  const scroller=surface.parentElement;
  // A click elsewhere on the patch graph closes it (the click's own target then
  // acts as usual). Play, Undo, tabs and the rest of the desk leave it open, so
  // a cable can be watched and bypassed on the same phrase.
  document.addEventListener('pointerdown',e=>{
    closedByPointer=null;
    if(!popFor||!active()||inspectorEl.contains(e.target)||!$('graphDesk').contains(e.target))return;
    closedByPointer=popFor;closePopup(false);
  },true);
  // Whether this cable's pop-up is showing (or was until this very click), so a
  // repeated click on a shared endpoint moves on to the next cable.
  function popupShowing(id){return !!id&&(popFor===id||closedByPointer===id);}
  // Several cables on one endpoint: the first click opens the current (or
  // first) one, each further click the next; the pop-up's trace lists them all.
  function pickAt(list){
    const cur=currentCable(),at=list.findIndex(c=>c.id===cur?.id);
    if(at<0)return list[0];
    return popupShowing(cur.id)?list[(at+1)%list.length]:list[at];
  }
  // An OUT jack arms a new cable. Pressed again while armed, a jack with cables
  // selects its cable instead (cycling through several) and opens its pop-up.
  function wireSource(id,e){
    const own=project.routes.filter(r=>r.source===id);
    if(armedSource===id&&own.length){openPopup(pickAt(own).id,e?.detail?{x:e.clientX,y:e.clientY}:null);return;}
    armedSource=armedSource===id?null:id;sync();
  }
  function leaveStation(){
    for(const {marker,el} of restoreMaster.splice(0))marker.replaceWith(el);
    delete $('view-lab').dataset.part;
    station=null;$('stationNav').hidden=true;
    delete $('view-score').dataset.part;
  }
  function back(){
    const id=station;
    leaveStation();setView('patch');
    if(active()&&id&&!cards[id].hidden)(opener||cards[id].querySelector('.open')).focus();
    else focusEntry();
  }
  function open(id){
    // Stereo Out keeps Master, Space, Warmth and its meters on its face: no workstation.
    if(!active()||id==='stereoOut')return;
    opener=cards[id].contains(document.activeElement)?document.activeElement:cards[id].querySelector('.open');
    station=id;armedSource=null;
    $('stationName').textContent=names[id]+' workstation';$('stationNav').hidden=false;
    if(['melody','harmony','groove'].includes(id)){
      // Melody brings Play's own hook controls along (same buttons, same commands).
      if(id==='melody'){
        const el=$('hookCard'),marker=document.createComment('hookCard');
        el.before(marker);restoreMaster.push({marker,el});$('voiceEditor').before(el);
      }
      $('view-score').dataset.part=id;setView('score');
    }else if(id==='inputs'||id==='inputs2'){
      $('view-lab').dataset.part='inputs';
      setView('lab');
      if(id==='inputs2'){openSecondary();return;}
    }else {
      const type=G.instanceType(id);
      $('waveEditor').querySelector('h3').textContent=names[id];
      for(const el of $('waveEditor').querySelectorAll('[data-source-editor]'))el.hidden=el.dataset.sourceEditor!==type;
      $('customSource').hidden=type==='wave';
      $('valueName').textContent=type==='manual'?'Dial (0–1)':'Random seed';
      Object.assign($('sourceValue'),type==='manual'?{min:0,max:1,step:0.01}:{min:1,max:4294967295,step:1});
      sync();
    }
    $('graphBack').focus();
  }
  function focusEntry(){(active()?$('addModule'):patchSrcEls.wave).focus();}
  const custom=make('label');custom.id='customSource';
  const valueName=make('span');valueName.id='valueName';
  const value=make('input');value.id='sourceValue';value.type='number';
  custom.append(valueName,' ',value);
  function phaseControl(host,getId){
    const row=make('label','face-row','Phase ° ');
    const phase=make('input','phase-input');
    Object.assign(phase,{type:'number',min:'0',max:'360',step:'1'});
    phase.onchange=()=>{
      const id=getId();
      if(!phase.checkValidity()||!Number.isInteger(phase.valueAsNumber)){
        phase.value=Math.round((project.sources[id].phase||0)*360);return;
      }
      dispatch(M.commands.setSource(id,{phase:phase.valueAsNumber/360}));
    };
    row.append(phase);host.append(row);return phase;
  }
  const stationPhase=phaseControl($('waveEditor'),()=>station);
  for(const label of $('waveEditor').querySelectorAll('label'))label.dataset.sourceEditor='wave';
  $('waveEditor').append(custom);
  value.onchange=()=>{
    if(!value.checkValidity()||!Number.isFinite(value.valueAsNumber)){sync();return;}
    dispatch(M.commands.setSource(station,{[G.instanceType(station)==='manual'?'value':'seed']:value.valueAsNumber}));
  };
  $('graphShape').onchange=e=>dispatch(M.commands.setSource(station,{shape:e.target.value}));
  $('graphPeriod').onchange=e=>dispatch(M.commands.setSource(station,{periodBars:Number(e.target.value)}));
  $('graphToggle').onclick=()=>{list=!list;armedSource=null;sync();};
  $('graphReset').onclick=()=>{
    // Reset positions only: a source already on the desk stays there, at its tray position.
    const next=structuredClone(G.DEFAULT_LAYOUT);
    for(const id of Object.keys(trayPositions))if(placed(id))next[id]={...trayPositions[id]};
    for(const id of G.optionalIds(project))if(!next[id])next[id]=M.freePosition(next);
    layoutEdit(next,'reset layout');surface.parentElement.scrollTo(0,0);};
  $('graphBack').onclick=back;

  // C6/D2c: each optional source carries its own settings on its face. Removal
  // lives in its ••• card menu, named with the cables it takes.
  // Inputs and selects never start a panel drag (only the nameplate and jacks do).
  const faceControls={};
  function faceTrace(shape){
    return Array.from({length:61},(_,i)=>(i?'L':'M')+(2+i*2.6).toFixed(1)+' '+(13-10*G.waveShape(shape,i/60)).toFixed(1)).join(' ');
  }
  function buildSourceFace(id,card){
    const box=make('div','face-source');const c=faceControls[id]={box};
    const type=G.instanceType(id);
    if(type==='wave'){
      const s=document.createElementNS('http://www.w3.org/2000/svg','svg');
      s.setAttribute('viewBox','0 0 160 26');s.setAttribute('class','face-trace');s.setAttribute('aria-hidden','true');
      const path=document.createElementNS('http://www.w3.org/2000/svg','path'),dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
      path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');dot.setAttribute('r','2.6');dot.setAttribute('fill','#f3bf77');
      s.append(path,dot);c.trace={path,dot};
      const shape=make('select');shape.setAttribute('aria-label',names[id]+' shape');
      for(const [v,t] of [['sine','Sine'],['triangle','Triangle'],['square','Square'],['saw','Sawtooth']])shape.add(new Option(t,v));
      const cycle=make('select');cycle.setAttribute('aria-label',names[id]+' cycle');
      for(const n of [1,2,4])cycle.add(new Option(n+(n===1?' bar':' bars'),String(n)));
      shape.onchange=()=>dispatch(M.commands.setSource(id,{shape:shape.value}));
      cycle.onchange=()=>dispatch(M.commands.setSource(id,{periodBars:Number(cycle.value)}));
      const row=make('div','face-row');row.append(shape,cycle);
      box.append(s,row);Object.assign(c,{shape,cycle,phase:phaseControl(box,()=>id)});
    }else if(type==='manual'){
      // D2c: a horizontal single control on the shared range component.
      const dial=rangeControl({id:'faceManual'+id.slice(6),label:'Value',name:names[id]+' value',parent:box,
        onPreview:v=>{project.sources[id].value=v/100;setDirty(true);if(id==='manual')manualDialCtl?.preview(v);faces(shown?.event);},
        onCommit:(v,prev)=>{project.sources[id].value=prev/100;dispatch(M.commands.setSource(id,{value:v/100}));}});
      c.dial=dial;
    }else{
      const seed=make('input');seed.type='number';seed.min='1';seed.max='4294967295';seed.step='1';
      seed.setAttribute('aria-label',names[id]+' seed');
      seed.onchange=()=>{
        if(!seed.checkValidity()||!Number.isInteger(seed.valueAsNumber)){seed.value=project.sources[id].seed;return;}
        dispatch(M.commands.setSource(id,{seed:seed.valueAsNumber}));
      };
      const row=make('label','face-row','Seed ');row.append(seed);box.append(row);c.seed=seed;
    }
    card.append(box);
  }
  // W4 · Groove's Lift: a base chance per bar that works with no cable; lift
  // cables add to it (see G.step). The readout keeps the chance, this bar's
  // draw and the hits actually added apart; Audition plays the figure at once.
  let liftFace=null;
  function buildLiftFace(card){
    const face=make('div','lift-face');
    const ctl=rangeControl({id:'faceLift',label:'Lift',name:'Lift, pickup chance per bar',parent:face,cls:'face-range',
      onPreview:v=>{project.liftBase=v/100;setDirty(true);faces(shown?.event);},
      onCommit:(v,prev)=>{project.liftBase=prev/100;const cmd=M.commands.setMacro({liftBase:v/100});cmd.label='Lift';dispatch(cmd);}});
    ctl.set(Math.round(G.liftBase(project)*100));
    const read=make('div','lift-readout');read.id='liftReadout';
    const cell=(k,label)=>{const sp=make('span');sp.dataset.k=k;sp.append(make('b','','—'),label);return sp;};
    read.append(cell('chance','chance'),cell('draw','this bar'),cell('added','hits added'));
    const audition=button('Audition pickup',()=>auditionLift(),'lift-audition');
    audition.setAttribute('aria-label','Audition pickup: play the beat-4 shaker figure now');
    face.append(read,audition);card.append(face);
    liftFace={ctl,read,audition};affects.lift=[ctl.box];
  }
  function liftFaceShow(lr){
    if(!liftFace)return;
    const n=Object.keys(G.LIFT_FIGURE).length;
    const vals={chance:Math.round(lr.chance*100)+'%',
      draw:lr.u===null?'—':lr.u.toFixed(2)+(lr.drawn?' · pickup':' · none'),
      added:!lr.live?'—':lr.added+' of '+n};
    for(const sp of liftFace.read.children){
      const b=sp.firstChild;if(b.textContent!==vals[sp.dataset.k])b.textContent=vals[sp.dataset.k];
    }
    const label='Lift · chance '+vals.chance+(lr.live?', bar '+(lr.bar+1)+' draw '+vals.draw+', '+vals.added+' hits added'+(lr.drawn&&!lr.added?' (written triplets fill the slots)':''):'');
    if(liftFace.read.getAttribute('aria-label')!==label){liftFace.read.setAttribute('aria-label',label);liftFace.read.setAttribute('role','group');}
    liftFace.ctl.now(project.routes.some(r=>r.target==='lift')?Math.round(lr.chance*100):null);
  }
  function wavePosition(id,event){
    const {periodBars,phase=0}=project.sources[id];
    const step=event?.motionStep??selectedBar*16;
    return (phase+(id==='wave'&&Number.isFinite(event?.phase)?event.phase:step/(periodBars*16)))%1;
  }
  function syncSourceFaces(event){
    for(const [id,c] of Object.entries(faceControls)){
      if(cards[id].hidden)continue;
      const n=project.routes.filter(r=>r.source===id).length;
      const visible=n?'Remove + '+n+(n===1?' cable':' cables'):'Remove';
      const remove=cardMenus[id].remove;
      if(remove.textContent!==visible){remove.textContent=visible;remove.setAttribute('aria-label',visible+' · '+names[id]);}
      for(const el of c.box.querySelectorAll('input,select,button'))el.disabled=locked;
      cardMenus[id].button.disabled=locked;
      const type=G.instanceType(id);
      if(type==='wave'){
        const {shape,periodBars,phase=0}=project.sources[id];
        if(document.activeElement!==c.phase)c.phase.value=Math.round(phase*360);
        if(document.activeElement!==c.shape)c.shape.value=shape;
        if(document.activeElement!==c.cycle)c.cycle.value=String(periodBars);
        if(c.trace.shape!==shape){c.trace.path.setAttribute('d',faceTrace(shape));c.trace.shape=shape;}
        const p=wavePosition(id,event);c.trace.dot.setAttribute('cx',(2+156*p).toFixed(1));c.trace.dot.setAttribute('cy',(13-10*G.waveShape(shape,p)).toFixed(1));
      }else if(type==='manual'){
        c.dial.set(Math.round(project.sources[id].value*100));
      }else if(document.activeElement!==c.seed)c.seed.value=String(project.sources[id].seed);
    }
  }
  // Removal is one command with one labelled Undo; focus returns to Add module.
  function removeSource(id){
    const cmd=M.commands.removeSource(id);
    if(armedSource===id)armedSource=null;
    selection.delete(id);
    if(currentCable()?.source===id)selectedCableId=null;
    closeMenu();
    dispatch(cmd,{message:'Removed '+names[id]+'. Undo puts it back with its cables.'});
    if(active())$('addModule').focus();
  }

  // Group membership is an editing aid; only source settings and selected
  // internal connections enter the tab-local clipboard.
  const selection=new Set();
  let clipboard=null;
  const group=make('div','rack-group');
  const groupInfo=make('span','');
  groupInfo.setAttribute('role','status');
  const groupCopy=button('Copy group',()=>copy([...selection]));
  const groupClear=button('Clear selection',clearSelection);
  const pasteButton=button('Paste',()=>paste(),'paste-modules');
  group.append(groupInfo,groupCopy,groupClear);
  $('graphReset').before(group,pasteButton);
  function syncSelection(){
    for(const id of selection)if(!placed(id))selection.delete(id);
    const modules=[...selection].filter(optional).length;
    group.hidden=!selection.size;
    groupInfo.textContent=selection.size+' selected · Include destinations to keep their cables.';
    groupCopy.disabled=!modules;
    pasteButton.hidden=!clipboard;
    for(const [id,{menu}] of Object.entries(cardMenus)){
      if(cards[id].hidden)continue;
      const chosen=selection.has(id);
      cards[id].classList.toggle('rack-selected',chosen);
      menu.querySelector('.face-select').textContent=chosen?'Deselect':'Select for group';
      if(!optional(id))continue;
      menu.querySelector('.face-paste').setAttribute('aria-disabled',String(!clipboard));
      menu.querySelector('.face-copy').textContent=chosen&&selection.size>1?'Copy group':'Copy';
      menu.querySelector('.face-duplicate').textContent=chosen&&selection.size>1?'Duplicate group':'Duplicate';
    }
  }
  function clearSelection(){selection.clear();closeMenu();syncSelection();}
  function toggleSelection(id){
    closeMenu(true);
    if(selection.has(id))selection.delete(id);else selection.add(id);
    syncSelection();
  }
  function menuAction(name,key,handler){
    const item=button(name,()=>{if(item.getAttribute('aria-disabled')!=='true')handler();},'face-'+key);
    item.setAttribute('role','menuitem');return item;
  }
  function copy(ids){
    closeMenu(true);
    clipboard=M.copyModules(project,ids);
    const n=clipboard.modules.length;
    msg('Copied '+n+(n===1?' module':' modules')+' with '+clipboard.routes.length+' internal cables.');
    syncSelection();return clipboard;
  }
  function paste(contents=clipboard,verb='paste'){
    closeMenu(true);
    if(!contents||locked)return false;
    const command=M.commands.pasteModules(contents,verb);
    if(!dispatch(command)){
      if(active())$('patchHint').textContent=$('message').textContent;
      return false;
    }
    clearSelection();
    const first=command.added[0];
    if(active()){
      closePopup();
      cards[first].scrollIntoView({block:'nearest',inline:'nearest'});
      cards[first].querySelector('.plate').focus({preventScroll:true});
    }
    msg(names[first]+(command.added.length>1?' and '+(command.added.length-1)+' more':'')+' added.');
    return first;
  }
  function duplicate(id){
    return paste(M.copyModules(project,active()&&selection.has(id)?[...selection]:[id]),'duplicate');
  }

  // One small menu pattern for Add module and the ••• card menus: a button that
  // opens a list of menu items; arrows move, Escape closes back to the button.
  function menuItems(menu){return [...menu.querySelectorAll('[role=menuitem]')];}
  function showMenu(button,menu,focusFirst=true){
    if(openMenu&&openMenu.menu!==menu)closeMenu();
    menu.hidden=false;button.setAttribute('aria-expanded','true');openMenu={button,menu};
    if(menu.classList.contains('card-menu-list')){
      menu.classList.toggle('above',button.getBoundingClientRect().bottom+menu.offsetHeight>surface.getBoundingClientRect().bottom);
    }
    if(focusFirst){const items=menuItems(menu);(items.find(i=>i.getAttribute('aria-disabled')!=='true')||items[0])?.focus();}
  }
  function closeMenu(returnFocus=false){
    if(!openMenu)return false;
    const {button,menu}=openMenu;openMenu=null;
    menu.hidden=true;button.setAttribute('aria-expanded','false');
    if(returnFocus)button.focus();
    return true;
  }
  function menuKeys(button,menu){
    button.addEventListener('keydown',e=>{
      if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();showMenu(button,menu);}
    });
    menu.addEventListener('keydown',e=>{
      const items=menuItems(menu),at=items.indexOf(document.activeElement);
      const move={ArrowDown:1,ArrowUp:-1}[e.key];
      if(move){e.preventDefault();items[(at+move+items.length)%items.length].focus();}
      else if(e.key==='Home'||e.key==='End'){e.preventDefault();items[e.key==='Home'?0:items.length-1].focus();}
      else if(e.key==='Tab')closeMenu();
    });
  }
  document.addEventListener('pointerdown',e=>{
    if(openMenu&&!openMenu.menu.contains(e.target)&&!openMenu.button.contains(e.target))closeMenu();
  },true);
  // The persistent palette: every optional kind, placed kinds disabled “On desk”.
  const palette={};
  function syncPalette(){
    for(const [id,item] of Object.entries(palette)){
      const on=!!placed(id);
      const full=G.optionalCount(project)>=G.MAX_OPTIONAL;
      item.setAttribute('aria-disabled',String(on||locked||full));
      item.querySelector('small').textContent=on?'On desk':full?'Rack full':'';
    }
    $('addModule').disabled=locked;
  }
  $('addModule').onclick=()=>openMenu?.menu===$('addModuleMenu')?closeMenu():showMenu($('addModule'),$('addModuleMenu'),true);
  menuKeys($('addModule'),$('addModuleMenu'));

  // W4: a card that grows or shrinks (a Now line appears, a readout wraps)
  // redraws the wires at once, so they always end on the jack and socket.
  const cardSizes=typeof ResizeObserver==='function'?new ResizeObserver(()=>{if(active())draw();}):null;
  for(const [id,name] of Object.entries(names)){
    const card=make('section','graph-module size-'+sizes[id]);cards[id]=card;card.dataset.module=id;card.setAttribute('aria-label',name);
    const head=make('header'), plate=button(name,null,'plate');
    const tools=make('span','card-tools');
    plate.title=id==='stereoOut'?'Drag to move · arrow keys to nudge':'Drag to move · arrow keys to nudge · Enter to open';
    plate.setAttribute('aria-label',name+' nameplate. Arrow keys move'+(id==='stereoOut'?'.':', Enter opens.'));
    if(id!=='stereoOut'){
      const enter=button('Open',()=>open(id),'open');
      enter.setAttribute('aria-label','Open '+name);tools.append(enter);
    }
    if(optional(id)||inputs[id]?.length){
      const more=button('•••',null,'card-menu');
      more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');more.setAttribute('aria-label',name+' menu');
      const list=make('div','card-menu-list');list.setAttribute('role','menu');list.setAttribute('aria-label',name+' menu');list.hidden=true;
      list.id='menu-'+id;more.setAttribute('aria-controls',list.id);
      const remove=button('Remove',()=>removeSource(id),'face-remove');remove.setAttribute('role','menuitem');
      if(optional(id)){
        card.classList.add('rack-source');
        list.append(remove);
        list.append(menuAction('Duplicate','duplicate',()=>duplicate(id)));
        list.append(menuAction('Copy','copy',()=>copy(selection.has(id)?[...selection]:[id])));
        list.append(menuAction('Paste','paste',()=>paste()));
      }
      list.append(menuAction('Select for group','select',()=>toggleSelection(id)));
      more.onclick=()=>openMenu?.menu===list?closeMenu():showMenu(more,list);
      menuKeys(more,list);
      cardMenus[id]={button:more,menu:list,remove};
      tools.append(more,list);
    }
    if(cardMenus[id]){
      plate.onclick=e=>{if(e.shiftKey)toggleSelection(id);};
      plate.title+=' · Shift+click to group';
    }
    plate.onkeydown=e=>{
      if(e.shiftKey&&e.key===' '&&cardMenus[id]){e.preventDefault();toggleSelection(id);return;}
      if(e.key==='Enter'||e.key===' '){e.preventDefault();open(id);return;}
      const delta={ArrowRight:[1,0],ArrowLeft:[-1,0],ArrowDown:[0,1],ArrowUp:[0,-1]}[e.key];
      if(!delta)return;
      e.preventDefault();const p=point(id,placed(id));
      place(id,{x:p.x+delta[0]*16,y:p.y+delta[1]*16});
    };
    head.append(plate,tools);card.append(head,make('small'));
    // The voice of each part, picked on its node face (C4). D2c groups bass and
    // pad, each with its own controls.
    const groups={};
    for(const [role,short] of {melody:[['pulse','Voice']],harmony:[['bass','Bass'],['pad','Pad']]}[id]||[]){
      const group=id==='harmony'?make('div','face-group'):card;
      if(id==='harmony'){group.dataset.group=role;card.append(group);groups[role]=group;}
      const label=make('label','face-voice',short+' ');
      const select=make('select');select.dataset.voiceRole=role;
      select.setAttribute('aria-label',name+' '+VOICE_TITLES[role].toLowerCase());
      label.append(select);group.append(label);
    }
    card.ondblclick=e=>{if(e.target===plate||e.target===card||e.target===head)open(id);};
    if(id==='harmony'){
      const duck=mixControl('padDuck',{id:'facePadDuck',label:'Pad breath',name:'Harmony pad breath',parent:groups.pad,cls:'face-range'});
      affects.padDuck=[duck.box];
    }
    if(id==='melody'){
      // Pulse brightness has no set control: its set point is 1500 Hz. The
      // violet Now marker shows the presented event's cutoff beside it.
      const bright=make('div','face-bright');bright.dataset.affects='cutoff';
      const head=make('div','fb-head');
      const now=make('span','rc-now');now.hidden=true;now.setAttribute('aria-live','off');
      head.append(make('span','fb-label','Brightness'),now,make('span','rc-value','1500 Hz'));
      const track=make('span','fb-track');track.setAttribute('aria-hidden','true');
      track.append(make('i','fb-set'),make('i','rc-now-mark'));
      bright.append(head,track);card.append(bright);
      bright.setAttribute('role','group');bright.setAttribute('aria-label','Pulse brightness, set 1500 Hz');
      affects.cutoff=[bright];
    }
    let socketsAt=card;
    if(id==='stereoOut'){
      // Master, Space and Warmth on the face, upright, with labelled L/R meters.
      const bank=make('div','mixer-bank');
      const master=mixControl('volume',{id:'outVolume',label:'Master',name:'Stereo Out master level',vertical:true,parent:bank});
      const space=mixControl('reverb',{id:'outReverb',label:'Space',name:'Stereo Out space',vertical:true,parent:bank});
      const warm=mixControl('warmth',{id:'outWarmth',label:'Warmth',name:'Stereo Out warmth',vertical:true,parent:bank});
      const meter=make('div','out-meter');meter.id='outMeter';
      meter.setAttribute('role','img');
      for(const ch of ['L','R']){const row=make('span','out-ch');row.dataset.ch=ch;row.append(make('i'),make('b','',ch));meter.append(row);}
      bank.append(meter);card.append(bank);
      affects.reverb=[space.box];affects.warmth=[warm.box];
      void master;
    }
    if(id==='groove')buildLiftFace(card);
    if(groups.pad)socketsAt=groups.pad;
    for(const [kind,keys] of [['target',inputs[id]||[]],['source',outputs[id]||[]]]){
      for(const key of keys){
        const name=(kind==='source'?G.patchSources:G.patchTargets)[key];
        const port=button('',e=>{
          if(kind==='target'){
            if(!armedSource&&!project.routes.some(r=>r.target===key)){
              $('patchHint').textContent=G.patchTargets[key]+' is free. Choose an OUT jack first, then this IN socket.';return;
            }
            anchorNext(e);chooseTarget(key);return;
          }
          wireSource(key,e);
          if(!e.detail && armedSource)surface.querySelector('[data-target]:enabled')?.focus();
        },'port '+(kind==='source'?'out':'in'));
        // One button covers the label and the socket: IN + parameter on the
        // left edge, signal + OUT beside a square jack on the right edge.
        if(kind==='target')port.append(make('span','socket'),make('span','io','IN'),make('span','pname',name),make('span','pval'));
        else port.append(make('span','pval'),make('span','pname',name),make('span','io','OUT'),make('span','jack'));
        if(key==='arousal'){
          port.title='Experimental · EEG Arousal Ratio';
          port.querySelector('.pname').textContent='Arousal · experimental';
        }
        for(const el of port.querySelectorAll('.socket,.jack'))el.setAttribute('aria-hidden','true');
        port.onkeydown=e=>{
          if(kind!=='target'||!armedSource||!['ArrowDown','ArrowUp'].includes(e.key))return;
          const choices=[...surface.querySelectorAll('[data-target]:enabled')];
          const step=e.key==='ArrowDown'?1:-1;
          e.preventDefault();choices[(choices.indexOf(port)+step+choices.length)%choices.length].focus();
        };
        for(const [type,on] of [['pointerenter',true],['focus',true],['pointerleave',false],['blur',false]])
          port.addEventListener(type,()=>traceOn(on?{key}:null));
        port.dataset[kind]=key;ports[key]=port;port.append(make('span','sr-only'));portLabel(key,kind==='source'?' output':' input');
        // Melody's control jacks show the effective value and the chosen one, as in the list view.
        if(['redraw','spread','leap'].includes(key)){
          const meter=make('span','jack-meter');meter.setAttribute('aria-hidden','true');
          meter.append(make('span','jack-fill'),make('span','jack-chosen'));
          port.append(meter);jackMeters[key]=meter;
        }
        ports[key]=port;(kind==='target'?socketsAt:card).append(port);
      }
    }
    if(id==='melody'){
      const hook=button('Hook & Markov',()=>{open('melody');
        $({original:'original',variation:'variation',learned:'learnedHook'}[project.hookMode]||'original').focus();},'face-hook');
      hook.setAttribute('aria-label','Hook & Markov, in the Melody workstation');
      // The chain at work: its graph with the move just taken, and the odds for the next onset.
      const face=make('div','face-markov');
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.id='faceChainSvg';svg.setAttribute('class','chain-svg face-chain');svg.setAttribute('viewBox','0 0 320 128');svg.setAttribute('role','img');
      const odds=make('div','face-odds');odds.id='faceOdds';
      face.append(svg,odds);
      // Markov surprise leaves right below the inputs, high on the card, so an
      // older saved layout with Harmony close underneath still leaves it clickable.
      card.append(hook,face);
    }
    if(optional(id))buildSourceFace(id,card);
    if(optional(id))card.append(ports[outputs[id][0]]);   // the OUT jack closes the face
    surface.append(card);cardSizes?.observe(card);
  }
  // W4 · trace a change in one action: a destination control's label opens
  // the pop-up for a cable into it, which lists every cable reaching it.
  for(const [key,boxes] of Object.entries(affects)){
    for(const lab of boxes.flatMap(b=>[...b.querySelectorAll('.rc-label,.fb-label')])){
      lab.classList.add('traceable');lab.title='Show what moves '+G.patchTargets[key];
      lab.addEventListener('click',e=>{
        if(!active())return;
        const list=project.routes.filter(r=>r.target===key);
        if(!list.length){$('patchHint').textContent=G.patchTargets[key]+' is free: nothing moves it. Choose an OUT jack, then its IN socket.';return;}
        e.preventDefault();anchorNext(e);
        const pick=pickAt(list);selectedCableId=pick.id;armedSource=null;requestOpen(pick.id);sync();
        $('signalDepth').focus({preventScroll:true});
      });
    }
  }
  for(const id of Object.keys(trayPositions)){
    const b=button('',()=>{
      if(b.getAttribute('aria-disabled')==='true')return;
      closeMenu();place(id,trayPositions[id]);
    });
    b.setAttribute('role','menuitem');b.dataset.kind=id;
    b.append(make('span','',names[id]),' ',make('small'));
    b.onpointerdown=e=>{
      if(e.button!==0||!active()||b.getAttribute('aria-disabled')==='true')return;
      const start={x:e.clientX,y:e.clientY};let dragged=false;
      b.setPointerCapture(e.pointerId);
      b.onpointermove=move=>{
        if(Math.hypot(move.clientX-start.x,move.clientY-start.y)>4)dragged=true;
        b.classList.toggle('placing',dragged);
      };
      const finish=up=>{
        cancelTray=null;b.onpointermove=b.onpointerup=b.onpointercancel=null;
        b.classList.remove('placing');
        if(!dragged)return;
        suppressClick(b);
        const rect=surface.getBoundingClientRect();
        if(up.type==='pointerup'&&active()&&surface.contains(document.elementFromPoint(up.clientX,up.clientY))){
          closeMenu();place(id,{x:up.clientX-rect.left-12,y:up.clientY-rect.top-12});
        }
      };
      b.onpointerup=b.onpointercancel=finish;
      cancelTray=()=>{canceledTap=b;finish({type:'pointercancel'});};
    };
    palette[id]=b;trays[id]=b;$('addModuleMenu').append(b);
  }
  function suppressClick(el){
    const swallow=ev=>{ev.preventDefault();ev.stopImmediatePropagation();};
    el.addEventListener('click',swallow,true);
    setTimeout(()=>el.removeEventListener('click',swallow,true),0);
  }
  surface.onpointerdown=e=>{
    if(!active()||e.button!==0||gesture)return;
    const plate=e.target.closest('.plate'),src=e.target.closest('[data-source]');
    if((!plate&&!src)||(plate&&e.shiftKey))return;
    const id=e.target.closest('[data-module]').dataset.module;
    gesture={id,pointer:e.pointerId,el:e.target,x:e.clientX,y:e.clientY,start:point(id,placed(id)),src:src?.dataset.source};
    e.target.setPointerCapture(e.pointerId);
  };
  surface.onpointermove=e=>{
    const g=gesture;if(!g||e.pointerId!==g.pointer)return;
    const dx=e.clientX-g.x,dy=e.clientY-g.y;
    if(!g.moved&&Math.hypot(dx,dy)<4)return;
    g.moved=true;
    if(g.src){
      if(armedSource!==g.src){armedSource=g.src;sync();}
      const origin=surface.getBoundingClientRect(), jack=g.el.getBoundingClientRect();
      const x=jack.right-origin.left,y=jack.top+jack.height/2-origin.top;
      if(!pending.isConnected)wires.append(pending);
      pending.setAttribute('d','M '+x+' '+y+' Q '+(x+40)+' '+y+' '+(e.clientX-origin.left)+' '+(e.clientY-origin.top));
      return;
    }
    g.pos=position(g.id,{x:g.start.x+dx,y:g.start.y+dy});draw();
  };
  function cancel(){
    if(cancelTray)cancelTray();
    if(gesture)canceledTap=gesture.el;
    if(gesture?.el.hasPointerCapture(gesture.pointer))gesture.el.releasePointerCapture(gesture.pointer);
    pending.removeAttribute('d');gesture=null;armedSource=null;
  }
  surface.onpointerup=e=>{
    const g=gesture;if(!g||g.pointer!==e.pointerId)return;
    pending.removeAttribute('d');gesture=null;
    if(!g.moved)return;
    // The compatibility click follows pointerup, even after a captured drop.
    suppressClick(surface);
    if(g.src){
      const tgt=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-target]');
      if(tgt&&surface.contains(tgt)&&!tgt.disabled){pendingAnchor={x:e.clientX,y:e.clientY};chooseTarget(tgt.dataset.target);}
      else{armedSource=null;sync();}
    }else if(g.pos)place(g.id,g.pos);
  };
  surface.onpointercancel=()=>{cancel();sync();};
  $('graphDesk').addEventListener('pointerdown',()=>{canceledTap=null;},true);
  $('graphDesk').addEventListener('click',e=>{
    if(e.detail && canceledTap===e.target){e.stopImmediatePropagation();e.preventDefault();canceledTap=null;}
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    if(typeof pianoRoll!=='undefined'&&pianoRoll.ownsEscape(e))return;
    // The open “Why this note” panel is inner to the workstation: it closes first.
    if(whyState)return;
    // An open menu is the innermost mode: it closes first, back to its button.
    if(openMenu){e.preventDefault();e.stopPropagation();closeMenu(true);return;}
    if(station){e.preventDefault();back();}
    else if(active()&&(armedSource||gesture||cancelTray)){
      e.preventDefault();e.stopPropagation();const src=armedSource;cancel();sync();ports[src]?.focus();
    }
    // W4: then the connection pop-up; focus returns to its wire when it was inside.
    else if(active()&&popFor){
      e.preventDefault();e.stopPropagation();
      const inside=inspectorEl.contains(document.activeElement)||!!document.activeElement?.dataset?.wire;
      closePopup(inside);
    }else if(active()&&selection.size){e.preventDefault();clearSelection();}
  },true);
  wide.addEventListener('change',()=>{cancel();if(station)back();else sync();});
  window.addEventListener('resize',()=>{if(active()){cancel();refresh(locked);}});
  function changingView(next){
    if(next!==view){cancel();closeMenu();}
    const expected=['inputs','inputs2'].includes(station)?'lab':['melody','harmony','groove'].includes(station)?'score':'patch';
    if(station && next!==expected)leaveStation();
  }
  // UX-3: select one cable, bring its wire (or its list row) into view and put
  // focus in its inspector, so a route made elsewhere can be followed here.
  function revealCable(id){
    selectedCableId=id;armedSource=null;
    if(active()){
      requestOpen(id);refresh();
      // Bring the wire into view, then open the pop-up beside its visible endpoint.
      wires.querySelector(`[data-wire="${id}"]`)?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      popAt=null;refresh();
    }else{
      refresh();
      $('patchCableList').scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    }
    $('signalDepth').focus({preventScroll:true});
  }
  // After a cable goes, keep keyboard focus on something that can rewire or undo it.
  function focusAfterRemove(source){
    const graphPort=active()&&ports[source]&&!cards[ports[source].closest('section').dataset.module]?.hidden?ports[source]:null;
    const listJack=!active()&&patchSrcEls[source]&&!patchSrcEls[source].disabled&&patchSrcEls[source].offsetParent?patchSrcEls[source]:null;
    (graphPort||listJack||$('deskUndo')).focus();
  }
  // Set/Now for Pulse brightness: the set point stays at 1500 Hz; the violet
  // Now value follows the presented event while a cable reaches it.
  function presented(e){
    mixNow(e);
    // The other faces redraw on beats. A one-step trigger needs its falling
    // edge on the very next sixteenth, before that slower redraw.
    if(active()&&e&&e.i%4!==0)for(const key of ['beat','chord']){
      const out=ports[key].querySelector('.pval');
      if(out.textContent!=='0%')out.textContent='0%';
    }
    const box=affects.cutoff[0];
    const routed=!!e&&Number.isFinite(e.cutoff)&&project.routes.some(r=>r.target==='cutoff');
    const now=box.querySelector('.rc-now'),mark=box.querySelector('.rc-now-mark');
    if(now.hidden===routed){now.hidden=mark.hidden=!routed;}
    if(!routed)return;
    const text='Now '+Math.round(e.cutoff)+' Hz';
    if(now.textContent!==text)now.textContent=text;
    box.style.setProperty('--now',Math.max(0,Math.min(1,(Math.log2(e.cutoff/1500)+2.2)/4.4)).toFixed(4));
  }
  return {duplicate,copy,paste,clearSelection,removeSource,sync:refresh,faces,focusEntry,leaveStation,changingView,focusAfterRemove,revealCable,presented,
    requestOpen,pickAt,anchorNext,popupFor:()=>popFor,closePopup,settle};
})();
