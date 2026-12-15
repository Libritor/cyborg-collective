'use strict';
// Desk state: the project, stored takes and projects (plus older-format entries),
// transport and input state, unified undo stack, and small DOM helpers.
const $=id=>document.getElementById(id), G=Groove, T=TimingEngine, DSP=SignalDSP, B=BodySignals, V=Voices, M=DeskModel, CE=ChainEngine;
const project=G.setup();
const store='6ense.groove.takes.1';      // old array, readable without rewriting it
const TAKE_PREFIX='6ense.groove.take.2.';
const TAKE_LIMIT=16;
const projectStore='6ense.daw.projects.v1';
// Only resolved events and the name belong on disk. Addresses, byte counts
// and exact source text for detecting conflicts live outside the take.
const takeRecords=new WeakMap(), visitOnlyTakes=new WeakSet();
let takeCache=new Map(), takes=[], olderTakes=[];
function takeBytes(take){
  if(take===undefined)return takes.reduce((sum,t)=>sum+takeBytes(t),0);
  return takeRecords.get(take)?.bytes??G.projectFileBytes(JSON.stringify(take));
}
function readStoredTakes(){
  const valid=[], older=[], nextCache=new Map();
  function include(key,raw,index=null){
    const cacheKey=index===null?key:store+':'+index;
    let row=takeCache.get(cacheKey);
    if(!row||row.raw!==raw){
      const res=M.classifyStoredTake(raw,G.chords);
      if(res.status==='invalid')return; // Unknown versions and broken records keep their keys.
      const item=res.status==='valid'?res.take:{name:res.name,version:res.version,raw};
      takeRecords.set(item,{key,raw,index,bytes:G.projectFileBytes(raw)});
      row={raw,item,valid:res.status==='valid'};
    }
    nextCache.set(cacheKey,row);
    (row.valid?valid:older).push(row.item);
  }
  const legacy=localStorage.getItem(store);
  if(legacy)M.splitJsonArrayElements(legacy).forEach((raw,index)=>include(store,raw,index));
  for(const key of Object.keys(localStorage).filter(k=>k.startsWith(TAKE_PREFIX)).sort()){
    const raw=localStorage.getItem(key);
    if(raw!==null)include(key,raw);
  }
  takeCache=nextCache;
  return {valid,older};
}
function publishTakes(st,visits=takes.filter(t=>visitOnlyTakes.has(t))){
  takes=[...st.valid,...visits];olderTakes=st.older;
}
try{publishTakes(readStoredTakes());}catch{}  // Private browsing may deny all storage.
async function withTakeLock(fn){
  if(!navigator.locks?.request)return fn();
  // Firefox reports exceptions escaping a Web Locks callback as page errors
  // even if the caller handles the rejection. Keep storage failures local.
  const result=await navigator.locks.request(TAKE_PREFIX,()=>{
    try{return {value:fn()};}catch(error){return {error};}
  });
  if('error' in result)throw result.error;
  return result.value;
}
function nextTakeKey(){
  let key;
  do{
    const random=crypto.getRandomValues(new Uint32Array(3)).join('-');
    key=TAKE_PREFIX+Date.now().toString(36)+'-'+random;
  }while(localStorage.getItem(key)!==null);
  return key;
}
// New writes never touch the legacy array. Only a deliberate Remove or
// Replace may remove a single matched element, keeping every other raw entry.
function removeTakeRecord(item){
  const {key,raw,index}=takeRecords.get(item);
  const text=localStorage.getItem(key);
  if(index===null){
    if(text!==raw)throw Error('Take changed');
    localStorage.removeItem(key);
    return;
  }
  if(!Array.isArray(JSON.parse(text)))throw Error('Unreadable take array');
  const parts=M.splitJsonArrayElements(text);
  if(parts[index]!==raw)throw Error('Take changed');
  parts.splice(index,1);
  localStorage.setItem(key,'['+parts.join(',')+']');
}
function saveTakeRecord(take,target){
  const previous=target&&!visitOnlyTakes.has(target)?takeRecords.get(target):null;
  const overwrite=previous&&previous.index===null;
  const key=overwrite?previous.key:nextTakeKey();
  const raw=JSON.stringify({name:take.name,events:take.events});
  if(overwrite&&localStorage.getItem(key)!==previous.raw)throw Error('Take changed');
  // setItem replaces a record atomically. A failed write leaves the old one intact.
  localStorage.setItem(key,raw);
  if(previous&&!overwrite){
    try{removeTakeRecord(target);}
    catch(err){localStorage.removeItem(key);throw err;}
  }
  takeRecords.set(take,{key,raw,index:null,bytes:G.projectFileBytes(raw)});
  takeCache.set(key,{item:take,valid:true,raw});
  visitOnlyTakes.delete(take);
}
// The chooser refers to the records the performer actually saw. A second
// tab may add a take or replace one while the chooser is still open.
const replacementChoices=new WeakMap();
function commitTake(take,target){
  const stored=readStoredTakes();
  const visits=takes.filter(t=>visitOnlyTakes.has(t));
  const all=[...stored.valid,...visits];
  if(target&&!all.includes(target)){
    publishTakes(stored,visits);
    return 'changed';
  }
  if(!target&&all.length>=TAKE_LIMIT){
    publishTakes(stored,visits);
    return 'full';
  }
  saveTakeRecord(take,target);
  // Retry each unsaved item once, without disturbing the just-saved take.
  for(const t of visits)if(t!==target){
    try{saveTakeRecord(t);}catch{break;}
  }
  takes=all.filter(t=>t!==target);
  takes.push(take);olderTakes=stored.older;
  return 'saved';
}
async function storeFrozenTake(take,replaceIndex=null){
  M.assertValidTake(take,G.chords);
  const choices=replacementChoices.get(take)||takes;
  const target=replaceIndex===null?null:choices[replaceIndex];
  if(!target&&replaceIndex!==null){msg('Choose an existing take to replace.');return false;}
  let result;
  try{result=await withTakeLock(()=>commitTake(take,target));}
  catch{
    if(target){msg('Replacement failed. Your original take is still kept.');return false;}
    if(takes.length>=TAKE_LIMIT)result='full';
    else{
      takes.push(take);visitOnlyTakes.add(take);
      result='visit';
    }
  }
  listTakes();
  if(result==='full'||result==='changed'){
    replacementChoices.set(take,takes.slice());
    requestTakeReplacement(take);
    if(result==='changed')msg('Another tab changed that take. Choose again.');
    return false;
  }
  replacementChoices.delete(take);
  msg(take.name+(result==='visit'
    ?' kept for this visit only: this browser’s storage refused it. It is gone when this tab closes.'
    :' saved in this browser on this device.'));
  return true;
}

