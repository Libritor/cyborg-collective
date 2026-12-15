'use strict';
// Desk bindings: control handlers, project load and import, and start-up.
// Loaded last, so every function above exists before the desk starts.
// Event bindings
$('play').onclick=()=>{if(comparisonRun){stopComparison();return;}if(running){const said=stop();if(preview){preview=false;shown=null;sync();}else sync();msg(said||'Stopped.');}else start(replay);};
$('padPreview').onclick=()=>start(null,true);
$('freeze').onclick=freeze;$('audition').onclick=()=>start(takes[$('takes').selectedIndex]);$('back').onclick=()=>start();

$('original').onclick=()=>{if(project.hookMode!=='original')dispatch(M.commands.setHookMode('original'));};
$('variation').onclick=()=>{if(project.hookMode!=='variation')dispatch(M.commands.setHookMode('variation'));};
$('learnedHook').onclick=()=>{
  if(project.hookMode==='learned')return;
  if(!chainTouched){
    const prevMode={hookMode:project.hookMode,variation:project.variation};
    const prevChain={scope:project.chain.scope,redraw:project.chain.redraw,spread:project.chain.spread,leap:project.chain.leap};
    dispatch({
      kind:'hook-mode',
      label:'Markov',
      apply(p){p.hookMode='learned';p.variation=false;Object.assign(p.chain,M.CHARACTERS.calm);},
      invert(p){p.hookMode=prevMode.hookMode;p.variation=prevMode.variation;Object.assign(p.chain,prevChain);},
    });
    chainTouched=true;
  }else{
    dispatch(M.commands.setHookMode('learned'));
  }
  holdReleasedByEdit=false;
};
const charButtons=[['charCalm','calm'],['charOpen','open'],['charWild','wild']];
charButtons.forEach(([id,name],idx)=>{
  $(id).onclick=()=>{
    if(M.characterOf(project.chain)===name)return;
    dispatch(M.commands.setCharacter(name));
  };
  $(id).onkeydown=e=>{
    const delta=e.key==='ArrowRight'||e.key==='ArrowDown'?1:e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:0;
    if(!delta)return;
    e.preventDefault();
    const nextId=charButtons[(idx+delta+charButtons.length)%charButtons.length][0];
    $(nextId).focus();$(nextId).click();
  };
});
$('scopeWhole').onclick=()=>{if(project.chain.scope==='whole')return;chainTouched=true;dispatch(M.commands.setChain({scope:'whole'}));};
$('scopeReplies').onclick=()=>{if(project.chain.scope==='replies')return;chainTouched=true;dispatch(M.commands.setChain({scope:'replies'}));};

for(const [id,field,read] of [
  ['chainRedraw','redraw',el=>el.valueAsNumber/100],
  ['chainSpread','spread',el=>Number(el.valueAsNumber.toFixed(1))],
  ['chainLeap','leap',el=>Number(el.valueAsNumber.toFixed(1))],
]){
  let dragStart=null;
  $(id).oninput=()=>{
    if(dragStart===null)dragStart=project.chain[field];
    project.chain[field]=read($(id));chainTouched=true;setDirty(true);
    updateLearnedUI(shown?.event);
    if(!running){hookKey='';hookDiagrams(selectedBar,project.progression[selectedBar]);drawScore();}
  };
  $(id).onchange=()=>{
    const prevVal=dragStart;dragStart=null;
    const val=read($(id));
    if(prevVal!==null&&prevVal!==val){
      project.chain[field]=prevVal;
      dispatch(M.commands.setChain({[field]:val}));
    }else if(prevVal===null&&project.chain[field]!==val){
      dispatch(M.commands.setChain({[field]:val}));
    }
    chainTouched=true;
  };
}

$('rollBar').onclick=()=>{
  if(replay||preview)return;
  const bar=selectedBar;
  dispatch(M.commands.rollBar(bar),{message:'Rolled bar '+(bar+1)+(running?' for its next downbeat.':'.')});
};
$('holdBar').onclick=()=>{
  if(replay||preview)return;
  const bar=selectedBar;
  const held=project.chain.holds[bar]?.revision===chainSnapshot.revision;
  if(held){
    dispatch(M.commands.releaseHold(bar),{message:'Released hold on bar '+(bar+1)+'.'});
  }else{
    const resolved=completeBarResolution(bar);
    const pitches=Array.from({length:16},(_,i)=>resolved[i]?resolved[i].midi:null);
    dispatch(M.commands.holdBar(bar,{revision:chainSnapshot.revision,pitches}),{message:'Held bar '+(bar+1)+'.'});
  }
};
$('keepBar').onclick=()=>{
  if(replay||preview)return;
  const bar=selectedBar;
  // Keep what was heard: the newest complete pass of this bar (or a bar linked to it).
  // Stopped with no such pass, Keep writes the preview shown in the score.
  const pass=M.lastPass(capture,G.members(project,bar),chainSnapshot.revision);
  if(running&&!pass)return;
  const resolved=pass?pass.notes:completeBarResolution(bar);
  const currentShifts=Array.from({length:16},(_,i)=>G.getPitchShift(project,bar,0,i));
  const res=M.keepBarEdits({snapshotBar:chainSnapshot.bars[bar],resolvedNotes:resolved,currentShifts});
  if(!res.ok){
    msg(`Could not keep bar ${bar+1}: step ${res.step+1} needs pitch shift ${res.newShift} (limit −4 to +8). Hold kept.`);
    return;
  }
  const bars=G.members(project,bar);
  const nums=bars.map(b=>b+1);
  const list=nums.length===1?'bar '+nums[0]:'bars '+nums.slice(0,-1).join(', ')+' and '+nums[nums.length-1];
  dispatch(M.commands.keepBar(bar,res.edits,bars),{
    message:(pass?'Kept the last played pass of ':'Kept the preview of ')+(bars.length>1?`${list} (linked)`:list)+' in score.',
  });
};
$('hearWritten').onclick=()=>{
  if(replay||preview)return;
  hearWritten=!hearWritten;
  press($('hearWritten'),hearWritten);
  msg(hearWritten?'Hearing written notes from the next step; Markov keeps drawing.':'Hearing Markov notes from the next step.');
};

