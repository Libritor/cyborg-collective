'use strict';
// Desk views: draw the arrangement, score, patch board, bar rail and readouts
// from state. Words come from DeskModel; nothing here schedules sound.
function drawArrangement(e) {
  const canvas=$('arrangementCanvas');
  if(!canvas)return;
  const g=canvas.getContext('2d'), w=canvas.width, h=canvas.height;
  g.clearRect(0,0,w,h);
  const data=G.arrangementPreview(project);
  const barW=w/8, padY=12, plotH=h-22;
  const yOf=midi=>{
    const clamped=Math.max(58,Math.min(86,midi));
    return padY+plotH-((clamped-58)/28)*plotH;
  };
  for(let b=0;b<8;b++){
    const x0=b*barW;
    g.fillStyle=b===selectedBar?'rgba(40,67,91,0.38)':(b%2?'rgba(255,255,255,0.02)':'transparent');
    g.fillRect(x0,0,barW,h);
    g.strokeStyle='#223244';g.beginPath();g.moveTo(x0,0);g.lineTo(x0,h);g.stroke();
    g.fillStyle='#89a0b6';g.font='10px monospace';
    g.fillText(data.bars[b].chord,x0+6,h-5);
  }
  // Teal modulation envelope if patchbay has an active cable
  if(project.routes.length&&!project.bypass){
    g.save();g.strokeStyle='#5eead4';g.lineWidth=1.5;g.globalAlpha=0.75;
    if(project.routes[0].source==='eeg')g.setLineDash([4,3]);
    g.beginPath();
    let started=false;
    for(let b=0;b<8;b++){
      for(let i=0;i<16;i++){
        const x=(b+i/16)*barW, y=padY+plotH*(1-data.bars[b].controls[i]);
        if(!started){g.moveTo(x,y);started=true;}else g.lineTo(x,y);
      }
    }
    g.stroke();g.restore();
  }
  // Amber primary melody contour & blocks
  g.save();g.strokeStyle='rgba(240,179,90,0.65)';g.lineWidth=1.5;g.beginPath();
  let mStarted=false;
  for(let b=0;b<8;b++){
    for(const n of data.bars[b].notes){
      const x=(b+n.i/16)*barW, y=yOf(n.midi);
      if(!mStarted){g.moveTo(x,y);mStarted=true;}else g.lineTo(x,y);
    }
  }
  g.stroke();
  for(let b=0;b<8;b++){
    for(const n of data.bars[b].notes){
      const x=(b+n.i/16)*barW, y=yOf(n.midi);
      g.fillStyle=n.accent===2?'#f0b35a':'rgba(240,179,90,0.62)';
      g.fillRect(x,y-2.5,Math.max(5,(n.gate/16)*barW),5);
    }
  }
  g.restore();
  if(running&&e){
    const px=(e.bar+(e.i+.5)/16)*barW;
    g.fillStyle='#9bcfff';g.fillRect(px-1,0,2,h);
  }
}

function build(){
  Object.entries(G.palettes).forEach(([key,pal])=>$('palette').add(new Option(pal.name,key)));
  $('palette').value=project.palette;
  project.progression.forEach((name,bar)=>{
    const button=make('button','bar');
    button.append(make('small','','Bar '+(bar+1)),make('b','',name),make('i','bar-progress'),make('span','sr-only'));
    button.onclick=()=>selectBar(bar);
    $('chords').append(button);bars.push(button);
  });
  Object.keys(G.chords).forEach(ch=>$('barChord').add(new Option(ch,ch)));
  const header=make('div','score-row'),numbers=make('div','ruler');
  for(let i=0;i<16;i++){const n=make('span','',i%4===0?String(i/4+1):['','e','&','a'][i%4]);numbers.append(n);ruler.push(n);}
  header.append(make('span','mix-title','Track / listen'),numbers);$('score').append(header);
  G.lanes.forEach((lane,k)=>{
    const row=make('div','score-row '+(k<3?lane:'drum')),mix=make('div','mix'),strip=make('div','strip');
    mix.append(make('b','',labels[k]));
    const buttons=['solo','mute'].map(key=>{
      const b=make('button','',key==='solo'?'Solo':'Mute');b.setAttribute('aria-label',b.textContent+' '+lane);
      b.onclick=()=>{
        const nextVal=!project[key][k];
        dispatch(M.commands.setMix({lane:k,[key]:nextVal}));
      };
      mix.append(b);return b;
    });
    const volSlider=make('input');
    volSlider.type='range';volSlider.min='-24';volSlider.max='6';volSlider.step='1';volSlider.value='0';
    const volOut=make('output','','0 dB');
    const allBtn=make('button','mix-all','All bars');allBtn.type='button';
    mix.append(volSlider,volOut,allBtn);
    volControls.push({slider:volSlider,out:volOut,allBtn,laneName:labels[k]});
    controls.push(buttons);cells[k]=[];
    for(let i=0;i<16;i++){
      const b=make('button',k===2?'pad-step':'step');
      b.onclick=ev=>{
        const e=barEvents()[i];if(!e||replay||preview)return;
        follow=false;
        if(tapMode==='length'&&!ev.shiftKey){
          if(k>2){msg('Drums and shaker are one-shots. Choose Level to edit them.');return;}
          if(k<2&&!e.score[k]){msg('Choose a written hit, or add one with Level.');return;}
          const ticks=Number($('stepLength').value)||null;
          if(G.getLength(project,e.bar,k,i)!==ticks)
            dispatch(M.commands.setLength(e.bar,k,i,ticks),{message:labels[k]+' step '+(i+1)+' · '+(ticks?ticks+' ticks':'as written')});
          return;
        }
        if(k===2)return;
        if(k===0&&project.hookMode==='learned'&&e.score[0]>0&&tapMode!=='pitch'&&!ev.shiftKey){
          const res=learnedBarResolution(e.bar);
          const note=res?.[i];
          if(note){openWhyPanel(e.bar,i,b);return;}
        }
        if((tapMode==='pitch'||ev.shiftKey)&&k<2){
          const cur=G.getPitchShift(project,e.bar,k,i);
          const next=k===0?(cur>=4?-2:cur+1):(cur>=2?-1:cur+1);
          dispatch(M.commands.setPitch(e.bar,k,i,next,e.score[k]===0?1:null));
          const ne=liveEvent(e.bar*16+i,e.chord);
          msg(labels[k]+' step '+(i+1)+' pitch → '+G.note(k===0?ne.pulse:ne.bass)+' in '+groupNames()+'.');
          return;
        }
        // Cycle from what the strip shows: rest → hit → accent → rest.
        dispatch(M.commands.setStep(e.bar,k,i,(e.score[k]+1)%3),{message:labels[k]+' step '+(i+1)+' changed in '+groupNames()+'.'});
      };
      if(k<2){
        b.onkeydown=ev=>{
          if(ev.key!=='ArrowUp'&&ev.key!=='ArrowDown')return;
          const e=barEvents()[i];if(!e||replay||preview)return;
          ev.preventDefault();follow=false;
          const cur=G.getPitchShift(project,e.bar,k,i);
          const delta=ev.key==='ArrowUp'?1:-1;
          dispatch(M.commands.setPitch(e.bar,k,i,cur+delta,e.score[k]===0?1:null));
          const ne=liveEvent(e.bar*16+i,e.chord);
          msg(labels[k]+' step '+(i+1)+' pitch → '+G.note(k===0?ne.pulse:ne.bass)+'.');
        };
      }
      cells[k].push(b);strip.append(b);
    }
    row.append(mix,strip);$('score').append(row);rows.push(row);strips.push(strip);
  });
  strips[2].append(make('span','pad-text'));
  // Read-only marks for free notes on the Pulse and Bass lanes, shown even with the roll closed.
  for(const k of [0,1]){const m=make('div','free-marks');m.setAttribute('aria-hidden','true');strips[k].append(m);freeMarks[k]=m;}

  // 12-step Triplet 3:4 shaker row on the 96-TPQ clock
  const tRow=make('div','score-row drum triplet-row'), tMix=make('div','mix'), tStrip=make('div','strip-12');
  tMix.append(make('b','','Triplet 3:4'));
  const clearTripBtn=make('button','','Clear');
  clearTripBtn.setAttribute('aria-label','Clear triplet shaker in bar');
  clearTripBtn.onclick=()=>{
    if(replay||preview)return;
    dispatch(M.commands.clearTriplets(selectedBar),{message:'Cleared triplet shaker in '+groupNames()+'.'});
  };
  tMix.append(clearTripBtn);
  const tripVolSlider=make('input');
  tripVolSlider.type='range';tripVolSlider.min='-24';tripVolSlider.max='6';tripVolSlider.step='1';tripVolSlider.value='0';
  const tripVolOut=make('output','','0 dB');
  const tripAllBtn=make('button','mix-all','All bars');tripAllBtn.type='button';
  tMix.append(tripVolSlider,tripVolOut,tripAllBtn);
  volControls.push({slider:tripVolSlider,out:tripVolOut,allBtn:tripAllBtn,laneName:'Triplet shaker'});
  for(let t=0;t<12;t++){
    const tb=make('button','step');
    tb.onclick=()=>{
      if(replay||preview)return;
      follow=false;
      const cur=G.tripletBar(project,selectedBar)[t];
      dispatch(M.commands.setTriplet(selectedBar,t,(cur+1)%3),{message:'Triplet '+(t+1)+'/12 changed in '+groupNames()+'.'});
    };
    tripletCells.push(tb);tStrip.append(tb);
  }
  tRow.append(tMix,tStrip);$('score').append(tRow);

  // Build 3-column SVG Patchbay nodes
  Object.entries(G.patchSources).forEach(([sKey,sName])=>{
    const btn=make('button','patch-node');
    const txt=make('div');txt.append(make('b','',sName),make('small','','0%'));
    const sock=make('span','socket');
    btn.append(txt,sock);
    btn.onclick=()=>{
      armedSource=armedSource===sKey?null:sKey;
      syncPatchControls(false);drawPatchbay(shown?.event);
    };
    $('patchSourcesCol').append(btn);
    patchSrcEls[sKey]=btn;
  });
  Object.entries(G.patchTargets).forEach(([tKey,tName])=>{
    if(MELODY_TARGETS.has(tKey))return;
    const btn=make('button','patch-node');
    const sock=make('span','socket');
    const txt=make('div');txt.append(make('b','',tName),make('small','','—'));
    btn.append(sock,txt);
    btn.onclick=()=>chooseTarget(tKey);
    $('patchTargetsCol').append(btn);
    patchTgtEls[tKey]=btn;
  });
  const melodyNode=make('div','patch-melody-node');
  melodyNode.id='patchMelodyNode';
  const mHead=make('div','melody-head');
  mHead.append(make('b','','Melody'));
  const mChosen=make('span','melody-chosen');mChosen.id='patchMelodyChosen';
  mHead.append(mChosen);
  const mOdds=make('p','melody-odds','Next onset: written');mOdds.id='patchMelodyOdds';
  melodyNode.append(mHead,mOdds);
  for(const tKey of ['redraw','spread','leap']){
    const btn=make('button','patch-node melody-jack');
    btn.dataset.target=tKey;
    const sock=make('span','socket');
    const txt=make('span','jack-text');
    txt.append(make('b','',G.patchTargets[tKey]),' ',make('small','','—'));
    btn.append(sock,txt);
    btn.onclick=()=>chooseTarget(tKey);
    patchTgtEls[tKey]=btn;
    const meter=make('div','jack-meter');
    meter.setAttribute('aria-hidden','true');
    meter.append(make('div','jack-fill'),make('div','jack-chosen'));
    melodyMeterEls[tKey]=meter;
    const help=make('p','jack-help',MELODY_HELP[tKey]);
    melodyNode.append(btn,meter,help);
  }
  $('patchTargetsCol').append(melodyNode);
  const path=Array.from({length:65},(_,i)=>(i?'L':'M')+(4+i*120/64)+' '+(24-18*G.wave(i/64))).join(' ');
  $('wave').setAttribute('d',path);
  refreshSavedProjects();
  setDirty(false);
  shuffleBlindPair(false);
}