function readStoredCatalogue(){
  let text=null;try{text=localStorage.getItem(projectStore);}catch{}
  return M.readProjectCatalogue(text);
}
const writeCatalogue=cat=>localStorage.setItem(projectStore,M.catalogueText(cat));
let savedProjects, olderProjects, unknownProjects;
// The stored text of each name as this tab last read (loaded) or wrote it.
const knownProjects=Object.create(null);
function publishCatalogue(cat){savedProjects=cat.saved;olderProjects=cat.older;unknownProjects=cat.unknown;}
{const cat=readStoredCatalogue();publishCatalogue(cat);Object.assign(knownProjects,cat.saved);}

// isDirty: not saved as it stands (drives the save pill). isEdited: the player
// changed this song since it was opened or saved (decides the recovery copy).
// A preset or restored copy opens unsaved; only the restored copy opens edited.
let transport=null, isDirty=false, isEdited=false;
let ctx,sound,timer,frame,running=false,generation=0,replay=null,preview=false;
let due=0,tick=0,motionTick=0,wavePhase=0,chord,shown=null,queue=[],heard=[],endAt=Infinity;
// UX-2 bar navigation (M.barNav), never saved and never in the undo history:
// the edit selection, Follow, the presented bar, a cue request, the loop target,
// a pending loop and the downbeat the scheduler has already committed.
let selectedBar=0,follow=true,navPlaying=null,cueBar=null,loopBar=null,pendingLoop=null,committedDownbeat=null,view='play';
const navState=()=>({selected:selectedBar,follow,running:running&&!!transport,playing:navPlaying,cue:cueBar,loop:loopBar,pendingLoop,committed:committedDownbeat});
function navApply(s){selectedBar=s.selected;follow=s.follow;navPlaying=s.playing;cueBar=s.cue;loopBar=s.loop;pendingLoop=s.pendingLoop;committedDownbeat=s.committed;}
let liftState=G.createLiftState(project.liftSeed);
// W1 · test-only callback-work counters (?test=1 only; window.__desk.work).
// They count expensive work (score compiles, serializing, storage writes,
// view and message writes, CSV parsing) in total and while schedule() runs,
// so a check can prove the scheduler callback stays cheap. Counts only.
const workLog=typeof location!=='undefined'&&new URLSearchParams(location.search).has('test')
  ?{inSchedule:false,total:{},schedule:{},scheduleCalls:0,scheduleMs:0,scheduleMaxMs:0,afterScheduleMaxMs:0,turnMaxMs:0}:null;