$('deskUndo').onclick=performActionUndo;
// One history for every view: Ctrl+Z / ⌘Z undoes the newest action, except while typing in a field.
document.addEventListener('keydown',e=>{
  if(!(e.ctrlKey||e.metaKey)||e.shiftKey||e.altKey||e.key.toLowerCase()!=='z')return;
  const t=e.target;
  if(t?.isContentEditable||(t?.tagName==='INPUT'&&!['range','checkbox','radio','button'].includes(t.type))||t?.tagName==='TEXTAREA')return;
  e.preventDefault();performActionUndo();
});
$('pinNoteBtn').onclick=()=>{
  if(!whyState||replay||preview)return;
  dispatch(M.commands.togglePin(whyState.bar+'/'+whyState.step));
};
$('closeWhyBtn').onclick=()=>closeWhyPanel({restoreFocus:true});
$('view-score').onkeydown=e=>{
  if(e.key==='Escape'&&whyState){e.preventDefault();closeWhyPanel({restoreFocus:true});}
};
$('learnedSeed').onchange=()=>{
  const v=Math.max(1,Math.min(4294967295,Math.round($('learnedSeed').valueAsNumber||612)));
  $('learnedSeed').value=v;
  dispatch(M.commands.setChain({seed:v}));
};
$('learnedMemory').onchange=()=>{
  const raw=$('learnedMemory').value;
  dispatch(M.commands.setChain({memory:raw==='1+2R'?'1+2R':Number(raw)}));
};

for(const key of ['bypass','cutoff','pan'])$(key).onclick=()=>{
  const target=key==='bypass'?null:key;
  const cur=project.routes;
  if(target===null){
    if(!cur.length&&!project.bypass)return;
    dispatch(M.commands.setRoutes([],false));
    return;
  }
  if(cur.length===1&&isQuickWaveCable(cur[0])&&!project.bypass){
    if(cur[0].target===target)return;
    dispatch(M.commands.reconnectRoute(cur[0].id,{target}));
    return;
  }
  const cable={id:G.nextRouteId(project),source:'wave',target,depth:1,shaper:'direct',bypass:false};
  selectedCableId=cable.id;
  dispatch(M.commands.setRoutes([cable],false));
};
$('editPatch').onclick=()=>{setView('patch');patchGraph.focusEntry();};
$('view-patch').onkeydown=e=>{
  if(e.key==='Escape'&&armedSource){
    const source=armedSource;armedSource=null;syncPatchControls(false);patchSrcEls[source].focus();
  }
};
$('patchBypass').onclick=()=>dispatch(M.commands.setPatchBypass(!project.bypass));
$('selectedCable').onchange=()=>{
  const c=cables()[$('selectedCable').selectedIndex];
  selectedCableId=c?c.id:null;
  armedSource=null;sync();
};
$('invertCable').onclick=()=>{
  const cable=currentCable();if(!cable||!G.invertible(cable.source,cable.target))return;
  dispatch(M.commands.updateRoute(cable.id,{shaper:cable.shaper==='direct'?'invert':'direct'}));
};
$('cableBypass').onclick=()=>{
  const cable=currentCable();if(!cable)return;
  dispatch(M.commands.updateRoute(cable.id,{bypass:!cable.bypass}));
};
$('removeCable').onclick=()=>{
  const cable=currentCable();if(!cable)return;
  dispatch(M.commands.removeRoute(cable.id));
  patchGraph.focusAfterRemove(cable.source);
};
$('clearPatches').onclick=()=>{
  if(cables().length||project.bypass)dispatch(M.commands.setRoutes([],false));
};
$('wavePeriod').onchange=()=>{
  const periodBars=Number($('wavePeriod').value);
  dispatch(M.commands.setSource('wave',{periodBars}));
};
// D2c: the compact Hand dial and cable depth use the shared range control.
manualDialCtl=rangeControl({input:$('manualDial'),output:$('manualDialOut'),label:'Hand dial',
  onPreview:v=>{project.sources.manual.value=v/100;setDirty(true);if(!running)drawPatchbay(null);},
  onCommit:(v,prev)=>{project.sources.manual.value=prev/100;dispatch(M.commands.setSource('manual',{value:v/100}));drawArrangement(shown?.event);}});
let depthDrag=null;
signalDepthCtl=rangeControl({input:$('signalDepth'),output:$('signalDepthOut'),label:'Depth',cls:'depth-control',
  onPreview:(v,{cancel})=>{
    const cable=currentCable();if(!cable)return;
    if(!depthDrag||depthDrag.id!==cable.id)depthDrag={id:cable.id,depth:cable.depth};
    cable.depth=v/100;if(cancel)depthDrag=null;
    setDirty(true);if(!running)drawPatchbay(null);
  },
  onCommit:v=>{
    const snap=depthDrag;depthDrag=null;
    const cable=currentCable();if(!cable)return;
    const prev=snap&&snap.id===cable.id?snap.depth:cable.depth;
    cable.depth=prev;
    if(Math.abs(prev-v/100)>1e-9)dispatch(M.commands.updateRoute(cable.id,{depth:v/100}));
    else sync();
    drawArrangement(shown?.event);
  }});