let hookKey='';
function hookDiagrams(bar,chord){
  const passNum=running&&transport?performer.getState().pass:0;
  const liveCount=running&&transport&&project.hookMode==='learned'?(performer.realizedBar(bar)?.filter(Boolean).length??-1):0;
  const key=[bar,chord,JSON.stringify(project.edits),JSON.stringify(project.pitches||{}),JSON.stringify(project.lengths||{}),project.swing,JSON.stringify(G.freeNotesOf(project,bar)),project.groove,project.hookMode,loopBar!==null,chainSnapshot.revision,JSON.stringify(project.chain),passNum,liveCount].join('/');
  if(key===hookKey)return;
  hookKey=key;
  const learnedRes=project.hookMode==='learned'?learnedBarResolution(bar):null;
  for(const id of ['original','variation','learnedHook']){
    const svg=$(id).querySelector('svg');
    svg.replaceChildren();
    // Each card resolves its notes exactly as the desk plays them.
    const demo=id==='learnedHook'?{...project,hookMode:'learned',variation:false}
      :{...project,hookMode:id,variation:id==='variation'};
    for(let i=0;i<16;i++){
      const resolved=id==='learnedHook'?learnedRes?.[i]:null;
      const e=G.step(demo,bar*16+i,chord,bar*16+i,{melody:resolved});if(!e.score[0]||e.covered?.[0])continue;
      const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
      rect.setAttribute('x',i*10);rect.setAttribute('y',M.hookY(e.pulse));
      rect.setAttribute('width',(e.lengths?.[0]?e.lengths[0]/24:e.gate)*10);rect.setAttribute('height',3);
      if(id==='learnedHook'&&!resolved)rect.setAttribute('class','possible');
      else rect.setAttribute('opacity',e.score[0]===2?1:.55);
      svg.append(rect);
    }
  }
  $('hookHint').textContent=project.hookMode==='learned'
    ?(loopBar!==null?'Held while one bar repeats: Markov keeps this bar until you play all bars again.'
      :project.chain.scope==='replies'?'Markov redraws replies (bars 3, 5, and 7) using counts from this score.'
      :'Markov redraws notes across the whole loop using counts from this score.')
    :bar===7
    ?'Both hooks play the written answer in bar 8.'
    :'Switch the second half of the hook on the same beat.';
}

function liveEvent(t,ch,motion=t,phase=wavePhase,extra={}){
  const e=G.step(project,t,ch,motion,{phase,surprise:extra.surprise,signals:extra.signals??currentSignals(),lift:!!extra.lift,bpm:extra.bpm,melody:extra.melody??null});
  // Keep the displayed sources aligned with the scheduled destinations.
  e.motionStep=motion;
  if(preview)e.level=e.score.map((v,k)=>k===2?v:0);
  return e;
}

function barEvents(){
  if(replay){
    const events=replay.events, index=shown?.index??0;
    let start=index,end=index;
    while(start>0&&events[start-1].i+1===events[start].i)start--;
    while(end+1<events.length&&events[end].i+1===events[end+1].i)end++;
    const bar=Array(16).fill(null);
    for(let j=start;j<=end;j++)bar[events[j].i]=events[j];
    return bar;
  }
  const bar=preview?(shown?.event.bar??3):selectedBar;
  const harmony=running&&follow&&shown?.event.bar===bar?shown.event.chord:project.progression[bar];
  const res=project.hookMode==='learned'&&!preview?learnedBarResolution(bar):null;
  return Array.from({length:16},(_,i)=>liveEvent(bar*16+i,harmony,undefined,undefined,{melody:res?.[i]||null}));
}

// Each free note sits in the swung window of its step, so a mark lands where the
// score column that plays it is: step + the note's fraction of that window.
const freeMarks=[];
function drawFreeMarks(events,first){
  const marks=[[],[]];
  if(replay){
    events.forEach((e,i)=>{for(const n of e?.free||[])marks[n.lane].push({col:i+Math.min(.999,n.offset/e.time),text:G.note(n.midi)});});
  }else if(!preview){
    for(const n of G.freeNotesOf(project,first.bar)){
      const {step,offsetTicks}=T.stepOfTick(n.tick,project.swing),[a,b]=T.stepWindow(step,project.swing);
      marks[n.lane].push({col:step+offsetTicks/(b-a),text:G.note(n.midi)+' · '+(n.tick+n.length>T.TICKS_PER_BAR?'sustains past the bar':'free note')});
    }
  }
  for(const k of [0,1]){
    freeMarks[k].replaceChildren(...marks[k].map(m=>{const el=make('i','free-mark');el.style.left=(m.col/16*100)+'%';el.title=m.text;return el;}));
  }
}
function drawScore(){
  const events=barEvents(), first=events.find(Boolean);
  if(!first)return;
  const now=running&&shown?.event.bar===first.bar?shown.event.i:-1;
  const echoOn=(replay?first.echoMode:project.echoMode)!=='off';
  const isLearned=project.hookMode==='learned'&&!replay&&!preview;
  const learnedRes=isLearned?learnedBarResolution(first.bar):null;
  // Under Hear written the synth gets the written pitch, so the score shows that.
  const heardWritten=isLearned&&hearWritten&&running;
  $('scoreKey').hidden=!isLearned||$('view-score').dataset.part==='harmony'||$('view-score').dataset.part==='groove';
  $('scoreKeyHeard').textContent=heardWritten?'Hear written is on: the lane shows the written pitches you hear.':'';
  for(let k=0;k<6;k++){
    const soloing=project.solo.some(Boolean);
    const silent=replay?!events.some(e=>e?.level[k]):preview?k!==2:project.mute[k]||(soloing&&!project.solo[k]);
    rows[k].classList.toggle('silent',silent);
    cells[k].forEach((cell,i)=>{
      const e=events[i],v=e?(e.score||e.level)[k]:0;
      cell.replaceChildren();cell.classList.toggle('now',now===i);
      cell.classList.toggle('echo-send',k===0&&i===6&&echoOn&&v>0&&!e?.covered?.[0]);
      const ticks=k<=2?(replay?e?.lengths?.[k]:G.getLength(project,first.bar,k,i)):null;
      cell.classList.toggle('timed-note',!!ticks);
      cell.classList.toggle('covered-note',!!e?.covered?.[k]);
      cell.disabled=!!replay||preview||(k===2&&tapMode!=='length');
      if(k===2){
        cell.title='Pad step '+(i+1)+' · '+(ticks?ticks+' ticks':'as written');
        cell.setAttribute('aria-label',cell.title);
        if(ticks){
          const line=make('i','note');
          line.style.setProperty('--length',Math.min(16-i,ticks/24)*100+'%');
          cell.append(line);
        }
        return;
      }
      cell.classList.toggle('accent',v===2);
      const rNote=k===0&&isLearned&&v?learnedRes?.[i]:null;
      cell.classList.toggle('possible',k===0&&isLearned&&v>0&&!rNote);
      cell.classList.toggle('drawn',k===0&&isLearned&&rNote?.cause==='drawn');
      cell.classList.toggle('pinned',k===0&&isLearned&&rNote?.cause==='pinned');
      cell.classList.toggle('held-note',k===0&&isLearned&&rNote?.cause==='held');
      let desc='rest';
      if(v){
        const n=make('i','note'),midi=k===0?(heardWritten&&e.melody?e.melody.writtenMidi:e.pulse):e.bass;
        const length=ticks?ticks/24:k===0?(e.gate??(v===2?1.08:.72)):k===1?(e.bassGate??2.7):.55;
        n.style.setProperty('--length',Math.min(16-i,length)*100+'%');
        if(k<2){
          const y=k===0?66-(midi-62)*3.8:37-(midi-28)*1.35;
          n.style.setProperty('--y',Math.max(12,Math.min(k===0?73:42,y))+'px');
          n.append(make('span','',G.note(midi)));
        }
        cell.append(n);
        desc=(k<2?G.note(midi)+' · '+length+' sixteenths · ':'')+(v===2?'accent':'hit');
        if(ticks)desc+=' · '+ticks+' ticks';
        if(e.covered?.[k])desc+=' · covered';
        if(k===0&&isLearned)desc+=' · '+(rNote?rNote.cause:'possible');
      }
      const name=labels[k]+' '+(i+1)+' · '+desc+(k===0&&i===6&&echoOn&&v&&!e?.covered?.[0]?' · echo send':'');
      cell.title=name;cell.setAttribute('aria-label',name);
    });
  }
  drawFreeMarks(events,first);
  const padEvent=first;
  strips[2].lastChild.textContent=padEvent.chord+'  ·  '+padEvent.pad.map(G.note).join('  ');
  ruler.forEach((n,i)=>n.classList.toggle('now',i===now));
  // Replay draws the hits that were heard; the live desk draws the written row
  // plus any heart-lift pickup drawn for the bar on screen.
  const trips=Array(12).fill(0), lifted=Array(12).fill(false);
  if(replay){for(const e of events)for(const h of e?.triplets||[]){trips[h.index]=h.level;lifted[h.index]=!!h.lift;}}
  else{
    G.tripletBar(project,first.bar).forEach((v,t)=>trips[t]=v);
    if(running&&liftState.bar===first.bar&&liftState.lift&&!liftState.cancelled&&first.bar!==7)
      for(const [t,v] of Object.entries(G.LIFT_FIGURE))if(!trips[t]){trips[t]=v;lifted[t]=true;}
  }
  const tripPlaying=tripNow&&tripNow.bar===first.bar&&now>=0?tripNow.index:-1;
  tripletCells.forEach((tb,t)=>{
    const v=trips[t];
    tb.replaceChildren();
    tb.disabled=!!replay||preview;
    tb.classList.toggle('now',tripPlaying===t);
    tb.classList.toggle('accent',v===2);
    tb.classList.toggle('lift',lifted[t]);
    if(v){const n=make('i','note');n.style.setProperty('--length','75%');tb.append(n);}
    const desc=(v===2?'accent':v===1?'shaker':'rest')+(lifted[t]?' · heart lift':'');
    tb.title='Triplet '+(t+1)+'/12 · '+desc;
    tb.setAttribute('aria-label',tb.title);
  });
}

