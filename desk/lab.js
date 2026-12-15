'use strict';
// Desk lab: blind A/B echo, the EEG spectrum, heart input and the input
// preview clock.
// Blind A/B Echo Lab
function shuffleBlindPair(announce=true){
  abPair=Math.random()<0.5?['centre','pingpong']:['pingpong','centre'];
  $('abReveal').hidden=true;
  for(const id of ['voteA','voteB','voteSame'])press($(id),false);
  if(announce)msg('New blind A/B pair generated (loudness & timing matched).');
}

let abRequest=0;
function stopAb(){
  abRequest++;
  clearInterval(abTimer);abTimer=null;abMode=null;
  if(abSound){abSound.close();abSound=null;}
  $('abStop').disabled=true;
  press($('abPlayA'),false);press($('abPlayB'),false);
}

async function startAb(which){
  stop();stopAb();
  const request=abRequest;
  try {
    ctx??=new AudioContext();await ctx.resume();
    if(request!==abRequest||document.hidden)return;
    abSound=new GrooveSound(ctx,project.volume);
    abMode=abPair[which==='A'?0:1];
    abTick=0;abDue=ctx.currentTime+.03;
    $('abStop').disabled=false;
    press($('abPlayA'),which==='A');press($('abPlayB'),which==='B');
    const scheduleAb=()=>{
      if(!abMode)return;
      if(abDue<ctx.currentTime)abDue=ctx.currentTime+.008;
      while(abDue<ctx.currentTime+.085){
        const bar=Math.floor(abTick/16)%4;
        const simP={...project,hookMode:'original',variation:false,routes:[],bypass:true,echoMode:abMode};
        const ev=G.step(simP,bar*16+(abTick%16),project.progression[bar],abTick);
        abSound.play(ev,abDue);
        abDue+=ev.time;abTick++;
      }
    };
    scheduleAb();
    abTimer=setInterval(scheduleAb,22);
    msg('Playing blind Mix '+which+' (4-bar loop).');
  }catch(err){if(request===abRequest){stopAb();msg('Playback unavailable · '+err.message);}}
}

function revealAb(choice){
  for(const id of ['voteA','voteB','voteSame'])press($(id),false);
  if(choice==='A')press($('voteA'),true);
  else if(choice==='B')press($('voteB'),true);
  else if(choice==='same')press($('voteSame'),true);
  const label=m=>m==='pingpong'?'Alternating L/R repeats':'Centre repeats';
  $('abReveal').hidden=false;
  $('abRevealTitle').textContent='Mix A = '+label(abPair[0])+' · Mix B = '+label(abPair[1]);
  $('abRevealCopy').textContent=(choice==='skip'?'Revealed without vote. ':'Choice recorded ('+choice+'). ')
    +'Both mixes share identical notes, level, and 375 ms / 750 ms dotted-eighth spacing. This contrast isolates spatial repeat motion; perceived psychedelia and EEG alpha peak are tested separately in the pilot protocol.';
  const svg=$('abRevealSvg');
  svg.replaceChildren();
  const mk=(tag,attrs)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;};
  [0,1].forEach(idx=>{
    const y=18+idx*24, mode=abPair[idx];
    svg.append(mk('text',{x:4,y:y+3,fill:'#d6e7f5','font-size':10}),mk('line',{x1:46,y1:y,x2:234,y2:y,stroke:'#3c5064','stroke-width':1.5}));
    svg.children[svg.children.length-2].textContent='Mix '+(idx?'B':'A');
    svg.append(mk('circle',{cx:140,cy:y,r:4,fill:'#f0b35a'}));
    const t1=mode==='pingpong'?78:140, t2=mode==='pingpong'?202:140;
    svg.append(mk('circle',{cx:t1,cy:y,r:4,fill:'none',stroke:'#f0b35a','stroke-width':1.8}));
    svg.append(mk('circle',{cx:t2,cy:y,r:3,fill:'none',stroke:'#f0b35a','stroke-width':1.5}));
    if(mode==='pingpong')svg.append(mk('path',{d:`M140 ${y} Q109 ${y-12} 78 ${y} M78 ${y} Q140 ${y-14} 202 ${y}`,fill:'none',stroke:'#f0b35a','stroke-dasharray':'3 2','stroke-width':1.2}));
  });
}