function workCount(kind){
  if(!workLog)return;
  workLog.total[kind]=(workLog.total[kind]||0)+1;
  if(workLog.inSchedule)workLog.schedule[kind]=(workLog.schedule[kind]||0)+1;
}
// Every full score compile goes through here (CE.compileKey decides when one is due).
function compileChain(p){workCount('compile');return CE.compileScore(p);}
let chainSnapshot=CE.compileScore(project), pendingChainSnapshot=null;
let chainKey=CE.compileKey(project), pendingChainKey='';
let performer=CE.createPerformer(project,chainSnapshot);
let hearWritten=false, chainTouched=false, holdReleasedByEdit=false;
// C6: the last complete pass of each bar as it was presented (DeskModel.capturePresented).
let capture=DeskModel.createCapture();
let lastChainMove=null, liveControls=null, shownControls=null, whyState=null;
const actionUndo=M.undoStack(30);
let selectedCableId=null;
let stoppedCacheKey='', stoppedCacheBar=-1, stoppedCacheNotes=null;

function currentCableIndex() {
  if(!project.routes.length)return -1;
  const idx=selectedCableId?project.routes.findIndex(c=>c.id===selectedCableId):-1;
  return idx>=0?idx:0;
}
function currentCable() {
  const idx=currentCableIndex();
  return idx>=0?project.routes[idx]:null;
}

function dispatch(cmd, { message = '', record = true } = {}) {
  if(replay||preview)return false;
  // A committed edit raises the project revision through setDirty(true) below.
  const eegMode = project.sources.eeg.mode, channelBefore=eegChannel();
  const period = project.sources.wave.periodBars;
  if(cmd.kind.startsWith('route-'))cmd.previousCableId=currentCable()?.id??null;
  // A command refuses by throwing before it changes the song (for example a
  // 65th cable): nothing is recorded and the reason goes to the status line.
  try{cmd.apply(project);}catch(err){msg(err.message);return false;}
  if(transport && period!==project.sources.wave.periodBars)transport.setPeriodBars(project.sources.wave.periodBars);
  if(project.sources.eeg.mode!==eegMode)setLabEegUi(project.sources.eeg.mode);
  if(channelBefore!==eegChannel())updateMuseChannel();
  if(record)actionUndo.push(cmd);
  if(cmd.kind==='route-add'){
    const added=project.routes[project.routes.length-1];
    if(added)selectedCableId=added.id;
  }else if(cmd.kind==='route-remove'||cmd.kind==='route-set'){
    const cur=currentCable();
    selectedCableId=cur?cur.id:null;
  }
  if(cmd.kind==='character')chainTouched=true;
  if(['character','roll','hold','release','keep'].includes(cmd.kind))holdReleasedByEdit=false;
  stoppedCacheKey='';
  setDirty(true);
  sync();
  ensureLabLoop();
  if(message)msg(message);
  return true;
}

function performActionUndo() {
  if(replay||preview)return;
  const entry=actionUndo.pop();
  if(!entry)return;
  if(typeof entry.invert==='function'){
    const eegMode = project.sources.eeg.mode, channelBefore=eegChannel();
    const period = project.sources.wave.periodBars;
    entry.invert(project);
    if(entry.kind==='recording-settings'){
      const {startSec,loop}=playback;
      restoreRecordingSettings();
      if(recording&&(startSec!==playback.startSec||loop!==playback.loop))restartRecording();
    }
    if(transport && period!==project.sources.wave.periodBars)transport.setPeriodBars(project.sources.wave.periodBars);
    if(project.sources.eeg.mode!==eegMode)setLabEegUi(project.sources.eeg.mode);
    if(channelBefore!==eegChannel())updateMuseChannel();
  }else if(entry.kind==='roll'){
    if(entry.prevReroll===undefined)delete project.chain.rerolls[entry.bar];
    else project.chain.rerolls[entry.bar]=entry.prevReroll;
    if(entry.prevHold)project.chain.holds[entry.bar]=entry.prevHold;
  }else if(entry.kind==='hold'){
    delete project.chain.holds[entry.bar];
  }else if(entry.kind==='release'){
    project.chain.holds[entry.bar]=entry.prevHold;
  }else if(entry.kind==='keep'){
    project.pitches={...entry.prevPitches};
    project.chain.holds=structuredClone(entry.prevHolds||{});
  }else if(entry.kind==='character'){
    Object.assign(project.chain,entry.prev);
  }else if(entry.kind==='volume'){
    project.volumes={...(entry.prevVolumes||{})};
  }
  if(Object.hasOwn(entry,'previousCableId'))selectedCableId=entry.previousCableId;
  const cur=currentCable();
  selectedCableId=cur?cur.id:null;
  if(entry.kind==='macro'){
    $('bpm').value=project.bpm;
    $('volume').value=Math.round(project.volume*100);
    if(sound)sound.output.gain.setTargetAtTime(project.volume,ctx.currentTime,.015);
    if(abSound)abSound.output.gain.setTargetAtTime(project.volume,ctx.currentTime,.015);
    setComparisonVolume(project.volume);
    for(const id of ['before','after'])$(id).volume=project.volume;
  }
  stoppedCacheKey='';
  holdReleasedByEdit=false;
  setDirty(true);
  sync();
  ensureLabLoop();
  msg('Undid '+(entry.label||entry.kind)+'.');
}