const MELODY_TARGETS=new Set(['redraw','spread','leap']);
const MELODY_HELP={
  redraw:'Redraw: how often an eligible note is redrawn.',
  spread:'Spread: how adventurous a redraw is; it does not mean more changes.',
  leap:'Leap: whether redraws favour near or far notes.',
};
const melodyMeterEls={};
let melodyPatchKey='', labMatrixKey='', labTraceKey='';
// One canonical route list and shared commands. Play's quick-motion buttons
// create, reconnect, or remove an ordinary wave cable in project.routes.
let wireKey='',wireParts=[];
const cables=()=>project.routes;
const isQuickWaveCable=c=>!!c&&c.source==='wave'&&(c.target==='cutoff'||c.target==='pan')&&c.shaper==='direct'&&!c.bypass;
const hasQuickView=()=>project.routes.length===0||(project.routes.length===1&&isQuickWaveCable(project.routes[0])&&!project.bypass);
function chooseTarget(target){
  if(armedSource==='markov'&&MELODY_TARGETS.has(target)){
    msg('Markov surprise cannot modulate Redraw, Spread, or Leap.');
    return;
  }
  const active=cables();
  const existing=active.findIndex(c=>c.target===target&&(!armedSource||c.source===armedSource));
  if(!armedSource&&existing<0)return;
  if(existing>=0){
    // W4: from the destination end, one cable is selected at once; with several,
    // each further click on the socket moves to the next (the pop-up lists all).
    const graph=!$('graphDesk').hidden;
    const pick=!armedSource&&graph?patchGraph.pickAt(active.filter(c=>c.target===target)):active[existing];
    selectedCableId=pick.id;armedSource=null;
    if(graph)patchGraph.requestOpen(pick.id);
    sync();
  }else{
    const src=armedSource;armedSource=null;melodyPatchKey='';
    dispatch(M.commands.addRoute({source:src,shaper:'direct',target,depth:.75,bypass:false}));
  }
  $('signalDepth').focus({preventScroll:true});
  if($('graphDesk').hidden)$('patchCableList').scrollIntoView({block:'nearest',behavior:'instant'});
}
function resetPatchEditor({keepHistory=false}={}){
  patchGraph.clearSelection();
  armedSource=null;selectedCableId=project.routes[0]?.id||null;melodyPatchKey='';
  if(!keepHistory)actionUndo.clear();
}
function syncPatchControls(locked){
  const active=cables(), custom=!hasQuickView();
  $('movementTitle').textContent=custom?'Patch movement':'Pulse movement';
  $('quickMotion').hidden=custom||!!replay;
  $('patchBypass').hidden=!custom||!!replay;
  $('patchBypass').disabled=locked;
  $('patchBypass').textContent=project.bypass?'Resume patch':'Bypass patch';
  $('clearPatches').disabled=locked||!active.length;
  $('editPatch').disabled=locked;
  $('routeLabToDesk').disabled=locked;
  $('patchBoard').hidden=locked;
  $('patchBoard').classList.toggle('bypassed',project.bypass);
  $('patchHint').textContent=locked?'Return to the live desk to edit connections.':
    armedSource==='markov'?'Markov surprise → Choose a sound destination (cannot modulate Melody).':
    armedSource?G.patchSources[armedSource]+' → Choose a destination.':
    project.bypass&&active.length?'Bypassed. Turn movement on in Play to hear changes.':
    active.length?'Select a connected destination to edit it, or choose a source to add a cable.':
    'Choose a source, then a destination.';
  // Experimental metrics stay out of a fresh rack. A saved cable is
  // always editable, even before the recording is available again.
  const showArousal=$('metricPanel').open||active.some(c=>c.source==='arousal');
  $('graphSurface').querySelector('[data-source="arousal"]').hidden=!showArousal;
  const present=G.sourceKeys(project).filter(k=>k!=='arousal'||showArousal);
  if(armedSource&&!present.includes(armedSource))armedSource=null;
  for(const [key,el] of Object.entries(patchSrcEls)){
    el.hidden=!present.includes(key);
    el.disabled=locked;
    press(el,key===armedSource);
    el.classList.toggle('armed',key===armedSource);
  }
  for(const [key,el] of Object.entries(patchTgtEls)){
    const blocked=armedSource==='markov'&&MELODY_TARGETS.has(key);
    el.disabled=locked||blocked||(!armedSource&&!active.some(c=>c.target===key));
  }
  const idx=currentCableIndex();
  const cable=idx>=0?active[idx]:null;
  $('patchCableList').hidden=locked||!cable;
  patchGraph.sync(locked);
  $('moduleTools').hidden=$('patchBoard').hidden;syncModuleList();
  if(!cable||locked)return;
  const selector=$('selectedCable');
  const labels=active.map(c=>G.patchSources[c.source]+' → '+G.patchTargets[c.target]);
  if(labels.length!==selector.length||labels.some((label,i)=>selector.options[i].text!==label))
    selector.replaceChildren(...labels.map((label,i)=>new Option(label,i)));
  selector.value=String(idx);
  $('periodWrap').hidden=!$('graphDesk').hidden||cable.source!=='wave';
  $('dialWrap').hidden=!$('graphDesk').hidden||cable.source!=='manual';
  $('wavePeriod').value=String(project.sources.wave.periodBars);
  manualDialCtl?.set(Math.round(project.sources.manual.value*100));
  signalDepthCtl?.set(Math.round(cable.depth*100));
  $('signalDepth').setAttribute('aria-label',selector.selectedOptions[0].text+' depth');
  press($('invertCable'),cable.shaper==='invert');
  // One-sided into one-sided (Heart lift → Percussion lift) has no lower side:
  // Invert is disabled with its reason; a saved invert plays as direct.
  const canInvert=G.invertible(cable.source,cable.target);
  $('invertCable').disabled=!canInvert;
  $('invertReason').hidden=canInvert;
  $('invertReason').textContent=canInvert?'':G.NOT_INVERTIBLE_REASON+(cable.shaper==='invert'?' · plays as direct':'');
  press($('cableBypass'),!!cable.bypass);
  $('cableBypass').textContent=cable.bypass?'Cable bypassed':'Bypass cable';
  $('tuneInLab').hidden=!['eeg','heart','eeg2','heart2','arousal'].includes(cable.source);
  cableStatus(cable);
  patchGraph.settle();
}
// W4 · one lift readout for every surface: the chance, this bar's draw and the
// hits the pickup actually added (written triplets win their slots, so a drawn
// pickup can add fewer, or none; none does not count as a pickup).
function liftReadout(ev){
  if(!(running&&transport)||liftState.bar===null){
    const e=running&&ev?ev:liveEvent(selectedBar*16);   // stopped: always the current settings
    return {live:false,chance:e.liftOdds,u:null,drawn:false,added:0,bar:null};
  }
  const d=liftState, drawn=!!d.lift&&!d.cancelled;
  // No draw this bar (bar 8, or nothing active): the chance shown is the setting.
  const chance=d.u===null?(ev||liveEvent(selectedBar*16)).liftOdds:d.odds;
  return {live:true,chance,u:d.u,drawn,added:drawn?G.liftAddedHits(project,d.bar):0,bar:d.bar,cancelled:!!d.cancelled};
}
// Audition pickup: the beat-4 figure, now, through the desk's own shaker voice.
// While playing it joins the running sound; stopped, a short-lived one is made
// on the same audio context (no network, works from a file:// page).
async function auditionLift(){
  try{
    ctx??=new AudioContext();await ctx.resume();
    const own=!(running&&sound);
    const out=own?new GrooveSound(ctx,project.volume):sound;
    const hits=G.liftFigureHits(project.bpm,project.swing), t0=ctx.currentTime+.05;
    for(const h of hits)out.playTripletPerc(t0+h.t,h.level===2,1);
    msg('Audition: the Lift pickup, '+hits.length+' soft shaker hits on beat 4.');
    if(own)setTimeout(()=>out.close(),Math.round((hits[hits.length-1].t+1.2)*1000));
    return hits.length;
  }catch(err){msg('Audition unavailable · '+err.message);return 0;}
}
function liveEffectiveControls(ev){
  if(running&&transport&&project.hookMode==='learned'&&shownControls)return shownControls;
  return CE.effectiveControls(project,{signals:currentSignals(),motionTick:ev.motionStep??ev.bar*16,phase:ev.phase});
}
function surpriseNoteLabel(){
  const note=running?shown?.surpriseNote:null;
  if(!note)return '';
  return G.note(note.midi)+(note.prevMidi===null?'':' after '+G.note(note.prevMidi));
}
// What the selected cable carries now and what it last changed, in units.
function fixedAt(cable,ev){
  const movement=project.fixedPushes?.[cable.id];
  return movement?.source===cable.source&&ev.bar*16+ev.i<movement.values.length;
}
function cableStatus(cable){
  const out=$('cableStatus');
  if(!cable){out.textContent='';return;}
  const ev=running&&shown?shown.event:liveEvent(selectedBar*16);
  const src=G.patchSources[cable.source]+(fixedAt(cable,ev)?' · fixed movement':patchSourceOk(cable.source,ev)?' '+Math.round(patchSourceValue(cable.source,ev)*100)+'%':' unavailable · adds nothing');
  const key=cable.target;
  const base={cutoff:1500,pan:0,reverb:project.reverb,warmth:project.warmth,padDuck:project.padDuck,lift:G.liftBase(project),...project.chain}[key];
  const applied=MELODY_TARGETS.has(key)?liveEffectiveControls(ev)[key]:key==='lift'?ev.liftOdds:ev[key];
  const range={cutoff:[1500*2**-2.2,1500*2**2.2],pan:[-.95,.95],lift:[0,1],padDuck:[0,.85],
    redraw:[0,1],spread:[.5,4],leap:[-2,2]}[key]||[0,1];
  const norm=v=>key==='cutoff'?(Math.log2(v/1500)+2.2)/4.4:(v-range[0])/(range[1]-range[0]);
  const percent=v=>Math.max(0,Math.min(1,norm(v)))*100+'%';
  const units=v=>{
    if(key==='cutoff')return Math.round(v)+' Hz';
    if(key==='pan')return Math.abs(v)<.005?'centre':Math.round(Math.abs(v)*100)+'% '+(v<0?'left':'right');
    if(key==='spread'||key==='leap')return Number(v.toFixed(2)).toString();
    return Math.round(v*100)+'%';
  };
  const track=$('cableMeter');
  track.style.setProperty('--base',percent(base));
  track.style.setProperty('--applied',percent(applied));
  out.textContent=(cable.bypass||project.bypass?'Bypassed · ':'')+src+' → '+G.patchTargets[key]+
    ' '+units(applied)+' · base '+units(base);
  const note=cable.source==='markov'?surpriseNoteLabel():'';
  if(note)out.textContent+=' · '+note;
  // W4: which half of a source adds pickup chance (Percussion lift has no lower side).
  if(key==='lift'){
    const oneSided=G.patchSourceShapes[cable.source]==='oneSided';
    const inv=cable.shaper==='invert'&&G.invertible(cable.source,key);
    out.textContent+=' · '+(oneSided?'adds chance as it rises from 0':inv?'adds chance only below the middle (inverted)':'adds chance only above the middle');
  }
  cableTrace(cable,ev);

}
// W4 · trace a change: the selected cable's destination, its set and current
// value, and every cable reaching it with direction, size, source state and
// its own Bypass. Rebuilt only when the set of cables changes; text updates in place.
const TRACE_SCALE={cutoff:1.25,pan:.8,reverb:.45,warmth:.45,padDuck:.40,redraw:.35,spread:1,leap:2};
let traceKey='';
function traceUnits(key,v){
  if(key==='cutoff')return Math.round(v)+' Hz';
  if(key==='pan')return Math.abs(v)<.005?'centre':Math.round(Math.abs(v)*100)+'% '+(v<0?'left':'right');
  if(key==='spread'||key==='leap')return Number(v.toFixed(2)).toString();
  return Math.round(v*100)+'%';
}
function traceContribution(c,ev,signals){
  if(c.bypass||project.bypass)return {dir:0,text:'bypassed · adds nothing'};
  if(c.source==='markov'&&MELODY_TARGETS.has(c.target))return {dir:0,text:'cannot move Melody'};
  const push=G.cablePush(project,c,{signals,sourceCache:running&&ev===shown?.event?shown.sources:null,scoreTick:ev.bar*16+ev.i,motionTick:ev.motionStep??ev.bar*16,phase:ev.phase,
    surprise:running&&shown?.sources?shown.sources.markov:0});
  if(push===null)return {dir:0,text:'source unavailable · adds nothing'};
  const depth=Math.max(0,Math.min(1,c.depth));
  const key=c.target, sign=v=>(v>0?'+':v<0?'−':'±')+Math.abs(v);
  if(key==='lift'){
    const add=Math.max(0,push)*depth*G.liftCeiling(project);
    return {dir:add>0?1:0,text:add>0?'↑ +'+Math.round(add*100)+'% chance':'adds nothing below rest'};
  }
  const d=push*depth*TRACE_SCALE[key];
  const rounded=['cutoff','spread','leap'].includes(key)?Number(d.toFixed(2)):Math.round(d*100)/100;
  const dir=rounded===0?0:Math.sign(d);
  const arrow=dir>0?'↑ ':dir<0?'↓ ':'· ';
  if(key==='cutoff')return {dir,text:arrow+sign(Number(d.toFixed(2)))+' oct'};
  if(key==='spread')return {dir,text:arrow+'×'+Number((2**d).toFixed(2))};
  if(key==='leap')return {dir,text:arrow+sign(Number(d.toFixed(2)))};
  if(key==='pan')return {dir,text:arrow+Math.round(Math.abs(d)*100)+'% '+(d<0?'left':'right')};
  return {dir,text:arrow+sign(Math.round(d*100))+' pts'};
}
function traceSource(source,ev,signals){
  const ok=G.sourceAvailable(source,signals);
  const value=ok?Math.round(patchSourceValue(source,ev)*100)+'%':'unavailable';
  const state=source==='eeg'||source==='heart'?inputState(source).label:'';
  return value+(state?' · '+state:'');
}
function cableTrace(cable,ev){
  const box=$('cableTrace');
  if(!box)return;
  const key=cable.target, list=project.routes.filter(c=>c.target===key);
  const signals=running&&ev===shown?.event&&shown.signals?shown.signals:currentSignals();
  const base={cutoff:1500,pan:0,reverb:project.reverb,warmth:project.warmth,padDuck:project.padDuck,lift:G.liftBase(project),...project.chain}[key];
  const now=MELODY_TARGETS.has(key)?liveEffectiveControls(ev)[key]:key==='lift'?ev.liftOdds:ev[key];
  const structure=key+'|'+list.map(c=>c.id).join(',');
  if(structure!==traceKey||!box.firstChild){
    traceKey=structure;
    const head=make('p','trace-head');
    const ul=make('ul');ul.setAttribute('aria-label','Cables into '+G.patchTargets[key]);
    for(const c of list){
      const li=make('li');li.dataset.route=c.id;
      const pick=make('button','trace-pick',G.patchSources[c.source]);pick.type='button';
      pick.onclick=()=>selectTraceCable(c.id);
      const what=make('span','trace-what');
      const by=make('button','trace-bypass','Bypass');by.type='button';by.setAttribute('aria-pressed','false');
      by.onclick=()=>{const r=project.routes.find(x=>x.id===c.id);if(r)dispatch(M.commands.updateRoute(r.id,{bypass:!r.bypass}));};
      li.append(pick,what,by);ul.append(li);
    }
    box.replaceChildren(head,ul);
  }
  box.hidden=false;
  const headText=G.patchTargets[key]+' · set '+traceUnits(key,base)+' · now '+traceUnits(key,now)+' · '+list.length+(list.length===1?' cable':' cables');
  const head=box.querySelector('.trace-head');
  if(head.textContent!==headText)head.textContent=headText;
  for(const li of box.querySelectorAll('li')){
    const c=project.routes.find(x=>x.id===li.dataset.route);if(!c)continue;
    const con=traceContribution(c,ev,signals);
    const text=con.text+' · depth '+Math.round(c.depth*100)+'%'+(c.shaper==='invert'&&G.invertible(c.source,c.target)?' · inverted':'')+(fixedAt(c,ev)?' · fixed movement':' · source '+traceSource(c.source,ev,signals));
    const what=li.querySelector('.trace-what');
    if(what.textContent!==text)what.textContent=text;
    li.classList.toggle('current',c.id===cable.id);
    const pick=li.querySelector('.trace-pick');
    pick.setAttribute('aria-label','Edit '+G.patchSources[c.source]+' → '+G.patchTargets[c.target]);
    pick.setAttribute('aria-current',String(c.id===cable.id));
    const by=li.querySelector('.trace-bypass');
    const label=c.bypass?'Bypassed':'Bypass';
    if(by.textContent!==label)by.textContent=label;
    by.setAttribute('aria-pressed',String(!!c.bypass));
    by.setAttribute('aria-label',(c.bypass?'Resume ':'Bypass ')+G.patchSources[c.source]+' → '+G.patchTargets[c.target]);
    by.disabled=!!replay;
  }
}
function selectTraceCable(id){
  selectedCableId=id;armedSource=null;
  if(!$('graphDesk').hidden)patchGraph.requestOpen(id);
  sync();
  $('cableTrace').querySelector(`li[data-route="${id}"] .trace-pick`)?.focus({preventScroll:true});
}
function patchSourceValue(source,event){
  if(running&&event===shown?.event&&shown.sources&&Object.hasOwn(shown.sources,source))return shown.sources[source];
  const tick=event.bar*16+event.i;
  return G.sourceValue(project,source,{signals:currentSignals(),scoreTick:tick,motionTick:event.motionStep??tick,phase:event.phase});
}
// Whether a source reached the sound for this event (D2a: unavailable inputs push nothing).
function patchSourceOk(source,event){
  return G.sourceAvailable(source,running&&event===shown?.event&&shown.signals?shown.signals:currentSignals());
}
// A wire's dot shows the push the route applies: centred around the middle,
// one-sided from rest; an unavailable input sits at rest.
function wireDotT(c,event){
  if(!patchSourceOk(c.source,event))return G.patchSourceShapes[c.source]==='oneSided'?0:.5;
  const v=patchSourceValue(c.source,event);
  if(G.patchSourceShapes[c.source]==='oneSided')return v;
  return c.shaper==='invert'?1-v:v;
}
function rebuildWires(active){
  const svg=$('patchSvg');
  svg.replaceChildren();
  const svgRect=svg.getBoundingClientRect();
  const h=svgRect.height>0?Math.round(svgRect.height):280;
  svg.setAttribute('viewBox',`0 0 260 ${h}`);
  const sources=G.sourceKeys(project), targets=Object.keys(G.patchTargets);
  const socketY=(el,fallbackIdx,total)=>{
    if(svgRect.height>0&&el){
      const sock=el.querySelector('.socket')||el;
      const r=sock.getBoundingClientRect();
      if(r.height>0)return r.top+r.height/2-svgRect.top;
    }
    return (fallbackIdx+.5)*h/total;
  };
  wireParts=active.map(c=>{
    const y1=socketY(patchSrcEls[c.source],sources.indexOf(c.source),sources.length);
    const y2=socketY(patchTgtEls[c.target],targets.indexOf(c.target),targets.length);
    const path=document.createElementNS(svg.namespaceURI,'path');
    const dot=document.createElementNS(svg.namespaceURI,'circle');
    path.setAttribute('d',`M 4 ${y1} C 110 ${y1}, 150 ${y2}, 256 ${y2}`);
    path.setAttribute('fill','none');
    path.setAttribute('stroke','var(--trace)');
    if(c.shaper==='invert')path.setAttribute('stroke-dasharray','5 3');
    if(c.bypass)path.setAttribute('stroke-dasharray','1 4');
    dot.setAttribute('r','4');dot.setAttribute('fill','var(--teal)');
    svg.append(path,dot);
    return {path,dot,y1,y2};
  });
}
function nextOnsetOddsForBar(bar,fromStep,eff){
  const held=project.chain.holds[bar]?.revision===chainSnapshot.revision;
  if(project.hookMode!=='learned'||chainSnapshot.transitions===0||held)return {held,odds:null};
  const onsets=chainSnapshot.bars[bar]||[];
  if(onsets.length<2)return {held:false,odds:null};
  const eligibleOnsets=onsets.slice(1).filter(o=>CE.eligible(project.chain.scope,bar,o.step)&&!project.chain.pins[bar+'/'+o.step]);
  if(!eligibleOnsets.length)return {held:false,odds:null};
  const targetOnset=eligibleOnsets.find(o=>o.step>=fromStep)||eligibleOnsets[0];
  const realized=running&&transport?performer.realizedBar(bar):null;
  if(realized?.[targetOnset.step]?.odds)return {held:false,odds:realized[targetOnset.step].odds};
  const idx=onsets.indexOf(targetOnset);
  const slotAt=k=>{
    const o=onsets[k];
    const r=realized?.[o.step];
    return r?r.slot:o.slot;
  };
  const prev=slotAt(idx-1);
  const prev2=idx>=2?slotAt(idx-2):null;
  const last=realized?.[onsets[idx-1].step]?.midi??onsets[idx-1].writtenMidi;
  const {odds}=CE.computeOdds(chainSnapshot,{prev,prev2,last,onset:targetOnset,spread:eff.spread,leap:eff.leap,memory:project.chain.memory,bar});
  return {held:false,odds};
}
function drawPatchbay(e){
  if(view!=='patch'||preview||replay)return;
  const ev=running&&e?e:liveEvent(selectedBar*16);
  const active=cables(), idx=currentCableIndex(), current=idx>=0?active[idx]:null;
  const values={
    cutoff:Math.round(ev.cutoff)+' Hz',
    pan:ev.pan===0?'centre':Math.round(Math.abs(ev.pan)*100)+'% '+(ev.pan<0?'L':'R'),
    reverb:Math.round(ev.reverb*100)+'%',
    warmth:Math.round(ev.warmth*100)+'%',
    padDuck:Math.round(ev.padDuck*100)+'%',
    lift:(lr=>lr.live?(lr.added?'pickup':'none')+' · '+Math.round(lr.chance*100)+'%':Math.round(lr.chance*100)+'% odds')(liftReadout(ev))
  };
  const inputTitle={eeg:inputState('eeg').label,heart:inputState('heart').label};
  for(const [key,el] of Object.entries(patchSrcEls)){
    if(el.hidden)continue;
    el.querySelector('small').textContent=patchSourceOk(key,ev)?Math.round(patchSourceValue(key,ev)*100)+'%':'—';
    if(inputTitle[key]&&el.title!==inputTitle[key])el.title=inputTitle[key];
    el.classList.toggle('connected',active.some(c=>c.source===key));
    el.classList.toggle('selected',current?.source===key);
  }
  for(const [key,el] of Object.entries(patchTgtEls)){
    if(!MELODY_TARGETS.has(key))el.querySelector('small').textContent=values[key];
    el.classList.toggle('connected',active.some(c=>c.target===key));
    el.classList.toggle('selected',current?.target===key);
  }
  if(!running||!e||e.i%4===0||!melodyPatchKey||active.some(c=>['beat','chord'].includes(c.source)&&MELODY_TARGETS.has(c.target))){
    const eff=liveEffectiveControls(ev);
    const texts=M.melodyJackText(project.chain,eff);
    const norms=M.melodyMeterNorm(project.chain,eff);
    for(const k of ['redraw','spread','leap']){
      patchTgtEls[k].querySelector('small').textContent=texts[k].replace(/^[A-Za-z]+\s+/,'');
      patchTgtEls[k].classList.toggle('capped',!!eff.capped?.[k]);
      melodyMeterEls[k].style.setProperty('--eff',norms[k].effective.toFixed(1)+'%');
      melodyMeterEls[k].style.setProperty('--chosen',norms[k].chosen.toFixed(1)+'%');
    }
    $('patchMelodyChosen').textContent='Chosen in Play · Redraw '+Math.round(project.chain.redraw*100)+'%';
    const next=nextOnsetOddsForBar(ev.bar,running&&e?e.i:0,eff);
    $('patchMelodyOdds').textContent=M.nextOnsetOddsText({
      hookMode:project.hookMode,transitions:chainSnapshot.transitions,held:next.held,odds:next.odds,noteName:G.note,
    });
    melodyPatchKey=ev.bar+':'+ev.i;
  }
  const svgH=Math.round($('patchSvg').getBoundingClientRect().height);
  const key=svgH+':'+active.map(c=>[c.source,c.target,c.shaper,c.bypass?1:0].join('/')).join(',');
  if(key!==wireKey){rebuildWires(active);wireKey=key;}
  if(current&&!$('patchCableList').hidden&&(!running||!e||e.i%4===0))cableStatus(current);
  active.forEach((c,index)=>{
    const {path,dot,y1,y2}=wireParts[index];
    dot.style.visibility=c.bypass||project.bypass?'hidden':'visible';
    const selected=index===idx;
    path.setAttribute('stroke-width',selected?3:1.5);
    path.setAttribute('opacity',selected?1:.55);
    const t=reducedMotion()?.5:Math.max(.06,Math.min(.94,wireDotT(c,ev))),u=1-t;
    dot.setAttribute('cx',4*u**3+330*u*u*t+450*u*t*t+256*t**3);
    dot.setAttribute('cy',(u**3+3*u*u*t)*y1+(3*u*t*t+t**3)*y2);
  });
}