// EEG spectrum, heart input and conditioning
// The published AF7 minute (Collective music/eeg). The session is chosen by
// its stamp, never by its place in the manifest, and every field the decoder
// relies on is checked before decoding. A new published minute needs a new
// stamp here.
const AF7={dir:document.body.hasAttribute('data-collective')?'../music/eeg/':'../cyborg-collective/music/eeg/',stamp:'20261104_053232',electrode:'AF7',fs:256,seconds:60,lead:512};
AF7.samples=AF7.fs*AF7.seconds+2*AF7.lead;   // 16,384 samples · 32,768 bytes · 15,360 after the lead trim
const bytes=n=>n.toLocaleString('en-US');
function af7Session(manifest){
  if(!manifest||!Array.isArray(manifest.sessions))throw Error('manifest has no sessions list');
  const s=manifest.sessions.find(x=>x&&x.stamp===AF7.stamp);
  if(!s)throw Error('session '+AF7.stamp+' is not in the manifest');
  if(s.electrode!==AF7.electrode)throw Error('session '+AF7.stamp+' is electrode '+s.electrode+', expected '+AF7.electrode);
  if(s.fs!==AF7.fs)throw Error('sample rate '+s.fs+' Hz, expected '+AF7.fs+' Hz');
  if(s.seconds!==AF7.seconds)throw Error('duration '+s.seconds+' s, expected '+AF7.seconds+' s');
  if(!(typeof s.uv_per_count==='number'&&Number.isFinite(s.uv_per_count)&&s.uv_per_count>0))throw Error('scale '+s.uv_per_count+' µV per count is not a finite positive number');
  if(s.lead!==AF7.lead)throw Error('lead '+s.lead+' samples, expected '+AF7.lead+' on each side');
  if(s.samples!==AF7.samples)throw Error(s.samples+' samples listed, expected '+bytes(AF7.samples));
  if(s.file!==AF7.stamp+'.bin')throw Error('file name '+s.file+' does not match the session');
  return s;
}
// Loads the minute for the current EEG request. Every await is followed by a
// check that this request is still the latest and AF7 is still wanted; an
// outdated success or error changes nothing. Failure leaves AF7 requested,
// with a reason, and the destination at neutral: simulation only by choice.
async function loadAf7Replay(){
  const rt=inputRt.eeg;
  if(labSource!=='af7')return;
  if(af7Samples){rt.status='ready';rt.reason='';return;}
  const req=nextRequest('eeg');
  const ac=typeof AbortController==='function'?new AbortController():null;
  rt.abort=ac;rt.status='loading';rt.reason='';
  const current=()=>req===rt.request&&labSource==='af7';
  makeEegFollower();showEegSource();
  try {
    const manRes=await fetch(AF7.dir+'index.json',{signal:ac?.signal,cache:'no-store'});
    if(!current())return;
    if(!manRes.ok)throw Error('manifest HTTP '+manRes.status);
    let manifest;
    try{manifest=await manRes.json();}catch(e){if(!current())return;throw Error('manifest is not valid JSON');}
    if(!current())return;
    const s=af7Session(manifest);
    const binRes=await fetch(AF7.dir+s.file,{signal:ac?.signal,cache:'no-store'});
    if(!current())return;
    if(!binRes.ok)throw Error('recording HTTP '+binRes.status);
    const buf=await binRes.arrayBuffer();
    if(!current())return;
    if(buf.byteLength!==AF7.samples*2)throw Error('recording is '+bytes(buf.byteLength)+' bytes, expected '+bytes(AF7.samples*2));
    const samples=DSP.decodeAf7Bin(buf,{uv_per_count:s.uv_per_count,lead:s.lead});
    if(samples.length!==AF7.fs*AF7.seconds||!samples.every(Number.isFinite))throw Error('decoded recording is not '+bytes(AF7.fs*AF7.seconds)+' finite samples');
    af7Samples=samples;af7Info=s;
    rt.status='ready';rt.reason='';rt.abort=null;
    makeEegFollower();showEegSource();tickSignals();
  }catch(err){
    if(!current())return;
    rt.status='unavailable';rt.abort=null;
    rt.reason=err.name==='TypeError'?'the published recording could not be reached':err.message;
    makeEegFollower();showEegSource();tickSignals();
  }
}
// Lab's source pill, note and recovery buttons, from inputState only.
function showEegSource(){
  const st=inputState('eeg');
  $('labSourcePill').textContent=st.effective==='af7'?'Recorded AF7 · solid':st.effective==='sim'?'Simulated · dashed':st.label;
  const used=eegFollower.peek()?.channels;
  if(externalMode(st.requested))$('labSourcePill').textContent=st.requested==='live'?'Live':'Recorded';
  $('labEffective').hidden=externalMode(st.requested);
  $('labSourceNote').textContent=externalMode(st.requested)
    ?st.effective==='none'?st.reason:'Using '+(used?.join(' + ')||eegChannel())+' · '+st.status
    :st.effective==='sim'
    ?'Simulated 256 Hz signal with known oscillators. Adjust amplitude, frequency, or jaw EMG below.'
    :st.effective==='af7'
      ?'AF7 left-forehead replay ('+AF7.seconds+' s @ '+AF7.fs+' Hz'+(af7Info?.recorded?', recorded '+String(af7Info.recorded).slice(0,10):'')+'). Sidelinger validated the alpha peak at temporal TP9/TP10 with gel.'
      :st.status==='loading'?'Loading published AF7 60 s recording… Brightness stays at neutral 50% until it is ready.'
      :'AF7 unavailable · '+st.reason+'. Brightness stays at neutral 50%. Retry, or choose the simulated oscillator.';
  $('af7Problem').hidden=labSource!=='af7'||st.status!=='unavailable';
  $('labEffective').textContent='EEG signal · '+st.text+(st.reason&&st.effective!=='none'?' · '+st.reason:'');
}