function releaseIncompatibleHolds(snap, p = project) {
  if (!p.chain?.holds) return false;
  let released = false;
  for (const [b, hold] of Object.entries(p.chain.holds)) {
    if (hold && hold.revision !== snap.revision) {
      delete p.chain.holds[b];
      released = true;
    }
  }
  return released;
}
function syncChainSnapshot({ deferWhilePlaying = false } = {}) {
  // W1: compile only when something the compile reads has changed.
  const key = CE.compileKey(project);
  if (key === chainKey) {
    pendingChainSnapshot = null;
    return false;
  }
  const next = pendingChainSnapshot && pendingChainKey === key ? pendingChainSnapshot : compileChain(project);
  if (next.revision === chainSnapshot.revision) {
    chainKey = key;
    pendingChainSnapshot = null;
    return false;
  }
  if (deferWhilePlaying && running && transport) {
    pendingChainSnapshot = next;pendingChainKey = key;
    return false;
  }
  pendingChainSnapshot = null;
  chainSnapshot = next;chainKey = key;
  if (releaseIncompatibleHolds(chainSnapshot)) holdReleasedByEdit = true;
  performer.setSnapshot(chainSnapshot);
  stoppedCacheKey = '';
  return true;
}
function stoppedBarResolution(bar) {
  const c = project.chain;
  const key = [
    chainSnapshot.revision, bar, c.scope, c.redraw, c.spread, c.leap, c.memory, c.seed,
    JSON.stringify(c.pins), JSON.stringify(c.holds[bar] || null), c.rerolls[bar] || 0,
  ].join('|');
  if (key !== stoppedCacheKey || stoppedCacheBar !== bar || !stoppedCacheNotes) {
    stoppedCacheKey = key;
    stoppedCacheBar = bar;
    stoppedCacheNotes = CE.resolveBar(chainSnapshot, bar, { chain: c, pass: 0 });
  }
  return stoppedCacheNotes;
}
function learnedBarResolution(bar) {
  if (running && transport) return performer.realizedBar(bar);
  return stoppedBarResolution(bar);
}
function completeBarResolution(bar) {
  if (!running || !transport) return stoppedBarResolution(bar);
  const live = performer.realizedBar(bar);
  const full = CE.resolveBar(chainSnapshot, bar, { chain: project.chain, pass: performer.getState().pass });
  if (!live) return full;
  return full.map((n, i) => live[i] || n);
}
// A project loaded or a preset chosen during playback waits here for the next
// downbeat, where score, tempo, gain and seeds change together. W1: staged is
// the pending request of this tab's session (M.session, desk/scheduler.js);
// it also carries the decoded song (next) and, once ready, its prepared state.
let staged=null;
// W1 · this tab's session: its id (kept across reloads of this tab), the
// project revision and the pending replacement request.
function tabSessionId(){
  const fresh=()=>typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID()
    :Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
  try{
    // A new window may inherit an opener's sessionStorage. Only a real
    // reload resumes this document's slot. A duplicate gets its own key.
    const reload=performance.getEntriesByType('navigation')[0]?.type==='reload';
    let id=reload&&sessionStorage.getItem('6ense.daw.tab');
    if(!id){id=fresh();sessionStorage.setItem('6ense.daw.tab',id);}
    return id;
  }catch{return fresh();}
}
const tabSession=M.session.create(tabSessionId());
let tapMode='level', copiedBar=null, armedSource=null;
const tripletCells=[], patchSrcEls={}, patchTgtEls={};
let tripQueue=[], tripNow=null;