// Brain → brightness and heart → percussion lift live in the same cable list
// as every other route. Play's four buttons only add, bypass or resume them.
const BODY_CABLES={
  eeg:{source:'eeg',target:'cutoff',depth:.4,shaper:'direct'},
  heart:{source:'heart',target:'lift',depth:1,shaper:'direct'},
};
const isBody=(c,k)=>c.source===BODY_CABLES[k].source&&c.target===BODY_CABLES[k].target;
function bodyMode(){
  const c=cables(), on=k=>!project.bypass&&c.some(x=>isBody(x,k)&&!x.bypass);
  return on('eeg')&&on('heart')?'both':on('eeg')?'brain':on('heart')?'heart':'dry';
}
function setBody(mode){
  const want={eeg:mode==='brain'||mode==='both',heart:mode==='heart'||mode==='both'};
  const next=cables().map(c=>({...c}));
  const NAMES={eeg:'EEG → Pulse brightness',heart:'Heart → percussion lift'}, changed=[];
  for(const k of ['eeg','heart']){
    // Every matching cable, not only the first: an imported song can hold two.
    const matches=next.filter(c=>isBody(c,k));
    if(!matches.length){if(want[k]){next.push({...BODY_CABLES[k],bypass:false});changed.push(NAMES[k]);}}
    else{
      const flips=matches.filter(c=>c.bypass!==!want[k]).length;
      for(const c of matches)c.bypass=!want[k];
      if(flips)changed.push(NAMES[k]+(matches.length>1?' ×'+matches.length:''));
    }
  }
  armedSource=null;
  melodyPatchKey='';
  const base={dry:'Brain and heart bypassed: the dry hook.',brain:'EEG control → Pulse brightness (±0.5 octave at most).',
    heart:'Heart lift → chance of a soft beat-4 shaker pickup, added to Groove\'s Lift fader.',both:'EEG → brightness and heart → percussion lift.'}[mode];
  const ok=dispatch(M.commands.setRoutes(next,(want.eeg||want.heart)?false:undefined),{
    message:base+(changed.length?' Changed: '+changed.join(', ')+'. Other cables unchanged.':''),
  });
  // New cables get their IDs inside the command; select one afterwards.
  const sel=ok!==false&&cables().find(c=>isBody(c,want.heart&&!want.eeg?'heart':'eeg'));
  if(sel){selectedCableId=sel.id;sync();}
}
function bodyCard(){
  const mode=bodyMode(), locked=!!replay||preview;
  for(const [id,m] of [['bodyDry','dry'],['bodyBrain','brain'],['bodyHeartOn','heart'],['bodyBoth','both']]){press($(id),mode===m);$(id).disabled=locked;}
  const ev=shown?.event&&running&&!replay?shown.event:null;
  const eegOn=mode==='brain'||mode==='both', heartOn=mode==='heart'||mode==='both';
  $('bodyEegOut').textContent='Brain · '+eegWords()+(eegOn?' → brightness '+Math.round((ev||liveEvent(selectedBar*16)).cutoff)+' Hz':' · not routed');
  $('bodyHeartOut').textContent='Heart · '+heartWords()+(heartOn?'':' · not routed');
  $('bodyLiftOut').textContent='Lift · '+(heartOn||G.liftActive(project)?liftWords():'off');
  // A drawn pickup whose slots written triplets already fill added nothing: nothing to undo.
  $('undoLift').hidden=locked||!(running&&transport&&liftReadout().added>0);
  $('undoLift').textContent='Undo bar '+((liftState.bar??0)+1)+' pickup';
}