$('tuneInLab').onclick=()=>{
  const key=currentCable()?.source;
  if(key==='eeg2'||key==='heart2')return openSecondary();
  setView('lab');
  if(key==='arousal'){$('metricPanel').open=true;$('arousalRoute').focus();}
};
$('tuneBody').onclick=()=>setView('lab');
$('bodyDry').onclick=()=>setBody('dry');
$('bodyBrain').onclick=()=>setBody('brain');
$('bodyHeartOn').onclick=()=>setBody('heart');
$('bodyBoth').onclick=()=>setBody('both');
$('undoLift').onclick=()=>{
  if(!liftState.lift||liftState.cancelled)return;
  liftState={...liftState,cancelled:true};
  bodyCard();if(view==='score')drawScore();
  msg('Bar '+(liftState.bar+1)+' pickup undone. Hits already sounding finish; the next downbeat draws again.');
};

$('echoOff').onclick=()=>{if(project.echoMode!=='off')dispatch(M.commands.setMacro({echoMode:'off'}));};
$('echoCentre').onclick=()=>{if(project.echoMode!=='centre')dispatch(M.commands.setMacro({echoMode:'centre'}));};
$('echoPingpong').onclick=()=>{if(project.echoMode!=='pingpong')dispatch(M.commands.setMacro({echoMode:'pingpong'}));};
$('openAbTest').onclick=()=>setView('lab');

// Voice menus, knobs and resets anywhere on the desk (Play, node faces, workstations).
// A new base starts from its own defaults. A knob previews while it moves and
// commits one undo step when the gesture ends.
const voiceMessage=role=>{
  const r=Voices.resolve(role,project.voices[role]);
  return VOICE_TITLES[role]+': '+Voices.REGISTRY[r.base].label+(r.isDefault?'':' · knobs changed')+
    (role==='pad'&&running?'. It takes over at the next chord.':'.');
};
document.addEventListener('change',e=>{
  const el=e.target, role=el.dataset?.voiceRole;
  if(!role)return;
  if(el.tagName==='SELECT'){
    if(el.value!==project.voices[role].base)dispatch(M.commands.setVoice(role,{base:el.value}),{message:''})&&msg(voiceMessage(role));
    return;
  }
  if(el.dataset.knob&&voiceDrag[role]){
    const final=project.voices[role];
    project.voices[role]=voiceDrag[role];voiceDrag[role]=null;
    if(JSON.stringify(final)!==JSON.stringify(project.voices[role]))dispatch(M.commands.setVoice(role,final));
    else sync();
  }
});
document.addEventListener('input',e=>{
  const el=e.target, role=el.dataset?.voiceRole, key=el.dataset?.knob;
  if(!role||!key||replay||preview)return;
  if(!voiceDrag[role])voiceDrag[role]={...project.voices[role]};
  const r=Voices.resolve(role,project.voices[role]);
  const value=Voices.fromSlider(key,el.valueAsNumber,r.defaults[key]);
  const next={...project.voices[role]};
  if(Math.abs(value-r.defaults[key])<1e-9)delete next[key];else next[key]=value;
  project.voices[role]=Voices.normalizeVoice(role,next);
  voiceKnobEls[role][key].out.textContent=Voices.formatKnob(key,value);
  setDirty(true);
});
document.addEventListener('click',e=>{
  const el=e.target.closest?.('.voice-reset');
  if(!el)return;
  const role=el.dataset.voiceRole;
  dispatch(M.commands.setVoice(role,{base:project.voices[role].base}),{message:VOICE_TITLES[role]+' knobs reset to '+Voices.REGISTRY[project.voices[role].base].label+'.'});
});
// D2c: Play's sound card and the transport volume share the mix state with
// Stereo Out's faders and Harmony's Pad breath (desk/controls.js).
for(const key of ['padDuck','reverb','warmth'])mixControl(key,{input:$(key),output:$(key+'Out'),label:MIX_LABEL[key],inline:true});
swingCtl=rangeControl({input:$('swing'),output:$('swingOut'),label:'Swing',max:25,inline:true,
  onPreview:v=>{project.swing=v/100;setDirty(true);},
  onCommit:(v,prev)=>{project.swing=prev/100;dispatch(M.commands.setMacro({swing:v/100}));}});

$('palette').onchange=()=>{
  const key=$('palette').value, pal=G.palettes[key];
  const next=structuredClone(project);
  G.applyPalette(next,key);next.bpm=pal.bpm;
  applyLoaded({project:next,name:pal.name.split(' · ')[0]+' sketch',label:pal.name+': '+pal.note,dirty:true});
};

$('bpm').onchange=()=>{
  const nextBpm=Math.max(55,Math.min(195,Math.round($('bpm').valueAsNumber||120)));
  $('bpm').value=nextBpm;
  if(running&&transport){
    transport.queueBpm(nextBpm);
    // The song changes (and needs saving) when the tempo applies, not now.
    msg('Tempo → '+nextBpm+' BPM queued for next downbeat.');
    showPendingTempo();
  }else if(project.bpm!==nextBpm){
    dispatch(M.commands.setMacro({bpm:nextBpm}));
    updateEchoUI(shown?.event);
  }
};
mixControl('volume',{input:$('volume'),label:'Volume',name:'Volume (master level)',inline:true,cls:'transport-volume'});
$('stem').onchange=()=>{for(const id of ['before','after'])$(id).src='listening/'+id+'-'+$('stem').value+'.ogg';};
for(const id of ['before','after']){
  $(id).volume=project.volume;
  $(id).onplay=()=>{stop();stopAb();$(id==='before'?'after':'before').pause();msg('Listening desk · '+id+' · '+$('stem').selectedOptions[0].text);};
}