// Lab state: Blind A/B echo
let abMode=null, abTimer=null, abTick=0, abDue=0, abSound=null, abPair=['centre','pingpong'];

// Brain and heart inputs. Followers advance on input-timeline seconds only:
// the transport's musical seconds during live Play, otherwise a preview clock
// that pauses while the tab is hidden. Timers and redraws only read them.
// labSource mirrors the project's requested EEG mode (project.sources.eeg.mode)
// in the desk; af7Samples holds a validated published minute once loaded.
let labSource='sim', labTimer=null, af7Samples=null, af7Info=null;
const simParams={alphaHz:10.0, alphaAmpUv:18, lowBetaAmpUv:7, emgAmpUv:0};
let eegContactLost=false, heartContactLost=false;
// heartTimeline is null while the heart input is unavailable (neutral lift).
let heartTimeline=B.simulatedHeart(), heartFileNote='';
let eegFollower=null, heartFollower=null;
let recording=null, liveInput=null;
const playback={startSec:0,loop:true,restart:true,origin:0};
const eegChannel=()=>project.sources.eeg.channel || 'frontal';
const externalMode=mode=>mode==='recording'||mode==='live';
const recordingEnded=t=>recording&&!playback.loop&&t-playback.origin+playback.startSec>=recording.durationSec;
// INPUT-2 · the input lifecycle. Project intent stays in the project
// (sources.eeg.mode; the heart choice is never saved). The desk keeps one
// runtime record per input: the current request number, whether the requested
// source is loading, ready or unavailable, and why. A new choice, a
// cancellation, a song switch and teardown each take a new number and abort
// the pending read; an async step that finds its number outdated changes
// nothing. inputState() derives the effective source, status and value from
// this record and the follower, and every Play, Lab and Patch label reads it.
const inputRt={
  second:{request:0,abort:null,notice:'',stats:null},
  eeg:{request:0,status:'ready',reason:'',abort:null},
  heart:{request:0,requested:'sim',status:'ready',reason:'',notice:'',abort:null},
};
function nextRequest(key){
  const rt=inputRt[key];
  rt.request++;
  const pending=rt.abort;rt.abort=null;
  try{pending?.abort();}catch{}
  return rt.request;
}
// Test-visible counters of the latest heart import (sizes and times only).
let heartImport={request:0,state:'idle',bytes:0,total:0,ms:0,maxSliceMs:0,startedAt:0,stoppedAt:0};
const pclock={base:0,wall0:performance.now(),hiddenAt:null};
const previewTime=()=>pclock.base+((pclock.hiddenAt??performance.now())-pclock.wall0)/1000;
const inputTime=()=>running&&transport?transport.elapsedSec:previewTime();
// An input with nothing usable to replay holds its destination at neutral.
const neutralEeg={advanceTo:()=>null,peek:()=>null,reanalyzeLatest:()=>null};
function neutralHeart(reason){
  const s={t:0,kind:'none',units:'bpm',estimated:true,bpm:null,lastBpm:null,rest:null,ageSec:Infinity,state:'unavailable',reason,liftTarget:0,lift:0,rejected:{range:0,jumps:0}};
  return {advanceTo:()=>s,peek:()=>s};
}
const eegInput=B.createInput({now:()=>performance.now()});
const heartInput=B.createInput({now:()=>performance.now()});
function makeEegFollower(startT=inputTime()){
  eegFollower=newEegFollower(startT);
  eegInput.connect(labSource,eegFollower);
}
function newEegFollower(startT){
  if(labSource==='live'){
    return liveInput?.eegFollower || neutralEeg;
  }
  if(labSource==='recording'){
    const elapsedSec=Math.max(0,startT-playback.origin);
    return recording?.eeg ? MuseRecording.follow(recording,{
      ...playback,channel:eegChannel(),startT:elapsedSec,elapsedSec,contactLost:()=>eegContactLost
    }) : neutralEeg;
  }
  if(labSource==='af7'&&!af7Samples)return neutralEeg;
  return B.createEegFollower({kind:labSource==='af7'?'recorded':'simulated',samples:af7Samples,fs:256,
    params:()=>simParams,contactLost:()=>eegContactLost,startT});
}
function makeHeartFollower(startT=inputTime()){
  heartFollower=newHeartFollower(startT);
  heartInput.connect(inputRt.heart.requested,heartFollower);
}
function newHeartFollower(startT){
  if(inputRt.heart.requested==='live'){
    return liveInput?.heartFollower || neutralHeart('Connect to the relay');
  }
  if(recording?.heart && heartTimeline===recording.heart){
    return MuseRecording.followHeart(recording,{...playback,startT:0,contactLost:()=>heartContactLost});
  }
  return heartTimeline?B.createHeartFollower(heartTimeline,{startT,contactLost:()=>heartContactLost})
    :neutralHeart(inputRt.heart.reason);
}
const pct=v=>Math.round(v*100)+'%';
// The one derived view of an input. requested: what the song (EEG) or the
// performer (heart) asked for; effective: what reaches the sound ('none' =
// neutral); status: loading · warming up · the follower's quality or gate ·
// unavailable; label: short name; text: label with value, for every view.
function inputState(key){
  const mode=key==='eeg'?labSource:inputRt.heart.requested;
  if(externalMode(mode))return externalInputState(key,mode);
  if(key==='eeg'){
    const rt=inputRt.eeg, requested=labSource, f=eegFollower.peek();
    const effective=requested==='sim'?'sim':af7Samples?'af7':'none';
    let status, label;
    if(effective==='none'){
      status=rt.status==='unavailable'?'unavailable':'loading';
      label=status==='unavailable'?'AF7 unavailable · '+rt.reason:'Recorded AF7 · loading';
      return {key,requested,effective,status,reason:status==='unavailable'?rt.reason:'Loading the published minute',value:.5,
        label,text:label+' · neutral '+pct(.5)};
    }
    const name=effective==='af7'?'Recorded AF7':'Simulated EEG';
    if(!f||f.warming)status='warming up';
    else status=f.state==='fallback'?'fallback, neutral':f.state==='held'?'held':f.quality==='usable'?'live':f.quality;
    label=name+' · '+status;
    const value=f?.control??.5;
    return {key,requested,effective,status,reason:f?.reason||'',value,label,text:label+' · control '+pct(value)};
  }
  const rt=inputRt.heart, h=heartFollower.peek();
  const effective=!heartTimeline?'none':heartTimeline.kind==='simulated'?'sim':'file';
  const requested=rt.requested;
  if(effective==='none'){
    const label='Heart unavailable · '+rt.reason;
    return {key,requested,effective,status:'unavailable',reason:rt.reason,value:0,label,text:label+' · lift '+pct(0)};
  }
  const name=effective==='sim'?'Simulated heart':'Heart file';
  const age=Number.isFinite(h.ageSec)&&h.ageSec>1.5?' · '+h.ageSec.toFixed(0)+' s old':'';
  const label=name+' · '+h.state;
  return {key,requested,effective,status:h.state,reason:h.reason,value:h.lift,label,
    text:name+' · '+(h.bpm?'est. '+Math.round(h.bpm)+' bpm':'no rate')+(h.rest?' (rest '+Math.round(h.rest)+')':'')+' · '+h.state+age+' · lift '+pct(h.lift)};
}
// Availability travels beside each value (D2a): an input with no usable
// source (effective 'none': AF7 loading or unavailable, heart unavailable)
// contributes nothing to any route, before Invert and summing. Simulated
// inputs are always available; the fallback numbers stay for display only.
function currentSignals(t=inputTime(),eeg=eegFollower.peek(),heart=heartFollower.peek()){
  const live=liveInput?.status();
  const eegOk=labSource==='live' ? !!live?.eegOk :
    labSource==='recording' ? !!eeg && eeg.quality==='usable' && !recordingEnded(t) :
    labSource==='sim'||!!af7Samples;
  const heartOk=inputRt.heart.requested==='live' ? !!live?.heartOk :
    !!heartTimeline && (heartTimeline!==recording?.heart||!recordingEnded(t));
  return {...secondary?.signals,...(eegOk&&eeg?.arousalOk?{arousal:eeg.arousal,arousalOk:true}:{}),eeg:eegOk?(eeg?.control??.5):.5,heart:heartOk?(heart?.lift??0):0,eegOk,heartOk};
}
function advanceSignals(t){
  secondary?.read(t);
  const elapsed=Math.max(0,t-playback.origin);
  const eeg=eegInput.read(labSource==='recording'?elapsed:t);
  const heart=heartInput.read(recording?.heart===heartTimeline?elapsed:t);
  return currentSignals(t,eeg?.value??null,heart?.value??null);
}
makeEegFollower(0);makeHeartFollower(0);