function setView(next){
  if(view!==next&&typeof stopComparison==='function')stopComparison();
  patchGraph.changingView(next);
  if(view==='lab'&&next!=='lab')stopAb();
  view=next;
  for(const name of ['play','score','patch','lab','takes']){
    const tab=$('tab-'+name),active=name===view;
    tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
    $('view-'+name).hidden=!active;
  }
  if(view!=='patch')armedSource=null;
  else melodyPatchKey='';
  ensureLabLoop();
  if(view==='lab')renderLab();
  sync();
}

// Play shows the full arrangement. Every other workspace folds it to a strip
// of bar chips with Cue, Loop, Exit loop and Follow, so its own task starts on
// the first screen. Show arrangement opens the full panel; each workspace
// remembers that for this visit only (never saved or stored).
const phone=typeof matchMedia==='function'?matchMedia('(max-width:760px)'):{matches:false};
const deckOpen={};
function updateCompactDeck(){
  const compact=view!=='play'&&!deckOpen[view];
  $('barDeck').classList.toggle('compact',compact);
  $('deckExpand').hidden=$('follow').hidden=view==='play';
  $('deckExpand').setAttribute('aria-expanded',String(!compact));
  $('deckExpand').textContent=compact?'Show arrangement':'Hide arrangement';
}
// A tab chosen on a phone brings its panel up under the tabs. Focus stays on
// the tab, so arrow keys keep moving between tabs.
function revealView(){
  if(!phone.matches)return;
  const tabs=document.querySelector('.tabs');
  if(tabs.getBoundingClientRect().top>8||$('view-'+view).getBoundingClientRect().top>innerHeight*0.6)
    window.scrollTo({top:tabs.getBoundingClientRect().top+scrollY-4,behavior:'instant'});
}