// Lab handlers
$('abPlayA').onclick=()=>startAb('A');
$('abPlayB').onclick=()=>startAb('B');
$('abStop').onclick=()=>{stopAb();msg('Blind A/B stopped.');};
$('abShuffle').onclick=()=>{stopAb();shuffleBlindPair(true);};
$('voteA').onclick=()=>revealAb('A');
$('voteB').onclick=()=>revealAb('B');
$('voteSame').onclick=()=>revealAb('same');
$('abSkip').onclick=()=>revealAb('skip');

// Applies the requested EEG mode (project intent) to the desk. Every call is a
// new choice: it cancels a pending AF7 read, and AF7 without a loaded minute
// starts one while the destination stays neutral.
function setLabEegUi(mode,keepFollower=false){
  if(!keepFollower&&!externalMode(mode)&&heartImport.state==='reading')nextRequest('heart');
  labSource=mode;
  nextRequest('eeg');
  inputRt.eeg.status='ready';inputRt.eeg.reason='';
  press($('labSrcSim'),labSource==='sim');press($('labSrcAf7'),labSource==='af7');
  $('simSliders').hidden=labSource!=='sim';
  if(!keepFollower)makeEegFollower();
  if(labSource==='af7')loadAf7Replay();
  showEegSource();ensureLabLoop();
}
// Settings change future frames. Redraw the current spectrum for feedback
// without moving the conditioner or the input timeline.
const redrawLab=()=>renderLab(eegFollower.reanalyzeLatest());
$('labSrcSim').onclick=()=>{
  if(heartImport.state==='reading')nextRequest('heart');
  if(project.sources.eeg.mode!=='sim')dispatch(M.commands.setSource('eeg',{mode:'sim'}));
  else if(labSource!=='sim')setLabEegUi('sim');
};
$('labSrcAf7').onclick=()=>{
  if(heartImport.state==='reading')nextRequest('heart');
  if(project.sources.eeg.mode!=='af7')dispatch(M.commands.setSource('eeg',{mode:'af7'}));
  else if(labSource!=='af7')setLabEegUi('af7');
};
$('af7Retry').onclick=()=>{if(labSource==='af7')setLabEegUi('af7');};
$('af7UseSim').onclick=()=>$('labSrcSim').click();
const showEmg=()=>{
  $('simEmgAmp').value=simParams.emgAmpUv;
  $('simEmgAmpOut').textContent=simParams.emgAmpUv+' µV';
  $('emgBurst').textContent=simParams.emgAmpUv>20?'Clear jaw-EMG burst':'Inject jaw-EMG burst';
};
$('emgBurst').onclick=()=>{simParams.emgAmpUv=simParams.emgAmpUv>20?0:45;showEmg();redrawLab();};
$('simAlphaHz').oninput=()=>{simParams.alphaHz=$('simAlphaHz').valueAsNumber/10;$('simAlphaHzOut').textContent=simParams.alphaHz.toFixed(1)+' Hz';redrawLab();};
$('simAlphaAmp').oninput=()=>{simParams.alphaAmpUv=$('simAlphaAmp').valueAsNumber;$('simAlphaAmpOut').textContent=simParams.alphaAmpUv+' µV';redrawLab();};
$('simBetaAmp').oninput=()=>{simParams.lowBetaAmpUv=$('simBetaAmp').valueAsNumber;$('simBetaAmpOut').textContent=simParams.lowBetaAmpUv+' µV';redrawLab();};
$('simEmgAmp').oninput=()=>{simParams.emgAmpUv=$('simEmgAmp').valueAsNumber;showEmg();redrawLab();};
$('eegDrop').onclick=()=>{
  eegContactLost=!eegContactLost;press($('eegDrop'),eegContactLost);
  msg(eegContactLost?'EEG contact lost (simulated): holding, then back to neutral.':'EEG contact restored.');
};
$('heartDrop').onclick=()=>{
  heartContactLost=!heartContactLost;press($('heartDrop'),heartContactLost);
  msg(heartContactLost?'Heart contact lost (simulated): holding, then back to neutral.':'Heart contact restored.');
};
$('heartSim').onclick=()=>{
  const rt=inputRt.heart;
  nextRequest('heart');   // cancels a file still being read
  heartTimeline=B.simulatedHeart();heartFileNote='';
  rt.requested='sim';rt.status='ready';rt.reason='';rt.notice='';
  makeHeartFollower();showHeartSource();tickSignals();
};
// INPUT-3 · the supported heart file, measured with a fabricated full-column
// MuseLog export (about 330 bytes a row): up to 256 MB (about 50 minutes of
// all columns at 256 rows/s; a 30-minute file is about 150 MB), at most
// 1,843,200 rows (two hours at 256 rows/s) and 7,200 kept readings. Device
// files keep one reading per elapsed second, so 30 minutes keep 1,800.
const HEART_LIMIT={bytes:256e6,rows:1843200,readings:7200,sliceBytes:32768,budgetMs:6};
const HEART_SUPPORTED='This desk reads heart files up to 256 MB and 1,843,200 rows (two hours at 256 rows a second).';
const HEART_EXTRACT='For a smaller extract keep only the ms_ELAPSED, HR_BPM, HR_SIGNAL_OK and HR_SOURCE columns (about 25 bytes a row), a shorter elapsed-time range, or one row per second.';
// A heart file stays in this tab's memory. It is never written to storage,
// projects, takes or exports; only the musical decisions it causes are heard.
// The file is streamed in slices with a yield between them, so Play keeps its
// timing; a newer choice (another file, Simulated, a song switch, teardown)
// cancels the read, and only the latest choice can become active. A file that
// fails leaves the previous source and its phase untouched.
async function importHeartFile(f,slot='heart'){
  if(replay||preview){msg('Stop the audition or take before opening a recording.');return;}
  const rt=inputRt[slot],req=nextRequest(slot),wanted=rt.requested;
  const refresh=()=>{if(slot==='second')showSecondary();else{showHeartSource();showMusePanel();}};
  const t0=performance.now();
  const stats=rt.stats={request:req,state:'reading',bytes:0,total:f.size,ms:0,maxSliceMs:0,startedAt:t0,stoppedAt:0};
  if(slot==='heart')heartImport=stats;
  const current=()=>req===rt.request;
  const cancelled=()=>{if(stats.state==='reading'){stats.state='cancelled';stats.stoppedAt=performance.now();}};
  const failed=text=>{
    stats.state='failed';stats.stoppedAt=performance.now();
    rt.abort=null;rt.requested=wanted;
    rt.notice='Import failed · previous source still active · '+text;
    msg(rt.notice);refresh();
  };
  if(f.size>HEART_LIMIT.bytes){
    failed('Heart file is '+Math.round(f.size/1e6)+' MB. '+HEART_SUPPORTED+' '+HEART_EXTRACT);
    stats.state='refused';return;
  }
  rt.notice='';refresh();
  let stream=null;
  try{
    const reader=MuseRecording.createReader({maxRows:HEART_LIMIT.rows,maxSamples:HEART_LIMIT.readings});
    stats.compressed=/\.gz$/i.test(f.name);
    const bytes=f.stream();
    stream=(stats.compressed?bytes.pipeThrough(new DecompressionStream('gzip')):bytes).getReader();
    rt.abort={abort:()=>{stream.cancel().catch(()=>{});}};
    let resumed=performance.now(), drawn=0;
    for(;;){
      const {value,done}=await stream.read();
      if(!current())return cancelled();
      if(done)break;
      for(let off=0;off<value.byteLength;off+=HEART_LIMIT.sliceBytes){
        const part=value.subarray(off,off+HEART_LIMIT.sliceBytes);
        if(stats.bytes+part.byteLength>HEART_LIMIT.bytes)throw Error(HEART_SUPPORTED);
        workCount('csvParse');reader.push(part);
        stats.bytes+=part.byteLength;
        const now=performance.now();
        if(now-resumed>=HEART_LIMIT.budgetMs){
          stats.maxSliceMs=Math.max(stats.maxSliceMs,now-resumed);
          await new Promise(r=>setTimeout(r,0));
          if(!current())return cancelled();
          resumed=performance.now();
          if(resumed-drawn>120){drawn=resumed;refresh();}
        }
      }
      stats.maxSliceMs=Math.max(stats.maxSliceMs,performance.now()-resumed);
    }
    if(replay||preview)throw Error('Stop the audition or take before opening a recording.');
    const result=reader.end();
    rt.abort=null;
    stats.state='done';stats.stoppedAt=performance.now();stats.ms=stats.stoppedAt-t0;
    if(slot==='second')loadSecondary(result);else chooseMuse('recording',result);
  }catch(err){
    if(!current())return cancelled();
    try{stream?.cancel().catch(()=>{});}catch{}
    failed(err.message+(err.code==='limit'?' '+HEART_SUPPORTED+' '+HEART_EXTRACT:''));
  }
}
$('heartCsv').onchange=()=>{
  const f=$('heartCsv').files[0];
  $('heartCsv').value='';
  if(f)importHeartFile(f);
};
// UX-3: from the graph's Inputs workstation, routing returns to Patch with the
// brightness cable selected and its inspector focused. From the Lab tab itself
// the player stays in Lab, with a summary and an explicit way to Patch.
const LAB_ROUTED='Routed EEG Engagement Ratio → Pulse brightness and Heart lift → Percussion lift.';
const bodyEegCable=()=>cables().find(c=>isBody(c,'eeg'));
$('routeLabToDesk').onclick=()=>{
  const fromGraph=$('view-lab').dataset.part==='inputs';
  if(!fromGraph&&bodyMode()==='both'){
    setBody('dry');renderLab();return;
  }
  setBody('both');
  if(bodyMode()!=='both')return;
  renderLab();
  const eeg=bodyEegCable();
  if(!eeg)return;
  if(fromGraph){
    setView('patch');patchGraph.revealCable(eeg.id);
    msg(LAB_ROUTED+' Selected: EEG Engagement Ratio → Pulse brightness. Heart lift → Percussion lift is in the cable list.');
    return;
  }
  $('labRouteSummary').textContent=LAB_ROUTED;$('labRouteSummary').hidden=false;$('labShowPatch').hidden=false;
  msg(LAB_ROUTED+' Show in Patch to follow the cable.');
};
$('labShowPatch').onclick=()=>{
  const eeg=bodyEegCable();
  setView('patch');
  if(eeg)patchGraph.revealCable(eeg.id);
};