const bars=[],rows=[],strips=[],controls=[],volControls=[],cells=[],ruler=[],labels=['Pulse','Bass','Pad','Kick','Snare','Hat'];
function msg(text){workCount('dom');$('message').textContent=text;}
const make=(tag,cls='',txt='')=>Object.assign(document.createElement(tag),{className:cls,textContent:txt});
const press=(el,on)=>{if(el)el.setAttribute('aria-pressed',String(!!on));};
const reducedMotion=()=>typeof window!=='undefined'&&window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function downloadJson(filename, jsonText) {
  const url=URL.createObjectURL(new Blob([jsonText],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function renderOlderStorage() {
  const projBox=$('olderProjects');
  if(projBox){
    const entries=Object.entries(olderProjects).sort((a,b)=>a[0].localeCompare(b[0]));
    projBox.hidden=!entries.length;
    projBox.replaceChildren(...entries.map(([key,item])=>{
      const row=make('div','older-item');
      row.append(make('span','',`${item.name} · v${item.version} (older format)`));
      const dl=make('button','','Download');dl.type='button';
      dl.onclick=()=>{
        const slug=key.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'project';
        downloadJson(`6ense-${slug}-v${item.version}.json`,item.raw);
        msg(`Downloaded older format project "${item.name}" unchanged.`);
      };
      const rm=make('button','','Remove');rm.type='button';
      rm.onclick=()=>{
        const next=readStoredCatalogue();delete next.older[key];
        try{writeCatalogue(next);}catch{msg(`This browser’s storage refused the change, so "${item.name}" is still kept.`);return;}
        publishCatalogue(next);refreshSavedProjects();
        msg(`Removed older format project "${item.name}".`);
      };
      row.append(dl,rm);
      return row;
    }));
  }
  const takesBox=$('olderTakes');
  if(takesBox){
    takesBox.hidden=!olderTakes.length;
    takesBox.replaceChildren(...olderTakes.map((item,idx)=>{
      const row=make('div','older-item');
      row.append(make('span','',`${item.name} · older format`));
      const dl=make('button','','Download');dl.type='button';
      dl.onclick=()=>{
        const slug=item.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'take';
        downloadJson(`6ense-take-${slug}.json`,item.raw);
        msg(`Downloaded older format take "${item.name}" unchanged.`);
      };
      const rm=make('button','','Remove');rm.type='button';
      rm.onclick=async()=>{
        try{
          await withTakeLock(()=>{removeTakeRecord(item);publishTakes(readStoredTakes());});
        }catch{msg('Could not remove this take. Check storage or reload if another tab changed it.');return;}
        listTakes();msg('Removed older format take “'+item.name+'”.');
      };
      row.append(dl,rm);
      return row;
    }));
  }
}

function listTakes() {
  $('takes').replaceChildren();
  if(!takes.length)$('takes').add(new Option('No frozen takes yet',''));
  takes.forEach((t,i)=>$('takes').add(new Option(t.name+(visitOnlyTakes.has(t)?' · this visit only':''),i)));
  $('takes').selectedIndex=Math.max(0,takes.length-1);
  $('takes').disabled=$('audition').disabled=!takes.length;
  renderOlderStorage();
  refreshTakes();
}

// Phase D · FILE-3: one recovery point. Before a load, import, preset or
// restore replaces an edited song, the song is kept here, in memory and in
// this browser's storage: name, time and the project file (counters included;
// no signals, file paths or screen state). Restoring opens it as an unsaved
// copy and never touches a deliberate save. A replacement waits when the copy
// cannot be stored, stopped or at a downbeat, until Open anyway keeps it for
// this visit only. W1: each tab session has its own key (M.recovery), so two
// tabs never overwrite each other's copy; the single key older desks wrote is
// still read.
let recovery=null, recoveryStored=false, blockedReplacement=null, recoveryKeyShown=null;
function storedRecoveryEntries(){
  const out=[];
  try{
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(M.recovery.isKey(key))out.push({key,text:localStorage.getItem(key)});
    }
  }catch{}
  return out;
}
for(const c of M.recovery.candidates(storedRecoveryEntries(),tabSession.id)){
  try{G.deserializeProject(c.rec.file);recovery=c.rec;recoveryStored=true;recoveryKeyShown=c.key;break;}catch{}
}
// Returns true once the edited song is safe to replace (stored, or not edited).
// request: the staged replacement this copy is for (W1), if any.
function checkpoint(replacedBy,{request=null}={}){
  if(!isEdited)return true;
  const name=$('projectName').value.trim()||'Untitled loop';
  workCount('serialize');
  const rec={name,replacedBy,at:new Date().toISOString(),file:G.serializeProject(project,name),
    session:tabSession.id,revision:tabSession.revision,...(request?{request:request.id}:{})};
  recovery=rec;recoveryStored=false;
  const key=M.recovery.key(tabSession.id);
  try{
    workCount('storage');
    localStorage.setItem(key,JSON.stringify(rec));
    recoveryStored=true;recoveryKeyShown=key;
    for(const old of M.recovery.prune(storedRecoveryEntries(),tabSession.id))localStorage.removeItem(old);
  }catch{}
  renderRecovery();
  return recoveryStored;
}
// The recovery copy that is open right now, after Restore: no note is shown
// about it, but it stays stored so a reload cannot lose it.
let recoveryOpen=null;
function dropRecovery(){
  const keys=new Set([M.recovery.key(tabSession.id)]);if(recoveryKeyShown)keys.add(recoveryKeyShown);
  recovery=null;recoveryStored=false;blockedReplacement=null;recoveryKeyShown=null;
  try{for(const key of keys)localStorage.removeItem(key);}catch{}
  renderRecovery();
}
function renderRecovery(){
  workCount('dom');
  const box=$('recovery');
  // While a replacement waits, a copy made for a request is not "replaced" yet
  // (the waiting one's, or one a newer request superseded).
  const waiting=!!staged&&!!recovery&&recovery.request!==undefined&&!blockedReplacement;
  box.hidden=!recovery||waiting||(recovery===recoveryOpen&&!blockedReplacement);
  if(box.hidden)return;
  const when=new Date(recovery.at).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});
  const playingWait=!!blockedReplacement&&!!staged&&staged.next===blockedReplacement;
  $('recoveryReplace').hidden=!blockedReplacement;
  $('recoveryRestore').hidden=!!blockedReplacement;
  $('recoveryDismiss').textContent=blockedReplacement?'Cancel':'Dismiss';
  $('recoveryRestore').textContent='Restore “'+recovery.name+'”';
  $('recoveryReplace').textContent=blockedReplacement?'Open “'+blockedReplacement.name+'” anyway':'';
  $('recoveryText').textContent=blockedReplacement
    ?'This browser’s storage refused a copy of your edited “'+recovery.name+'”, so “'+blockedReplacement.name+'” '+(playingWait?'is waiting and has not been opened':'was not opened')+'. Export it first, or open anyway and keep the copy for this visit only.'
    :'Your edited “'+recovery.name+'” was replaced'+(recovery.replacedBy?' by “'+recovery.replacedBy+'”':'')+' ('+when+'). '+(recoveryStored?'A copy is kept in this browser.':'A copy is kept for this visit only.');
}