// UX-2: a bar button browses (edits) and never changes what plays; while
// stopped it sets the start. Cue, Loop and Exit loop are the explicit requests.
function selectBar(bar){
  if(preview||replay)return;
  navApply(M.barNav.select(navState(),bar));
  sync();
  msg(running?'Editing bar '+(bar+1)+'. Playback continues; Cue bar '+(bar+1)+' jumps there.':'Play starts at bar '+(bar+1)+'.');
}
function navMessage(){
  const r=M.railText({running,selectedBar,...M.barNav.view(navState())});
  return running?r.cue:r.position+'.';
}
function cueBarAt(bar){
  if(preview||replay)return;
  navApply(M.barNav.cue(navState(),bar));
  sync();msg(navMessage());
}
function loopBarAt(bar){
  if(preview||replay)return;
  navApply(M.barNav.loop(navState(),bar));
  sync();msg(navMessage());
}
function exitLoop(){
  if(preview||replay)return;
  const was=loopBar!==null||pendingLoop!==null;
  navApply(M.barNav.exitLoop(navState()));
  sync();msg(was?'Loop off: playing all 8 bars'+(cueBar!==null?' from bar '+(cueBar+1):'')+'.':'Playing all 8 bars.');
}
function setFollow(on){
  navApply(M.barNav.follow(navState(),on));
  sync();
}

function groupNames(){
  return 'bar'+(G.members(project,selectedBar).length>1?'s ':' ')+G.members(project,selectedBar).map(i=>i+1).join(', ');
}

function syncVolumes(){
  const locked=!!replay||preview;
  const bar=locked?(shown?.event?.bar??(preview?3:replay.events[0].bar)):selectedBar;
  const members=locked?[bar]:G.members(project,bar);
  volControls.forEach((vc,k)=>{
    const db=locked
      ?(replay?(()=>{
        const ev=replay.events.find(item=>item.bar===bar);
        const g=ev?.gains?.[k];
        return g&&g!==1?Math.round(20*Math.log10(g)):0;
      })():0)
      :G.getBarVolume(project,bar,k);
    const text=M.formatDb(db);
    if(document.activeElement!==vc.slider)vc.slider.value=String(db);
    vc.slider.setAttribute('aria-label',M.volumeLabel(vc.laneName,bar,members));
    vc.slider.setAttribute('aria-valuetext',text);
    vc.out.textContent=text;
    vc.slider.disabled=locked;
    vc.allBtn.disabled=locked;
    vc.allBtn.setAttribute('aria-label',`All bars · ${vc.laneName} volume`);
  });
}

function editor(){
  const locked=!!replay||preview,bar=locked?(shown?.event.bar??(preview?3:replay.events[0].bar)):selectedBar;
  const free=locked?0:G.freeNotesOf(project,bar).length;
  $('scoreTitle').textContent='Bar '+(bar+1)+' score'+(free?' · '+free+(free===1?' free note':' free notes'):'');
  $('settings').hidden=locked;$('follow').disabled=locked;press($('follow'),follow&&!locked);
  syncVolumes();
  if(locked)return;
  const chord=project.progression[bar],[root,,pad,hook]=G.chords[chord];
  $('barChord').value=chord;
  $('voicing').textContent='Bass '+G.note(root)+' · Pad '+pad.map(G.note).join(' / ')+' · Hook '+[...new Set(hook)].map(G.note).join(' / ');
  const members=G.members(project,bar);
  $('linkedState').textContent=members.length===1?'Independent bar · link settings':'Linked settings · '+groupNames();
  const from=$('linkFrom'),old=from.value;
  from.replaceChildren();
  project.progression.forEach((name,i)=>{if(!members.includes(i))from.add(new Option('Bar '+(i+1)+' · '+name,i));});
  if(old&&Array.from(from.options).some(o=>o.value===old))from.value=old;
  $('link').disabled=from.disabled=!from.options.length;
  $('unlink').hidden=members.length===1;
  $('link').textContent='Link bar '+(bar+1);
}

function barRail(e){
  const locked=!!replay||preview;
  const nav=M.barNav.view(navState()),queued=locked?null:nav.queuedBar;
  bars.forEach((b,i)=>{
    const event=replay?.events.find(item=>item.bar===i);
    b.hidden=!!replay&&!event;b.disabled=locked;
    const current=running&&e?.bar===i,chosen=locked?e?.bar===i:selectedBar===i;
    const hasVolumes=replay?!!event?.gains:[0,1,2,3,4,5,6].some(k=>G.getBarVolume(project,i,k)!==0);
    const freeNotes=replay?0:G.freeNotesOf(project,i).length;
    const looping=!locked&&nav.looping&&nav.loopBar===i&&(running?current:true),loopNext=!locked&&nav.pendingLoop===i;
    const btn=M.barButton({index:i,chord:(replay&&e?.bar===i?e.chord:event?.chord)??project.progression[i],playing:current,editing:!locked&&chosen,queued:queued===i,looping,loopNext,hasVolumes,freeNotes});
    b.children[1].textContent=btn.chord;
    b.children[2].style.width=current?(e.i+1)/16*100+'%':'0';
    b.classList.toggle('playing',current);b.classList.toggle('queued',queued===i);b.classList.toggle('looping',looping);b.classList.toggle('loop-next',loopNext);b.classList.toggle('has-volumes',hasVolumes);b.classList.toggle('has-free',freeNotes>0);
    press(b,chosen);b.children[3].textContent=btn.status;
  });
  const rail=M.railText({running,replay,preview,bar:e?.bar,step:e?.i,chord:running&&e?e.chord:null,...nav,selectedBar,
    stagedName:staged?.name,follow,playingBar:running&&e&&!replay&&!preview?e.bar:null});
  $('position').textContent=rail.position;
  $('cue').textContent=rail.cue;
  $('barStatus').textContent=rail.status;
  $('editBar').hidden=locked||view==='score';$('editBar').textContent='Edit bar '+(selectedBar+1)+' →';
  const n=selectedBar+1;
  $('cueSelected').textContent='Cue bar '+n;$('oneBar').textContent='Loop bar '+n;
}

// Draws the learned chain into Play's chain view or the Melody node face.
const chainSvgKeys={};
function renderChainSvg(chord,lastMove,svg=$('chainSvg')){
  if(!svg)return;
  const key=[chainSnapshot.revision,chord,lastMove?`${lastMove.from}->${lastMove.to}`:''].join('|');
  if(key===chainSvgKeys[svg.id])return;
  chainSvgKeys[svg.id]=key;
  const graph=M.chainGraph(chainSnapshot,{chordHooks:G.chords[chord][3],noteName:G.note,last:lastMove});
  svg.setAttribute('aria-label',graph.text);
  const NS=svg.namespaceURI;
  const el=(tag,attrs={},txt='')=>{
    const node=document.createElementNS(NS,tag);
    for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));
    if(txt)node.textContent=txt;
    return node;
  };
  svg.replaceChildren();
  svg.append(el('title',{},graph.text));
  const defs=el('defs');
  const mkArrow=(id,color)=>{
    const m=el('marker',{id,viewBox:'0 0 10 10',refX:10,refY:5,markerUnits:'userSpaceOnUse',markerWidth:10,markerHeight:10,orient:'auto'});
    m.append(el('path',{d:'M 0 1 L 10 5 L 0 9 z',fill:color}));
    return m;
  };
  const arrow=svg.id+'Arrow', arrowActive=svg.id+'ArrowActive';
  defs.append(mkArrow(arrow,'#8da8bf'),mkArrow(arrowActive,'var(--violet)'));
  svg.append(defs);
  for(const edge of graph.edges){
    const g=el('g');
    g.append(el('title',{},edge.title));
    g.append(el('path',{
      class:'chain-edge'+(edge.active?' active':''),
      d:edge.d,
      'stroke-width':edge.width.toFixed(2),
      'marker-end':`url(#${edge.active?arrowActive:arrow})`,
    }));
    svg.append(g);
  }
  for(const node of graph.nodes){
    const g=el('g',{class:'chain-node'+(node.active?' active':'')});
    g.append(el('circle',{cx:node.x,cy:node.y,r:19}));
    const t=el('text',{x:node.x,y:node.y});
    t.append(el('tspan',{x:node.x,dy:'-0.35em'},node.ordinal));
    if(node.note)t.append(el('tspan',{x:node.x,dy:'1.2em'},node.note));
    g.append(t);
    svg.append(g);
  }
}