document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    stop();stopAb();clearInterval(labTimer);labTimer=null;
    pclock.hiddenAt=performance.now();
  }else{
    // Hidden time is not input time: the preview clock resumes where it paused.
    if(pclock.hiddenAt!==null){pclock.wall0+=performance.now()-pclock.hiddenAt;pclock.hiddenAt=null;}
    ensureLabLoop();
  }
});
// Teardown: no pending read may change anything after the page goes away.
window.addEventListener('pagehide',()=>{if(liveInput)releaseMuse('live');stop();stopAb();clearInterval(labTimer);labTimer=null;nextRequest('eeg');nextRequest('heart');nextRequest('second');});
for(const [i,name] of ['play','score','patch','lab','takes'].entries()){
  const tab=$('tab-'+name);tab.onclick=()=>{patchGraph.leaveStation();setView(name);revealView();};
  tab.onkeydown=e=>{
    const buttons=[...tab.parentNode.children];
    const next={ArrowRight:(i+1)%5,ArrowLeft:(i+4)%5,Home:0,End:4}[e.key];
    if(next===undefined)return;
    e.preventDefault();buttons[next].focus();buttons[next].click();
  };
}
phone.addEventListener?.('change',()=>{updateCompactDeck();if($('aboutMarkov'))$('aboutMarkov').open=!phone.matches;});
$('deckExpand').onclick=()=>{deckOpen[view]=!deckOpen[view];updateCompactDeck();};
$('projectMore').onclick=()=>{
  const open=$('projectMore').getAttribute('aria-expanded')!=='true';
  $('projectMore').setAttribute('aria-expanded',String(open));
  document.querySelector('.project-bar').classList.toggle('expanded',open);
};
$('tapLevel').onclick=()=>{tapMode='level';sync();msg('Tap mode: cycle Rest / Hit / Accent.');};
$('tapPitch').onclick=()=>{tapMode='pitch';sync();msg('Tap mode: step Pulse or Bass pitch upward through chord tones.');};
for(const id of ['stepLength','rollLength']){
  for(const [ticks,name] of [[384,'Whole'],[288,'Dotted half'],[192,'Half'],[144,'Dotted quarter'],[96,'Quarter'],[72,'Dotted eighth'],[48,'Eighth'],[32,'Eighth triplet'],[24,'Sixteenth']]){
    $(id).add(new Option(name+' · '+ticks,ticks));
  }
  $(id).value=id==='stepLength'?'96':'24';
}
$('tapLength').onclick=$('stepLength').onchange=()=>{
  tapMode='length';sync();msg('Tap a note or a Pad step to apply '+$('stepLength').selectedOptions[0].text+'.');
};
$('copyBar').onclick=()=>{copiedBar=selectedBar;sync();msg('Copied bar '+(selectedBar+1)+' settings & notes.');};
$('pasteBar').onclick=()=>{
  if(copiedBar===null||replay||preview)return;
  dispatch(M.commands.pasteBar(copiedBar,selectedBar),{message:'Pasted bar '+(copiedBar+1)+' into '+groupNames()+'.'});
};
$('rotLeft').onclick=()=>{if(!replay&&!preview)dispatch(M.commands.rotateBar(selectedBar,-1),{message:'Shifted '+groupNames()+' left by 1 sixteenth.'});};
$('rotRight').onclick=()=>{if(!replay&&!preview)dispatch(M.commands.rotateBar(selectedBar,1),{message:'Shifted '+groupNames()+' right by 1 sixteenth.'});};
$('resetBar').onclick=()=>{if(!replay&&!preview)dispatch(M.commands.resetBar(selectedBar),{message:'Reset '+groupNames()+' to preset pattern.'});};
$('applyEuc').onclick=()=>{
  if(replay||preview)return;
  const lane=Number($('eucLane').value);
  if(!fillLanes().includes(lane))return;
  const hits=Math.max(0,Math.min(16,Math.round($('eucHits').valueAsNumber||0)));
  $('eucHits').value=hits;
  dispatch(M.commands.applyEuclidean(selectedBar,lane,hits),{message:'Filled '+labels[lane]+' with Euclidean E('+hits+', 16) in '+groupNames()+'.'});
};
$('polyFill').onclick=()=>{
  if(!fillLanes().includes(6))return;
  if(replay||preview)return;
  const pat=[2,0,1,1,0,2,1,0,1,2,0,1];
  dispatch(M.commands.setTripletPattern(selectedBar,pat),{message:'Loaded 3:4 polyrhythmic triplet shaker in '+groupNames()+'.'});
};
$('editBar').onclick=()=>{follow=false;setView('score');$('barChord').focus();};
$('cueSelected').onclick=()=>cueBarAt(selectedBar);
$('oneBar').onclick=()=>loopBarAt(selectedBar);
$('allBars').onclick=()=>exitLoop();
$('follow').onclick=()=>setFollow(!follow);
$('settings').onfocusin=()=>{follow=false;press($('follow'),false);};
$('barChord').onchange=()=>dispatch(M.commands.setChord(selectedBar,$('barChord').value),{
  message:'Chord set for '+groupNames()+(running?' on their next downbeat.':'.'),
});
$('link').onclick=()=>dispatch(M.commands.linkBar(selectedBar,Number($('linkFrom').value)),{
  message:'Chord and step edits now shared by '+groupNames()+'.',
});
$('unlink').onclick=()=>dispatch(M.commands.separateBar(selectedBar),{
  message:'Bar '+(selectedBar+1)+' keeps its settings. Future edits apply here only.',
});