// Lab's heart note, from the runtime record and inputState only.
const SIM_HEART_NOTE='Simulated 3-minute trace: rest, a slow rise, a short contact loss, one implausible reading and an abrupt step.';
function showHeartSource(){
  const rt=inputRt.heart, st=inputState('heart');
  const mb=n=>(n/1e6).toFixed(n<1e7?1:0);
  const active=st.effective==='sim'?'Simulated trace':st.effective==='file'?'The current heart file':'Neutral lift';
  let note=st.effective==='none'?'Heart unavailable · '+st.reason+'. Lift stays at neutral 0%. Choose the file again or the simulated trace.'
    :st.effective==='sim'?SIM_HEART_NOTE:st.effective==='live'?st.text:rt.fileNote;
  if(st.requested==='live')note=st.effective==='none'?st.reason:'Using the selected Collective stream.';
  if(heartImport.state==='reading'&&heartImport.request===rt.request)
    note=heartImport.compressed?'Reading compressed recording · '+mb(heartImport.bytes)+' MB': 'Reading heart file · '+Math.floor(heartImport.bytes/Math.max(1,heartImport.total)*100)+'% ('+mb(heartImport.bytes)+' of '+mb(heartImport.total)+' MB) · '+active+' still active. Choose again to cancel.';
  else if(rt.notice)note=rt.notice+' '+note;
  if($('heartNote').textContent!==note)$('heartNote').textContent=note;
  press($('heartSim'),rt.requested==='sim');
}

// Plot the transfer function, not a stored or interpolated pulse trace.
function drawHeartCurve(h){
  const canvas=$('heartCurve'), g=canvas.getContext('2d');
  const span=B.HEART.liftSpanBpm, x=v=>80+v*16, y=v=>164-126*v;
  g.clearRect(0,0,canvas.width,canvas.height);
  g.font='12px monospace';
  g.fillStyle='#c6d7e8';g.fillText('Heart rate above rest',18,20);
  for(const v of [0,.5,1]){
    g.fillStyle='#9eb3c7';g.fillText(pct(v),15,y(v)+4);
    g.fillStyle='#2a3949';g.fillRect(58,y(v),478,1);
  }
  for(let d=0;d<=span;d+=5){
    g.fillStyle='#9eb3c7';g.fillText(d?'+'+d:'Rest',x(d)-12,188);
  }
  g.fillText('bpm',510,188);
  g.beginPath();g.moveTo(58,y(0));g.lineTo(x(0),y(0));g.lineTo(x(span),y(1));g.lineTo(536,y(1));
  g.strokeStyle='#f0b35a';g.lineWidth=2;g.stroke();
  if(!h.bpm||!h.rest||h.state==='fallback')return;
  const d=Math.max(0,Math.min(span,h.bpm-h.rest));
  g.fillStyle='#f0b35a';g.beginPath();g.arc(x(d),y(d/span),4,0,2*Math.PI);g.fill();
  g.strokeStyle='#fff';g.beginPath();g.arc(x(d),y(h.lift),7,0,2*Math.PI);g.stroke();
  g.fillStyle='#fff';g.fillText('○ Applied lift',410,20);
}