function updateLearnedUI(e){
  const locked=!!replay||preview;
  const show=project.hookMode==='learned'&&!replay;
  $('learnedControls').hidden=!show;
  if(!show)return;
  const c=project.chain;
  const ch=M.characterOf(c);
  for(const [id,name] of [['charCalm','calm'],['charOpen','open'],['charWild','wild']]){
    $(id).setAttribute('aria-checked',String(ch===name));
    $(id).disabled=locked;
  }
  $('charCustom').hidden=ch!=='custom';
  if(document.activeElement!==$('chainRedraw'))$('chainRedraw').value=Math.round(c.redraw*100);
  $('chainRedrawOut').textContent=Math.round(c.redraw*100)+'%';
  $('chainRedraw').disabled=locked;
  if(document.activeElement!==$('chainSpread'))$('chainSpread').value=String(c.spread);
  $('chainSpreadOut').textContent=Number(c.spread).toFixed(1);
  $('chainSpread').disabled=locked;
  if(document.activeElement!==$('chainLeap'))$('chainLeap').value=String(c.leap);
  const leapVal=Number(c.leap);
  $('chainLeapOut').textContent=leapVal<0?'−'+Math.abs(leapVal).toFixed(1):leapVal.toFixed(1);
  $('chainLeap').disabled=locked;
  press($('scopeWhole'),c.scope==='whole');$('scopeWhole').disabled=locked;
  press($('scopeReplies'),c.scope==='replies');$('scopeReplies').disabled=locked;
  $('rollBar').disabled=locked;
  const held=c.holds[selectedBar]?.revision===chainSnapshot.revision;
  press($('holdBar'),held);
  $('holdBar').textContent=held?'Release hold':'Hold bar';
  $('holdBar').disabled=locked;
  // Keep names what it will write and where: the last played pass or, stopped, the preview.
  const group=G.members(project,selectedBar),pass=M.lastPass(capture,group,chainSnapshot.revision);
  const scope=group.length>1?' (linked: bars '+group.map(b=>b+1).join(', ')+')':'';
  $('keepBar').textContent=pass?'Keep last played bar '+(selectedBar+1)+scope:running?'Keep bar '+(selectedBar+1)+' after it plays':'Keep preview of bar '+(selectedBar+1)+scope;
  $('keepBar').disabled=locked||(running&&!pass);
  press($('hearWritten'),hearWritten);
  $('hearWritten').disabled=locked;
  const activeBar=running&&follow&&e?e.bar:selectedBar;
  const barNotes=learnedBarResolution(activeBar);
  const changedCount=barNotes?barNotes.filter(n=>n&&n.midi!==n.writtenMidi).length:0;
  const activeHeld=c.holds[activeBar]?.revision===chainSnapshot.revision;
  $('learnedStatus').textContent=M.learnedText({
    hookMode:project.hookMode,transitions:chainSnapshot.transitions,holdReleasedByEdit,
    held:activeHeld,repeat:loopBar!==null&&!replay,bar:activeBar,scope:c.scope,changedCount,
  });
  const activeChord=running&&e?e.chord:project.progression[activeBar];
  renderChainSvg(activeChord,lastChainMove);
}

function openWhyPanel(bar,step,opener){
  whyState={bar,step,opener};
  renderWhyPanel();
}
function closeWhyPanel({restoreFocus=false}={}){
  const opener=whyState?.opener;
  whyState=null;
  $('whyPanel').hidden=true;
  if(restoreFocus&&opener&&opener.isConnected)opener.focus();
}
function renderWhyPanel(){
  if(!whyState||project.hookMode!=='learned'||replay||preview){
    closeWhyPanel();
    return;
  }
  const {bar,step}=whyState;
  const res=learnedBarResolution(bar);
  const note=res?.[step];
  if(!note){closeWhyPanel();return;}
  $('whyPanel').hidden=false;
  let prevMidi=null;
  for(let j=step-1;j>=0;j--){if(res[j]){prevMidi=res[j].midi;break;}}
  $('whyText').textContent=M.whyText(note,{bar,prevMidi,noteName:G.note})+' Surprise '+Math.round(CE.noteSurprise(note)*100)+'%.';
  const pinnable=!['first','held','out-of-scope','no-data'].includes(note.cause);
  $('pinNoteBtn').hidden=!pinnable;
  if(pinnable){
    const pinned=!!project.chain.pins[bar+'/'+step];
    press($('pinNoteBtn'),pinned);
    $('pinNoteBtn').textContent=pinned?'Unpin this note':'Pin this note';
  }
}

function updateEchoUI(e){
  const mode=replay?(e?.echoMode||'off'):project.echoMode;
  press($('echoOff'),mode==='off');
  press($('echoCentre'),mode==='centre');
  press($('echoPingpong'),mode==='pingpong');
  for(const id of ['echoOff','echoCentre','echoPingpong'])$(id).disabled=!!replay||preview;
  $('echoTiming').textContent=M.echoText(project.bpm);
  const t1=$('echoTap1'), t2=$('echoTap2');
  t1.style.opacity=mode==='off'?'0.18':'0.9';
  t2.style.opacity=mode==='off'?'0.18':'0.65';
  if(mode==='pingpong'){t1.setAttribute('cx',50);t2.setAttribute('cx',170);}
  else{t1.setAttribute('cx',110);t2.setAttribute('cx',110);}
}

function signal(e){
  const quick=!replay&&project.routes.length===1&&isQuickWaveCable(project.routes[0])&&!project.bypass;
  const custom=!replay&&project.routes.length>0&&!quick;
  const target=replay?null:(quick?project.routes[0].target:null);
  const active=replay?!e.bypass:(!e.bypass&&(quick||project.routes.some(c=>!c.bypass)));
  const phase=((e.phase??0)+(project.sources.wave.phase||0))%1;
  const eeg=inputState('eeg');
  const src=replay?'wave':(quick?'wave':(eeg.requested==='af7'?'af7Replay':'simEeg'));
  const val01=patchSourceValue(src==='simEeg'||src==='af7Replay'?'eeg':'wave',e);
  const bipolar=src==='wave'?G.waveShape(project.sources.wave.shape,phase):val01*2-1;
  const xPos=src==='wave'?4+120*phase:64;
  $('dot').setAttribute('cx',xPos);$('dot').setAttribute('cy',24-18*bipolar);
  $('dot').style.visibility=replay||!active||custom?'hidden':'visible';
  const waveEl=$('wave');
  waveEl.classList.toggle('simulated',src==='simEeg');
  waveEl.classList.toggle('recorded',src==='af7Replay'&&eeg.effective==='af7');
  const name={cutoff:'brightness',pan:'pulse pan',echo:'echo send'}[target];
  const sourceLabel={
    wave:'Slow wave', manual:'Hand dial', sampleHold:'Sample & hold',
    simEeg:eeg.label, af7Replay:eeg.label,
  }[src]||'Slow wave';
  $('sourceBadge').textContent=sourceLabel;
  $('sourceBadge').className='pill'+((src==='simEeg'||src==='af7Replay')?' teal':'');
  const gState=eeg.effective==='none'?'neutral':eegFollower.peek()?.state||'live';
  $('gateBadge').hidden=!(src==='simEeg'||src==='af7Replay');
  $('gateBadge').textContent=gState==='live'?'Gate: Live':gState==='held'?'Gate: Held':gState==='neutral'?'Neutral · '+eeg.status:'Fallback · neutral';
  $('gateBadge').className='pill'+(gState==='live'?' teal':' warn');
  document.querySelector('.motion-monitor').classList.toggle('idle',!active);
  $('sourceBadge').hidden=custom||!active||!replay;
  if(custom||!active)$('gateBadge').hidden=true;
  $('wave').ownerSVGElement.style.display=custom||src!=='wave'||!active?'none':'';
  const summary=custom?M.routeText({routes:project.routes,bypass:e.bypass,targets:G.patchTargets}):null;
  $('route').textContent=custom
    ?summary.label
    :(replay?'Frozen movement':active?sourceLabel+' → '+name:'Movement off');
  const pan=e.pan===0?'centre':Math.round(Math.abs(e.pan)*100)+'% '+(e.pan<0?'left':'right');
  $('value').textContent=custom?summary.value:Math.round(e.cutoff)+' Hz · '+pan;
  patchGraph.presented(e);
  if(view==='patch'){drawPatchbay(e);if(e.i%4===0)patchGraph.faces(e);}
}

function info(e){
  barRail(e);
  drawArrangement(e);
  if(view==='play'&&!replay)hookDiagrams(e.bar,e.chord);
  const scoreEvent=replay||preview||follow?e:liveEvent(selectedBar*16);
  $('phrase').textContent=M.phraseText(scoreEvent);
  if(replay){
    press($('variation'),e.variation&&e.hookMode!=='learned');
    press($('original'),e.version&&!e.variation&&e.hookMode!=='learned');
    press($('learnedHook'),e.hookMode==='learned');
    for(const key of ['cutoff','pan'])press($(key),false);
    press($('bypass'),!!e.bypass);
  }
  updateLearnedUI(e);
  if(view==='lab')updateLabMarkovUI(e);
  updateEchoUI(e);
  signal(e);
  bodyCard();
}

function updateLabMarkovUI(e){
  const locked=!!replay||preview;
  const c=project.chain;
  if(document.activeElement!==$('learnedSeed'))$('learnedSeed').value=String(c.seed);
  $('learnedSeed').disabled=locked;
  $('learnedMemory').value=String(c.memory);
  $('learnedMemory').disabled=locked;
  if(chainSnapshot.revision!==labMatrixKey){
    labMatrixKey=chainSnapshot.revision;
    const ords=['1st','2nd','3rd','4th'];
    const tbody=$('labMatrixTable').querySelector('tbody');
    const tfoot=$('labMatrixTable').querySelector('tfoot');
    tbody.replaceChildren(...ords.map((label,i)=>{
      const tr=document.createElement('tr');
      const th=make('th','',label);th.setAttribute('scope','row');
      tr.append(th);
      const row=chainSnapshot.counts[i];
      const sum=row[0]+row[1]+row[2]+row[3];
      for(let j=0;j<4;j++)tr.append(make('td','',String(row[j])));
      tr.append(make('td','',String(sum)));
      return tr;
    }));
    const ft=document.createElement('tr');
    const fth=make('th','','Totals (dest)');fth.setAttribute('scope','row');
    ft.append(fth);
    for(let j=0;j<4;j++)ft.append(make('td','',String(chainSnapshot.dest[j])));
    ft.append(make('td','',chainSnapshot.transitions+' moves'));
    tfoot.replaceChildren(ft);
  }
  const pState=running&&transport&&project.hookMode==='learned'?performer.getState():null;
  let trace;
  let tKey;
  if(pState&&pState.lastBarTrace.length){
    trace=pState.lastBarTrace;
    tKey=`live|${chainSnapshot.revision}|${c.memory}|${pState.lastBar}|${trace.length}|${trace.at(-1).step}`;
  }else{
    const res=stoppedBarResolution(selectedBar);
    let prev=null;
    trace=[];
    for(const n of res){
      if(!n)continue;
      trace.push({step:n.step,prev,slot:n.slot,midi:n.midi,writtenMidi:n.writtenMidi,cause:n.cause,u:n.u||null});
      prev=n.slot;
    }
    tKey=`stop|${chainSnapshot.revision}|${selectedBar}|${c.scope}|${c.redraw}|${c.spread}|${c.leap}|${c.memory}|${c.seed}|${JSON.stringify(c.pins)}|${JSON.stringify(c.holds[selectedBar]||null)}|${c.rerolls[selectedBar]||0}`;
  }
  if(tKey!==labTraceKey){
    labTraceKey=tKey;
    const rows=M.labTraceRows({snapshot:chainSnapshot,trace,memory:c.memory,noteName:G.note});
    const tbody=$('labTraceTable').querySelector('tbody');
    if(!rows.length){
      const tr=document.createElement('tr');
      const td=make('td','','No pulse onsets in this bar.');td.colSpan=5;
      tr.append(td);
      tbody.replaceChildren(tr);
    }else{
      tbody.replaceChildren(...rows.map(r=>{
        const tr=document.createElement('tr');
        tr.append(make('td','',String(r.step)),make('td','',r.written),make('td','',r.row),make('td','',r.coins),make('td','',r.result));
        return tr;
      }));
    }
  }
}