$('arrangementCanvas').onclick=e=>{
  const rect=$('arrangementCanvas').getBoundingClientRect();
  if(!rect.width)return;
  const bar=Math.max(0,Math.min(7,Math.floor(((e.clientX-rect.left)/rect.width)*8)));
  cueBarAt(bar);     // the overview is a direct cue surface; Cue bar N is its keyboard equivalent
};

// Load a validated project (or preset). While live Play runs, the change waits
// for the next downbeat so that tempo, gates, echo timing, gain and the score
// switch together; stopping first applies it at once. An import that fails
// validation never reaches this point, so the sounding project stays intact.
// Returns true when the song was opened (stopped) or queued (playing).
let projectReadId=0;
function applyLoaded(next, {newSelection=true}={}){
  // A preset, restore or saved project supersedes a pending file read.
  // Finishing an earlier staged request on Stop is not a new selection.
  if(newSelection)projectReadId++;
  // An edited song is kept before anything replaces it (stopped: here; while
  // playing: stored before the downbeat swap, and again after any later edit,
  // see stageReplacement in desk/scheduler.js).
  // "Open anyway" (force) still keeps the copy, for this visit at least.
  if(!(running&&transport)&&!checkpoint(next.name)&&!next.force){
    blockedReplacement=next;renderRecovery();
    msg('“'+next.name+'” was not opened: your edited song could not be kept. See the note under Save.');
    $('recoveryExport').focus();
    return false;
  }
  blockedReplacement=null;
  if(running&&transport){
    stageReplacement(next);
    return true;
  }
  installSong(next);
  projectChanged(next);
  msg(next.label);
  return true;
}
// The one path by which a decoded song or preset replaces the open one while
// stopped. While playing, the same three parts run apart: prepareSong before
// the downbeat, swapSong at it and finishSwap right after (desk/scheduler.js).
// This owns the song and everything derived from it: counters, chain,
// capture, selection, drags and history.
function installSong(next){
  const prep=next.prepared||prepareSong(next);
  swapSong(prep,next);
  M.session.completeSwap(tabSession);
  finishSwap();
}
// A file this desk writes must be one it can read back (FILE-1).
function fileTooLarge(json){
  if(G.projectFileBytes(json)<=G.PROJECT_MAX_BYTES)return false;
  msg('This song is larger than the 512 KB a project file can hold, so it was not written. Remove some free notes or cables, then try again.');
  return true;
}
function projectChanged(next){
  phraseSongChanged(next);
  workCount('dom');
  songInputs();
  $('projectName').value=next.name;
  $('bpm').value=project.bpm;
  for(const id of ['before','after'])$(id).volume=project.volume;
  if($('aboutMarkov'))$('aboutMarkov').open=!phone.matches;
  setDirty(!!next.dirty,{edited:!!next.edited});
  recoveryOpen=next.fromRecovery||null;renderRecovery();
  ensureLabLoop();
  sync();
}
$('recoveryRestore').onclick=()=>{
  if(!recovery)return;
  const rec=recovery;
  try{
    const loaded=G.deserializeProject(rec.file);
    applyLoaded({...loaded,name:rec.name,dirty:true,edited:true,fromRecovery:rec,label:'Restored “'+rec.name+'” as an unsaved copy. Save it to keep it.'+playsDirectNote(loaded.project)});
  }catch(err){msg('Restore failed: '+err.message);}
};
$('recoveryExport').onclick=()=>{
  if(!recovery)return;
  const slug=recovery.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'loop';
  downloadJson('6ense-'+slug+'.json',recovery.file);
  msg('Exported “'+recovery.name+'” as a JSON file on this device.');
};
$('recoveryReplace').onclick=()=>{
  const next=blockedReplacement;if(!next)return;
  blockedReplacement=null;
  // A request waiting at the downbeat goes ahead there; a stopped one opens now.
  if(staged&&staged.next===next&&allowStagedUnstored()){
    renderRecovery();
    msg('“'+next.name+'” opens on the next downbeat. Your edited song is kept for this visit only.');
    return;
  }
  applyLoaded({...next,force:true});
};
$('recoveryDismiss').onclick=()=>{
  if(blockedReplacement){
    if(staged&&staged.next===blockedReplacement)cancelStaged();
    blockedReplacement=null;renderRecovery();msg('Kept your edited song open.');return;
  }
  dropRecovery();msg('Recovery copy discarded.');
};
// D2a: an inverted one-sided → one-sided route plays as direct. Said once, on
// load; the saved shaper is left as it is, so the file exports unchanged.
const playsDirectNote=p=>{
  const names=[...new Set(p.routes.filter(c=>c.shaper==='invert'&&!G.invertible(c.source,c.target))
    .map(c=>G.patchSources[c.source]+' → '+G.patchTargets[c.target]))];
  return names.length?' '+names.join(', ')+' is saved inverted; '+G.NOT_INVERTIBLE_REASON.toLowerCase()+', so it plays as direct.':'';
};
const loadedFile=(loaded,verb)=>({...loaded,label:verb+' project “'+loaded.name+'”.'+playsDirectNote(loaded.project)});