function drawPsd(psd, iaf, ratioRes, why=''){
  const canvas=$('psdCanvas'), g=canvas.getContext('2d'), w=canvas.width, h=canvas.height;
  g.clearRect(0,0,w,h);
  if(!psd){g.fillStyle='#fbbf24';g.font='12px monospace';g.fillText(why?why.slice(0,64)+' · neutral 50%':'No signal · control held, then returned to neutral',16,h/2);return;}
  const pad={l:40,r:14,t:16,b:26}, pw=w-pad.l-pad.r, ph=h-pad.t-pad.b;
  const maxHz=45, xOf=hz=>pad.l+(hz/maxHz)*pw;
  const bands=[
    ['δ',1,4,'rgba(244,67,54,0.12)'],
    ['θ',4,8,'rgba(255,152,0,0.12)'],
    ['α',7.5,13,'rgba(94,234,212,0.14)'],
    ['low-β',13,20,'rgba(155,207,255,0.14)'],
    ['EMG/γ',25,45,'rgba(240,179,90,0.11)'],
  ];
  for(const [label,lo,hi,fill] of bands){
    g.fillStyle=fill;
    g.fillRect(xOf(lo),pad.t,xOf(hi)-xOf(lo),ph);
    g.fillStyle='#9eb3c7';g.font='10px monospace';
    g.fillText(label,xOf(lo)+3,pad.t+11);
  }
  const minLog=-2.2, maxLog=2.2;
  const yOf=p=>{const lp=Math.max(minLog,Math.min(maxLog,Math.log10(Math.max(p,1e-4))));return pad.t+ph-((lp-minLog)/(maxLog-minLog))*ph;};
  g.strokeStyle='#223244';g.lineWidth=1;
  for(const hz of [5,10,15,20,30,40]){
    const x=xOf(hz);g.beginPath();g.moveTo(x,pad.t);g.lineTo(x,pad.t+ph);g.stroke();
    g.fillStyle='#89a0b6';g.fillText(hz+'Hz',x-10,h-8);
  }
  g.save();
  g.beginPath();
  let started=false;
  for(let k=0;k<psd.freqs.length;k++){
    const f=psd.freqs[k];if(f<1||f>maxHz)continue;
    const x=xOf(f), y=yOf(psd.psd[k]);
    if(!started){g.moveTo(x,y);started=true;}else g.lineTo(x,y);
  }
  g.strokeStyle='#5eead4';g.lineWidth=2;
  if(eegFollower.peek()?.kind!=='recorded')g.setLineDash([5,3]);
  g.stroke();g.restore();
  if(iaf&&iaf.ok){
    const ix=xOf(iaf.peakHz), iy=yOf(iaf.peakPower);
    g.fillStyle='#5eead4';g.beginPath();g.arc(ix,iy,4.5,0,Math.PI*2);g.fill();
    g.font='11px monospace';g.fillText('IAF '+iaf.peakHz.toFixed(1)+' Hz',Math.min(ix+7,w-96),Math.max(iy-6,pad.t+22));
  } else {
    g.fillStyle='rgba(16,26,39,0.72)';
    g.fillRect(xOf(7.5),pad.t+18,xOf(13)-xOf(7.5),22);
    g.fillStyle='#fbbf24';g.font='10px monospace';
    g.fillText('Peak gated',xOf(7.7),pad.t+33);
  }
  g.fillStyle='#89a0b6';g.font='10px monospace';
  g.fillText('log10 µV²/Hz',4,pad.t+10);
  if(!ratioRes.usable){
    g.fillStyle='#fbbf24';g.fillText('EMG ratio '+ratioRes.emgRatio.toFixed(2)+' > 0.90',pad.l+6,pad.t+ph-8);
  }
}