// C4 voices. Every voice menu (Play, node faces, workstation) lists the role's
// authored voices and the four plain waves from voices.js, and dispatches the
// same setVoice command. The workstation adds four knobs per part.
const VOICE_PARTS={melody:['pulse'],harmony:['bass','pad']};
const VOICE_TITLES={pulse:'Pulse voice',bass:'Bass voice',pad:'Pad voice'};
const KNOB_TITLES={attack:'Attack',release:'Release',brightness:'Brightness',detune:'Detune'};
function fillVoiceMenu(select,role){
  if(select.options.length)return;
  // Authored voices belong to one role; the plain waves serve all three.
  for(const [label,plain] of [['Authored',false],['Plain wave',true]]){
    const g=document.createElement('optgroup');g.label=label;
    for(const v of Voices.forRole(role))if(Voices.isPlain(v)===plain)g.append(new Option(v.label,v.id));
    select.append(g);
  }
}
const voiceKnobEls={};
function buildVoiceEditor(){
  const box=$('voiceEditor');
  if(box.childElementCount)return;
  for(const role of Voices.ROLES){
    const set=document.createElement('fieldset');set.dataset.role=role;
    const legend=document.createElement('legend');legend.textContent=VOICE_TITLES[role];
    const pick=document.createElement('label');pick.textContent='Base ';
    const select=document.createElement('select');select.dataset.voiceRole=role;select.id='voiceBase-'+role;
    select.setAttribute('aria-label',VOICE_TITLES[role]+' base');
    fillVoiceMenu(select,role);pick.append(select);
    set.append(legend,pick);
    voiceKnobEls[role]={};
    for(const key of Voices.KNOB_KEYS){
      const label=document.createElement('label');label.className='voice-knob';
      const input=document.createElement('input');
      Object.assign(input,{type:'range',min:0,max:Voices.SLIDER_MAX,step:1,id:'voice-'+role+'-'+key});
      input.dataset.voiceRole=role;input.dataset.knob=key;
      const out=document.createElement('output');out.htmlFor=input.id;
      label.append(KNOB_TITLES[key]+' ',input,' ',out);
      set.append(label);voiceKnobEls[role][key]={input,out};
    }
    const reset=document.createElement('button');reset.type='button';reset.className='voice-reset';
    reset.dataset.voiceRole=role;reset.textContent='Reset knobs';
    reset.setAttribute('aria-label','Reset knobs, '+VOICE_TITLES[role].toLowerCase());
    set.append(reset);
    box.append(set);
  }
}
function syncVoices(locked){
  buildVoiceEditor();
  for(const select of document.querySelectorAll('select[data-voice-role]')){
    const role=select.dataset.voiceRole;
    fillVoiceMenu(select,role);
    select.value=project.voices[role].base;select.disabled=locked;
  }
  const roles=VOICE_PARTS[$('view-score').dataset.part]||[];
  $('voiceEditor').hidden=!roles.length;
  for(const set of $('voiceEditor').children){
    const role=set.dataset.role;set.hidden=!roles.includes(role);
    if(set.hidden)continue;
    const r=Voices.resolve(role,project.voices[role]);
    for(const key of Voices.KNOB_KEYS){
      const {input,out}=voiceKnobEls[role][key];
      if(document.activeElement!==input||!voiceDrag[role])input.value=Voices.toSlider(key,r[key]);
      input.disabled=locked;
      out.textContent=Voices.formatKnob(key,r[key]);
      input.setAttribute('aria-valuetext',Voices.formatKnob(key,r[key])+(Math.abs(r[key]-r.defaults[key])<1e-9?', default':''));
    }
    set.querySelector('.voice-reset').disabled=locked||r.isDefault;
  }
}
const voiceDrag={};

// A workstation edits only the lanes it shows: Melody the pulse, Harmony the
// bass, Groove the drums and shaker. The full Score can fill any lane.
const FILL_LANES={melody:[0],harmony:[1],groove:[3,4,5,6]};
function fillLanes(){return FILL_LANES[$('view-score').dataset.part]||[0,1,3,4,5,6];}
function syncFillLanes(locked){
  const allowed=fillLanes(), select=$('eucLane');
  for(const opt of select.options){const ok=allowed.includes(Number(opt.value));opt.hidden=!ok;opt.disabled=!ok;}
  if(!allowed.includes(Number(select.value))){
    const first=[...select.options].find(opt=>!opt.disabled);
    select.value=first?first.value:'';
  }
  const euc=allowed.some(l=>l!==6);
  select.disabled=$('eucHits').disabled=$('applyEuc').disabled=locked||!euc;
  $('polyFill').disabled=locked||!allowed.includes(6);
  // Whole-bar tools also move lanes a workstation hides, so they stay in the full Score.
  const part=$('view-score').dataset.part;
  for(const id of ['copyBar','rotLeft','rotRight','resetBar']){
    $(id).disabled=!!part;
    $(id).title=part?'Whole-bar tools are in the full Score tab':'';
  }
}
function sync(){
  workCount('dom');
  syncChainSnapshot({deferWhilePlaying:running&&!!transport});
  const locked=!!replay||preview;
  controls.forEach(([s,m],k)=>{
    press(s,preview?k===2:!replay&&project.solo[k]);press(m,!locked&&project.mute[k]);s.disabled=m.disabled=locked;
  });
  editor();
  press($('oneBar'),!locked&&(pendingLoop??loopBar)===selectedBar);
  $('allBars').disabled=$('oneBar').disabled=$('cueSelected').disabled=locked;
  $('bpm').disabled=locked;$('palette').disabled=locked;
  const quickTarget=project.routes.length===1&&isQuickWaveCable(project.routes[0])&&!project.bypass?project.routes[0].target:null;
  for(const key of ['cutoff','pan']){press($(key),quickTarget===key);$(key).disabled=locked;}
  press($('bypass'),!quickTarget);$('bypass').disabled=locked;
  press($('original'),project.hookMode==='original');
  press($('variation'),project.hookMode==='variation');
  press($('learnedHook'),project.hookMode==='learned');
  for(const id of ['original','variation','learnedHook'])$(id).disabled=locked;
  syncPatchControls(locked);
  syncFillLanes(locked);
  syncVoices(locked);
  if(typeof pianoRoll!=='undefined')pianoRoll.sync(locked);
  syncMix(locked);
  swingCtl?.set(Math.round(project.swing*100));swingCtl?.disabled(locked);
  $('palette').value=project.palette;
  const pal=G.palettes[project.palette];
  if(pal){
    $('paletteNote').textContent=pal.note;
    document.querySelector('.bar-deck .deck-title h2').textContent=pal.name.split(' · ')[0];
  }
  barRail(shown?.event);
  $('back').hidden=!locked;
  for(const id of ['original','variation','learnedHook'])$(id).querySelector('svg').style.visibility=replay?'hidden':'visible';
  if(replay)$('hookHint').textContent='Playing the hook captured in this take.';
  else if(view==='play'){if($('hookHint').textContent.includes('captured'))hookKey='';hookDiagrams(shown&&running?shown.event.bar:selectedBar,shown&&running?shown.event.chord:project.progression[selectedBar]);}
  $('recMode').textContent=comparisonRun?'Comparing · capture paused':replay?'Frozen playback':preview?'Pad audition':'Live desk';
  $('padPreview').disabled=locked;
  renderPhrase();
  const percussion=$('view-score').dataset.part==='groove';
  if(percussion&&tapMode==='length')tapMode='level';
  $('stepLengthLabel').hidden=$('tapLength').hidden=percussion;
  $('stepLength').disabled=$('tapLength').disabled=locked;
  $('lengthHint').hidden=tapMode!=='length';
  press($('tapLength'),tapMode==='length');
  press($('tapLevel'),tapMode==='level');
  press($('tapPitch'),tapMode==='pitch');
  $('pasteBar').disabled=locked||copiedBar===null||!!$('view-score').dataset.part;
  $('deskUndo').disabled=locked||actionUndo.size()===0;
  $('deskUndo').textContent=actionUndo.size()?actionUndo.buttonText():'Nothing to undo';
  drawScore();
  renderWhyPanel();
  updateLearnedUI(shown?.event);
  updateLabMarkovUI(shown?.event);
  drawArrangement(shown?.event);
  if(view==='patch')drawPatchbay(shown?.event);
  if(!running||(replay&&shown))info(replay?(shown?.event||replay.events[0]):liveEvent(selectedBar*16));
  updateCompactDeck();
}

function acceptHeard(){
  let changed=false;
  const now=ctx.currentTime;
  const wasSelected=selectedBar;
  while(queue.length&&queue[0].t<=now){
    const item=queue.shift(), e=item.event, playE=item.playEvent||e;
    if(!replay&&!preview)navApply(M.barNav.present(navState(),{bar:e.bar,downbeat:e.i===0}));
    shown=item;changed=true;
    lastChainMove=item.chainMove??null;
    shownControls=item.controls??null;
    if(item.applied)msg(item.applied);
    if(!replay&&!preview&&item.phrase===phrase){
      phrase.present(playE,item.historyFrame);
      if(testLog){
        if(e.i===15)heard=phrase.complete.flatMap(o=>o.events);
        else heard.push(playE);
      }
    }
    if(!replay&&!preview&&item.phrase===phrase&&project.hookMode==='learned')
      M.capturePresented(capture,{bar:e.bar,i:e.i,note:item.melodyNote,heardMidi:playE.pulse,revision:item.revision});
  }
  while(tripQueue.length&&tripQueue[0].t<=now){tripNow=tripQueue.shift();changed=true;}
  if(changed){
    if(!replay&&!preview&&selectedBar!==wasSelected)editor();
    else if(replay||preview)$('scoreTitle').textContent='Bar '+(shown.event.bar+1)+' score';
    if(view==='score'){drawScore();renderWhyPanel();}
    info(shown.event);
    renderPhrase();
  }
}

function screen(){
  if(!running)return;
  acceptHeard();
  if(view==='score'&&typeof pianoRoll!=='undefined')pianoRoll.playhead();
  if(ctx.currentTime>=endAt){stop();preview=false;shown=null;sync();msg('Pad audition complete.');return;}
  frame=requestAnimationFrame(screen);
}