// The tempo field shows what you typed; while it waits for a downbeat this says
// what is playing (and what a save holds) until then.
function showPendingTempo(){
  workCount('dom');
  const q=running&&transport?transport.queuedBpm:null, el=$('bpmPending');
  const on=q!==null&&q!==undefined&&q!==project.bpm;
  el.hidden=!on;el.textContent=on?'playing '+project.bpm+' until the next downbeat':'';
}
function setDirty(dirty,{edited=dirty}={}) {
  isDirty=dirty;isEdited=edited;
  // W1: an edit (dispatch, a drag preview, a typed field, a tempo applied)
  // raises the project revision; a waiting replacement stores the song again.
  if(dirty&&edited&&M.session.edit(tabSession)&&typeof queueOutgoingStore==='function')queueOutgoingStore();
  workCount('dom');
  const s=M.saveText({dirty,stored:Object.hasOwn(savedProjects,$('projectName').value.trim())});
  $('saveState').textContent=s.text;
  $('saveState').title=s.title;
  $('saveState').className='pill'+(s.tone?' '+s.tone:'');
}

function refreshSavedProjects(selectName='') {
  const sel=$('savedProjects'), names=Object.keys(savedProjects).sort();
  sel.replaceChildren();
  if(!names.length){
    sel.add(new Option('No saved projects',''));
    sel.disabled=true;$('deleteProject').disabled=true;
  } else {
    sel.disabled=false;
    sel.add(new Option('Choose saved…',''));
    names.forEach(n=>sel.add(new Option(n,n)));
    if(selectName&&savedProjects[selectName])sel.value=selectName;
    $('deleteProject').disabled=!sel.value;
  }
  renderOlderStorage();
}