// Play, Lab and Patch all read inputState (state.js).
const eegWords=()=>inputState('eeg').text;
const heartWords=()=>inputState('heart').text;
function liftWords(){
  const r=liftReadout();
  if(!r.live)return 'Chance '+pct(r.chance)+' per bar';
  if(r.u===null)return 'Bar '+(r.bar+1)+' · no draw'+(r.bar===7?' (written answer)':'');
  const what=r.cancelled?'pickup undone':r.added?'pickup added ('+r.added+(r.added===1?' hit':' hits')+')':r.drawn?'no pickup (written triplets fill its slots)':'no pickup';
  return 'Bar '+(r.bar+1)+' · '+what+' · chance '+pct(r.chance)+' · draw '+r.u.toFixed(2);
}
function renderLab(f=eegFollower.peek()){
  if(view!=='lab')return;
  const st=inputState('eeg');
  showMusePanel();showSecondary();renderMetrics(st.effective==='none'?null:f);
  const heart=inputState('heart'), mode=bodyMode();
  $('heartPill').textContent=heart.effective==='sim'?'Simulated':heart.effective==='file'?'Recorded':heart.effective==='live'?'Live':'Unavailable';
  for(const [key,state,route] of [['eeg',st,'brain'],['heart',heart,'heart']]){
    const routed=mode===route||mode==='both';
    $(key+'Amount').textContent=state.effective==='none'?'—':pct(state.value);
    $(key+'Fill').style.width=state.effective==='none'?'0%':pct(state.value);
    $(key+'Routing').textContent=!routed?'Not routed':state.effective==='none'?'Routed · waiting':'Routed';
  }
  if(mode!=='both')$('labRouteSummary').hidden=true;
  $('labShowPatch').hidden=mode==='dry';
  const button=$('routeLabToDesk');
  const label=mode==='both'&&$('view-lab').dataset.part!=='inputs'?'Bypass both signals':'Route both signals';
  if(button.textContent!==label)button.textContent=label;
  if(st.effective==='none')f=null;
  if(!f){
    for(const id of ['labIafOut','labRatioOut'])$(id).textContent='—';
    $('labIafNote').textContent='';$('labControlOut').textContent='Waiting';
    $('labGateOut').textContent='Neutral 50% · '+st.status;
    drawPsd(null,null,{usable:false,emgRatio:0},'Spectrum unavailable');
  }else{
    $('labIafOut').textContent=f.alphaPeakHz!=null?f.alphaPeakHz.toFixed(1)+' Hz':f.quality==='no signal'?'No signal':'Uncertain / gated';
    $('labIafNote').textContent=!f.iaf?'Contact lost':f.iaf.ok?'Prominence '+f.iaf.prominenceDb.toFixed(1)+' dB':f.iaf.reason;
    $('labRatioOut').textContent=f.ratio!=null?f.ratio.toFixed(2):'—';
    $('labControlOut').textContent=f.warming?'Warming up':f.quality;
    $('labGateOut').textContent=f.state==='live'?'Gate: Live':f.state==='held'?'Gate: Held ('+f.heldSec.toFixed(1)+' s)':'Fallback · neutral 50%';
    drawPsd(f.psd,f.iaf,{usable:f.quality==='usable',emgRatio:f.iaf?.emgRatio??0});
  }
  showEegSource();
  const h=heart.effective==='none'?neutralHeart(heart.reason).peek():heartFollower.peek();
  showHeartSource();
  $('heartRateOut').textContent=h.bpm?Math.round(h.bpm)+' bpm':'—';
  $('heartRestOut').textContent=h.rest?Math.round(h.rest)+' bpm':'—';
  drawHeartCurve(h);
  $('heartLiftOut').textContent=h.bpm?'Target '+pct(h.liftTarget):'—';
  $('heartState').textContent=(h.reason||h.state)+(Number.isFinite(h.ageSec)?' · '+h.ageSec.toFixed(1)+' s old':'');
  $('heartRejects').hidden=!(h.rejected.range||h.rejected.jumps||heartFileNote);
  $('heartRejects').textContent='Rejected: '+h.rejected.range+' out of range · '+h.rejected.jumps+' sudden jumps'+heartFileNote;
}
function renderSignals(){
  renderLab();
  bodyCard();
  if(!running&&!replay&&!preview)signal(liveEvent(selectedBar*16));
  else if(view==='patch'&&!replay&&!preview)drawPatchbay(shown?.event);
}
// The timer only moves the preview clock while stopped and redraws. During
// live Play the scheduler alone advances the followers on musical time.
function tickSignals(){
  if(!(running&&transport))advanceSignals(previewTime());
  renderSignals();
}
function ensureLabLoop(){
  if(document.hidden){clearInterval(labTimer);labTimer=null;return;}
  if(labTimer!==null)return;
  tickSignals();
  labTimer=setInterval(tickSignals,250);
}