$('projectName').oninput=()=>{hideOccupied();setDirty(true);};
// W1 · a name held by an older-format or unreadable entry: Save asks first.
// Replace is the only way to overwrite it; a new name keeps it.
let occupiedName=null;
function hideOccupied(){occupiedName=null;$('saveOccupied').hidden=true;}
function showOccupied(name,kind){
  occupiedName=name;
  $('saveOccupiedText').textContent='“'+name+'” is already used by '+(kind==='older'?'an older-format project':'an entry this desk cannot read')+
    ' in this browser. Saving would delete it. Choose a new name, or replace it.';
  $('saveReplace').textContent='Replace “'+name+'”';
  $('saveOccupied').hidden=false;
}
$('saveOccupiedCancel').onclick=()=>{hideOccupied();msg('Not saved. Choose a new name to keep both.');$('projectName').focus();};
$('saveReplace').onclick=()=>{
  const name=occupiedName;hideOccupied();
  if(name!==null&&name===($('projectName').value.trim()||'Untitled loop'))saveCurrentProject({replace:true});
};
$('saveProject').onclick=()=>saveCurrentProject();
function saveCurrentProject({replace=false}={}){
  const name=$('projectName').value.trim()||'Untitled loop';
  $('projectName').value=name;
  const json=G.serializeProject(project,name);
  if(fileTooLarge(json))return;
  const stored=readStoredCatalogue(), plan=M.planProjectSave(stored,knownProjects,name,json,{replace});
  if(plan.conflict){
    publishCatalogue(stored);refreshSavedProjects();
    msg('“'+name+'” was saved from another tab or window since this one opened it, so it was not overwritten. Save under a new name, or Export JSON.');
    return;
  }
  if(plan.occupied){
    publishCatalogue(stored);refreshSavedProjects();
    showOccupied(name,plan.occupied);
    msg('“'+name+'” was not saved: that name is already used by '+(plan.occupied==='older'?'an older-format project':'an entry this desk cannot read')+'. Choose a new name, or Replace.');
    return;
  }
  hideOccupied();
  try{writeCatalogue(plan.next);}
  catch{
    msg('This browser’s storage refused the save, so “'+name+'” was not saved'+(Object.hasOwn(stored.saved,name)?' and its earlier save is unchanged':'')+'. Export JSON keeps a file on this device.');
    return;
  }
  publishCatalogue(plan.next);knownProjects[name]=json;
  refreshSavedProjects(name);
  setDirty(false);
  msg('Saved project "'+name+'" in this browser on this device. Nothing was uploaded.'+(plan.replaced?' The '+(plan.replaced==='older'?'older-format project':'unreadable entry')+' of that name was replaced.':'')+pendingNote());
}
// What Save did not include: a tempo or a song still queued for the next downbeat.
function pendingNote(){
  const notes=[];
  if(running&&transport&&transport.queuedBpm!==null&&transport.queuedBpm!==project.bpm)
    notes.push('It holds '+project.bpm+' BPM; '+transport.queuedBpm+' BPM applies on the next downbeat and will need saving.');
  if(staged)notes.push('“'+staged.name+'” is still queued to load on the next downbeat; this save is the song playing now.');
  return notes.length?' '+notes.join(' '):'';
}
$('savedProjects').onchange=()=>{
  const name=$('savedProjects').value;
  $('deleteProject').disabled=!name;
  if(!name||!Object.hasOwn(savedProjects,name))return;
  try{
    applyLoaded(loadedFile(G.deserializeProject(savedProjects[name]),'Loaded'));
    knownProjects[name]=savedProjects[name];
  }catch(err){msg('Load failed: '+err.message);}
};
$('deleteProject').onclick=()=>{
  const name=$('savedProjects').value;
  if(!name||!Object.hasOwn(savedProjects,name))return;
  const next=M.planProjectDelete(readStoredCatalogue(),name);
  try{writeCatalogue(next);}
  catch{msg('This browser’s storage refused the change, so “'+name+'” is still saved.');return;}
  publishCatalogue(next);delete knownProjects[name];
  refreshSavedProjects();setDirty(isDirty,{edited:isEdited});
  msg('Deleted saved project "'+name+'" from this browser.');
};
$('exportProject').onclick=()=>{
  const name=$('projectName').value.trim()||'Untitled loop';
  const json=G.serializeProject(project,name);
  if(fileTooLarge(json))return;
  const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'loop';
  downloadJson('6ense-'+slug+'.json',json);
  msg('Exported "'+name+'" as a JSON file on this device.');
};
$('importProject').onclick=()=>$('importFile').click();
$('importFile').onchange=async()=>{
  const f=$('importFile').files[0];if(!f)return;
  $('importFile').value='';
  const id=++projectReadId;
  // A slow read must not let the old queue win a downbeat or Stop first.
  if(blockedReplacement){blockedReplacement=null;renderRecovery();}
  if(staged)cancelStaged();
  try{
    if(f.size>G.PROJECT_MAX_BYTES)throw Error('Project file is larger than 512 KB.');
    const text=await f.text();
    if(id!==projectReadId)return;
    applyLoaded(loadedFile(G.deserializeProject(text),'Imported'),{newSelection:false});
  }catch(err){if(id===projectReadId)msg('Import failed: '+err.message);}
};

build();
renderRecovery();
volControls.forEach((vc,k)=>{
  let dragSnap=null;
  vc.slider.oninput=()=>{
    if(replay||preview)return;
    if(!dragSnap)dragSnap={bar:selectedBar,val:G.getBarVolume(project,selectedBar,k)};
    const val=Math.round(vc.slider.valueAsNumber);
    G.setBarVolume(project,selectedBar,k,val);
    const text=M.formatDb(val);
    vc.out.textContent=text;
    vc.slider.setAttribute('aria-valuetext',text);
    setDirty(true);
    barRail(shown?.event);
  };
  vc.slider.onchange=()=>{
    if(replay||preview){dragSnap=null;return;}
    const snap=dragSnap||{bar:selectedBar,val:G.getBarVolume(project,selectedBar,k)};
    dragSnap=null;
    const val=Math.round(vc.slider.valueAsNumber);
    if(snap.val!==val){
      G.setBarVolume(project,snap.bar,k,snap.val);
      dispatch(M.commands.setBarVolume(snap.bar,k,val),{
        message:vc.laneName+' volume → '+M.formatDb(val)+' in '+groupNames()+'.',
      });
    }else{
      sync();
      msg(vc.laneName+' volume → '+M.formatDb(val)+' in '+groupNames()+'.');
    }
  };
  vc.allBtn.onclick=()=>{
    if(replay||preview)return;
    const val=Math.round(vc.slider.valueAsNumber);
    if(dragSnap)G.setBarVolume(project,dragSnap.bar,k,dragSnap.val);
    dragSnap=null;
    const before=JSON.stringify(project.volumes||{});
    const cmd=M.commands.setAllBarsVolume(k,val);
    cmd.apply(project);
    const changed=before!==JSON.stringify(project.volumes||{});
    if(changed){
      cmd.invert(project);
      dispatch(cmd,{message:vc.laneName+' volume set to '+M.formatDb(val)+' in all 8 bars.'});
    }else{
      sync();
      msg(vc.laneName+' volume set to '+M.formatDb(val)+' in all 8 bars.');
    }
  };
});
listTakes();if($('aboutMarkov'))$('aboutMarkov').open=!phone.matches;sync();ensureLabLoop();
