'use strict';
// Desk scheduler: the live look-ahead loop, staged loads on the downbeat,
// start, stop and freeze. The only code that advances the transport.
// Test-only: with ?test=1 the scheduler also records what it played and drew,
// for the browser checks in tools/browser. Without it this is null and inert.
const testLog=typeof location!=='undefined'&&new URLSearchParams(location.search).has('test')
  ?(window.__desk={events:[],decisions:[],perf:createPerf(),work:workLog}):null;
function logTest(kind,item){
  if(!testLog)return;
  const list=testLog[kind];list.push(item);
  if(list.length>5000)list.shift();
}
// Test-only timing counters (?test=1 only; PERF-1). They observe and never
// change when anything plays. Totals grow incrementally; the only lists are a
// ring of the last PERF_RING step records, one frozen window around the first
// fault and the first PERF_LATES late callbacks, so an hour-long run stays
// bounded. No samples, no names.
// Units: a field ending in S is AudioContext time in seconds, Ms is milliseconds.
const PERF_RING=16, PERF_LATES=32;
function createPerf(){
  return {units:{intendedDueS:'s, audio clock',audioNowS:'s, audio clock',scheduledS:'s, audio clock',
      leadMs:'ms, intended due − audio clock on entry',lateMs:'ms, max(0, −leadMs)',movedMs:'ms, scheduled − intended',
      worstLeadMs:'ms',worstSteadyLeadMs:'ms',maxLateMs:'ms',totalLateMs:'ms',entryLeadHistogramMs:'callbacks per entry-lead bucket (ms)',
      missingSteps:'steps',lates:'first PERF_LATES (32) late callbacks: next step seq, callback number within its Play (1 = the call from start()), leadMs',duplicateSteps:'steps',outOfOrderSteps:'steps',seq:'count'},
    callbacks:0,lateCallbacks:0,events:0,liveEvents:0,orderChecked:0,runs:0,seq:0,
    worstLeadMs:null,worstSteadyLeadMs:null,maxLateMs:0,totalLateMs:0,
    entryLeadHistogramMs:{'<0':0,'0–8':0,'8–20':0,'20–40':0,'40–60':0,'60–85':0,'≥85':0},
    missingSteps:0,duplicateSteps:0,outOfOrderSteps:0,
    firstFault:null,recent:[],lates:[],runCallback:0,lastScheduledS:null,generation:null,prev:null,entry:null};
}
if(testLog){
  // Starts a measured interval. A Play already running stays the same run
  // (its next callback is not counted as the call from start()).
  testLog.perfReset=()=>{
    const old=testLog.perf;testLog.perf=createPerf();
    testLog.perf.generation=old.generation;testLog.perf.runCallback=old.runCallback;
  };
  // A plain copy; aheadOfClock counts scheduled look-ahead past the audio clock now,
  // so a measured interval can exclude it.
  // W1 · callback work (desk/state.js workCount): reset and a plain copy.
  testLog.workReset=()=>{
    for(const k of ['total','schedule'])workLog[k]={};
    workLog.scheduleCalls=0;workLog.scheduleMs=0;workLog.scheduleMaxMs=0;workLog.afterScheduleMaxMs=0;workLog.turnMaxMs=0;
  };
  testLog.workSnapshot=()=>JSON.parse(JSON.stringify({...workLog,inSchedule:undefined}));
  testLog.perfSnapshot=()=>{
    const p=testLog.perf, now=ctx?ctx.currentTime:0;
    const {prev,entry,generation:g,...out}=JSON.parse(JSON.stringify(p));
    return {...out,audioNowS:now,aheadOfClock:p.recent.filter(r=>r.scheduledS>now).length};
  };
}
// The window starts at the step record that shows the fault (seq).
function perfFault(p,kind,seq,detail){
  if(p.firstFault)return;
  p.firstFault={kind,seq,detail,before:p.recent.slice(),after:[]};
}
// On entry to schedule(), before a late deadline is moved: one count per late callback.
function perfEnter(intendedDueS,audioNowS){
  const p=testLog.perf;
  const first=p.generation!==generation;
  if(first){p.generation=generation;p.prev=null;p.runs++;p.runCallback=0;}
  p.callbacks++;p.runCallback++;
  const leadMs=1000*(intendedDueS-audioNowS), lateMs=Math.max(0,-leadMs);
  if(p.worstLeadMs===null||leadMs<p.worstLeadMs)p.worstLeadMs=leadMs;
  // start() sets the first deadline 35 ms ahead; steady lead leaves that callback out.
  if(!first&&(p.worstSteadyLeadMs===null||leadMs<p.worstSteadyLeadMs))p.worstSteadyLeadMs=leadMs;
  const h=p.entryLeadHistogramMs;
  h[leadMs<0?'<0':leadMs<8?'0–8':leadMs<20?'8–20':leadMs<40?'20–40':leadMs<60?'40–60':leadMs<85?'60–85':'≥85']++;
  p.entry={intendedDueS,audioNowS,leadMs,lateMs};
  if(leadMs<0){
    p.lateCallbacks++;p.totalLateMs+=lateMs;if(lateMs>p.maxLateMs)p.maxLateMs=lateMs;
    if(p.lates.length<PERF_LATES)p.lates.push({seq:p.seq+1,runCallback:p.runCallback,leadMs});
    perfFault(p,'late callback',p.seq+1,{intendedDueS,audioNowS,leadMs,lateMs});
  }
}
// Once per scheduled step. The first step of a callback carries the entry deadline;
// later steps in the same callback are measured against the same entry clock.
// Live steps are compared with the order the transport should produce:
// the next step, or at a downbeat the cued bar, the repeated bar or the next bar.
function perfStep({live,bar,step,scheduledS,cueBar=null,repeatBar=null}){
  const p=testLog.perf, e=p.entry;
  const intendedDueS=e.first?scheduledS:e.intendedDueS;e.first=true;
  const leadMs=1000*(intendedDueS-e.audioNowS);
  const rec={seq:++p.seq,live,bar,step,intendedDueS,audioNowS:e.audioNowS,scheduledS,
    leadMs,lateMs:Math.max(0,-leadMs),movedMs:1000*(scheduledS-intendedDueS)};
  p.events++;p.lastScheduledS=scheduledS;
  // The first live step of each Play (or after perfReset) only sets the reference.
  const q=live?p.prev:null;
  if(q){
    p.orderChecked++;
    const want=q.step<15?{bar:q.bar,step:q.step+1}:{bar:cueBar??repeatBar??(q.bar+1)%8,step:0};
    const d=(((bar*16+step)-(want.bar*16+want.step))%128+128)%128;
    if(d!==0){
      rec.expected=want;
      if(q.bar===bar&&q.step===step){p.duplicateSteps++;perfFault(p,'duplicate step',rec.seq,{bar,step});}
      else if(d<64){p.missingSteps+=d;perfFault(p,'missing steps',rec.seq,{expected:want,bar,step,missing:d});}
      else{p.outOfOrderSteps++;perfFault(p,'out-of-order step',rec.seq,{expected:want,bar,step});}
    }
  }
  if(live){p.liveEvents++;p.prev={bar,step};}
  p.recent.push(rec);if(p.recent.length>PERF_RING)p.recent.shift();
  const f=p.firstFault;if(f&&rec.seq>=f.seq&&f.after.length<PERF_RING)f.after.push(rec);
}

// W1 · safe replacement. A load during live Play becomes a request of this
// tab's session (M.session). Outside schedule(): the incoming song is
// prepared (compiled) in its own task, and the outgoing song is stored (the
// recovery copy) and acknowledged only once storage accepted it. A later edit
// stores it again. schedule() swaps at a downbeat only while the stored
// revision is the current one; when storage refuses, the request waits and
// says so until Open anyway or Cancel. A newer request cancels the older one.
const ENGINES={G,T,CE};
// Work the scheduler hands off: it runs right after the scheduler callback
// returns (a microtask), so audio for the whole look-ahead is scheduled first
// and no click can land between a swap and its view refresh.
let afterQueue=[];
function afterSchedule(fn){
  afterQueue.push(fn);
  if(afterQueue.length===1)queueMicrotask(runAfterSchedule);
}
function runAfterSchedule(){
  const started=workLog?performance.now():0;
  const list=afterQueue;afterQueue=[];
  for(const fn of list)fn();
  if(workLog)workLog.afterScheduleMaxMs=Math.max(workLog.afterScheduleMaxMs,performance.now()-started);
}

// The decoded song's derived state, built before its downbeat.
function prepareSong(next){
  workCount('prepare');
  const p=next.project, snapshot=compileChain(p);
  releaseIncompatibleHolds(snapshot,p);
  return {project:p,snapshot,chainKey:CE.compileKey(p),lift:G.createLiftState(p.liftSeed)};
}
// Swaps a prepared song in: state only, cheap enough for the scheduler.
function swapSong(prep,next){
  // Invalidate private inputs before the first new downbeat reads signals.
  resetPhrase();
  detachSongInputs(next);
  G.installProject(project,prep.project);
  liftState=prep.lift;
  chainSnapshot=prep.snapshot;chainKey=prep.chainKey;pendingChainSnapshot=null;stoppedCacheKey='';
  performer=CE.createPerformer(project,chainSnapshot);
  liveControls=null;shownControls=null;lastChainMove=null;holdReleasedByEdit=false;whyState=null;hearWritten=false;capture=M.createCapture();
  chainTouched=project.hookMode==='learned';
}
// What follows a swap outside the scheduler: selection, roll and history.
function finishSwap(){
  resetPatchEditor();          // clears Undo: the history belongs to the song replaced
  if(typeof pianoRoll!=='undefined')pianoRoll.reset();
}

function stageReplacement(next){
  const prev={recovery,recoveryStored,recoveryKeyShown};
  const {request,superseded}=replacementTasks.begin(next);
  request.prev=superseded?superseded.prev:prev;
  staged=request;cueBar=null;
  if(blockedReplacement)blockedReplacement=null;     // an older refused request no longer waits
  renderRecovery();
  sync();
  msg('“'+next.name+'” loads on the next downbeat, from bar 1.'+(superseded?' It replaces “'+superseded.name+'”, which will not open.':''));
}

const replacementTasks=M.session.replacements(tabSession,{
  deferPrepare:fn=>setTimeout(fn,0),
  deferStore:fn=>setTimeout(fn,0),
  prepare:prepareSong,
  checkpoint:(name,request)=>checkpoint(name,{request}),
  onStored:reportOutgoingStore
});
function queueOutgoingStore(){replacementTasks.queueStore();}
function reportOutgoingStore(req,ok){
  if(!ok&&!req.override){
    if(blockedReplacement!==req.next){
      blockedReplacement=req.next;renderRecovery();
      msg('“'+req.name+'” is waiting: this browser’s storage refused a copy of your edited song. See the note under Save.');
    }
  }else if(blockedReplacement===req.next){blockedReplacement=null;renderRecovery();}
}
// Cancel: the waiting song is dropped and the edited song stays open, with the
// recovery note it had before.
function cancelStaged(){
  const req=M.session.cancel(tabSession);staged=null;
  if(!req)return;
  if(recovery&&recovery.request===req.id){
    ({recovery,recoveryStored,recoveryKeyShown}=req.prev);
    try{
      const key=M.recovery.key(tabSession.id);
      if(recovery&&recoveryKeyShown===key)localStorage.setItem(key,JSON.stringify(recovery));
      else localStorage.removeItem(key);
    }catch{}
  }
  renderRecovery();sync();
}
// Open anyway for a waiting request: the outgoing copy is kept for this visit.
function allowStagedUnstored(){
  if(!staged)return false;
  M.session.allowUnstored(tabSession,staged.id);
  if(M.session.needsStore(tabSession))queueOutgoingStore();
  return true;
}

// Swap in a prepared project or preset at audio time `at` (a downbeat):
// score, tempo, wave period, seeds, start bar and output level change
// together. Views, messages and Undo follow right after the callback.
function applyStaged(req,at){
  staged=null;
  swapSong(req.prep,req.next);
  navApply(M.barNav.cue({...navState(),selected:0},0));   // from bar 1; an active loop moves there
  sound.output.gain.setTargetAtTime(project.volume,at,.015);
  afterSchedule(()=>{finishSwap();projectChanged(req.next);});
  return req.next.label;
}
// A tempo typed for the next downbeat has applied (after the callback).
function tempoApplied(withSong){
  $('bpm').value=project.bpm;
  if(!withSong){msg('Tempo applied on downbeat: '+project.bpm+' BPM.');setDirty(true);}
  showPendingTempo();
}

function schedule(){
  if(!workLog)return scheduleSteps();
  const t0=performance.now();workLog.inSchedule=true;
  try{scheduleSteps();}
  finally{
    workLog.inSchedule=false;
    const ms=performance.now()-t0;
    // Include the immediately queued view work in a separate turn budget.
    if(afterQueue.length)queueMicrotask(()=>{workLog.turnMaxMs=Math.max(workLog.turnMaxMs,performance.now()-t0);});
    else workLog.turnMaxMs=Math.max(workLog.turnMaxMs,ms);
    workLog.scheduleCalls++;workLog.scheduleMs+=ms;if(ms>workLog.scheduleMaxMs)workLog.scheduleMaxMs=ms;
  }
}
function scheduleSteps(){
  if(!running)return;
  if(testLog)perfEnter(due,ctx.currentTime);
  if(due<ctx.currentTime)due=ctx.currentTime+.008;
  while(due<ctx.currentTime+.085){
    if(preview&&tick===96){endAt=due;break;}
    if(!preview&&!replay&&transport){
      const ready=replacementTasks.takeReady(transport);
      const applied=ready?applyStaged(ready,due):null;
      let perfCue=null;
      // The one execution path (perform.js); the desk adds its bar navigation,
      // a tempo change and a pending score at the downbeat.
      const st={engines:ENGINES,transport,lift:liftState,snapshot:chainSnapshot,performer,controls:liveControls,chord};
      const r=Perform.performStep(st,project,{
        signals:advanceSignals,
        navigate:scoreBar=>{
          // The bar this downbeat commits to: a cue, a (pending) loop, or the next bar.
          const next=M.barNav.schedule(navState(),scoreBar);navApply(next.state);
          if(testLog)perfCue={cueBar:next.cued?next.bar:null,repeatBar:next.loop};
          return {cueBar:next.cued?next.bar:null,loopBar:next.loop};
        },
        repeat:()=>loopBar!==null,
        onDownbeat:prep=>{
          if(prep.bpmApplied){
            project.bpm=prep.bpm;
            const withSong=!!applied;afterSchedule(()=>tempoApplied(withSong));
          }
          if(pendingChainSnapshot){
            chainSnapshot=pendingChainSnapshot;chainKey=pendingChainKey;pendingChainSnapshot=null;stoppedCacheKey='';
            if(releaseIncompatibleHolds(chainSnapshot))holdReleasedByEdit=true;
            performer.setSnapshot(chainSnapshot);st.snapshot=chainSnapshot;
          }
        },
      });
      liftState=st.lift;performer=st.performer;liveControls=st.controls;chord=st.chord;
      const {snap,opts,jump,signals}=r, stepTick=r.stepTick;
      if(r.melody){
        const melody=r.melody;
        logTest('decisions',{kind:'melody',bar:snap.bar,step:snap.step,midi:melody.midi,writtenMidi:melody.writtenMidi,
          slot:melody.slot,cause:melody.cause,odds:melody.odds||null,u:melody.u||null});
      }
      if(r.isDownbeat&&liftState.u!==null)logTest('decisions',{kind:'lift',bar:snap.bar,lift:liftState.lift,odds:liftState.odds,u:liftState.u});
      const event=r.event;event.motionStep=r.motion;   // the displayed sources follow the scheduled destinations
      if(applied)event.resetLengths=true;
      const playEvent=hearWritten&&event.melody?{...event,pulse:event.melody.writtenMidi}:event;
      sound.play(playEvent,due);
      if(testLog)perfStep({live:true,bar:snap.bar,step:snap.step,scheduledS:due,...perfCue});
      const sources=Object.fromEntries(G.sourceKeys(project).map(key=>[key,
        G.sourceValue(project,key,opts)]));
      logTest('events',{t:due,live:true,surprise:sources.markov,cutoff:event.cutoff,pan:event.pan,reverb:event.reverb,phase:event.phase,bar:event.bar,i:event.i,bpm:event.bpm,time:event.time,echoDelay:event.echoDelay,
        tail:event.tail,lift:event.lift,triplets:event.triplets.length,voices:event.voices,
        pulse:playEvent.level[0]?playEvent.pulse:null,cause:event.melody?.cause||null,
        ...(event.gains?{gains:event.gains}:{}),...(event.free?{free:event.free}:{}),jump,applied:!!applied});
      for(const h of event.triplets)tripQueue.push({t:due+h.offset,bar:snap.bar,index:h.index});
      const historyFrame={revision:tabSession.revision,tick:snap.elapsedTicks,elapsedSec:snap.elapsedSec,
        inputSec:PhraseHistory.inputPosition(recording,playback,snap.elapsedSec),
        pushes:G.capturePushes(project,playEvent,opts)};
      queue.push({event,playEvent,sources,signals,historyFrame,phrase,melodyNote:opts.melody||null,revision:chainSnapshot.revision,surpriseNote:project.hookMode==='learned'?performer.surpriseNote:null,t:due,index:stepTick,jump,applied,
        chainMove:project.hookMode==='learned'?performer.getState().lastMove:null,
        controls:project.hookMode==='learned'&&liveControls?{...liveControls,capped:{...liveControls.capped}}:null});due+=snap.dt;
      tick++;motionTick++;wavePhase=transport.wavePhase;
    } else {
      if(tick%16===0){
        if(loopBar!==null&&!replay&&!preview)tick=loopBar*16;
        chord=project.progression[Math.floor(tick/16)%8];
      }
      const index=replay?tick%replay.events.length:tick;
      const event=replay?replay.events[index]:liveEvent(tick,chord,motionTick,wavePhase,{signals:advanceSignals(previewTime())});
      const repeatTake=replay&&tick>0&&index===0&&replay.events.some(e=>e.lengths||e.free?.some(n=>n.ticks));
      sound.play(repeatTake?{...event,resetLengths:true}:event,due);
      if(testLog)perfStep({live:false,bar:event.bar,step:event.i,scheduledS:due});
      logTest('events',{t:due,live:false,replay:!!replay,preview,bar:event.bar,i:event.i,time:event.time,
        triplets:(event.triplets||[]).length,pulse:event.level[0]?event.pulse:null,voices:event.voices,
        ...(event.gains?{gains:event.gains}:{}),...(event.free?{free:event.free}:{})});
      for(const h of event.triplets||[])tripQueue.push({t:due+h.offset,bar:event.bar,index:h.index});
      queue.push({event,t:due,index,jump:false});due+=event.time;tick++;motionTick++;
      wavePhase=(wavePhase+1/(16*(project.sources.wave.periodBars||2)))%1;
    }
  }
}

function stop(){
  // Comparisons have their own clock. Stop owns both, even when no
  // transport is running (including start, blind A/B, hide and pagehide).
  if(typeof stopComparison==='function')stopComparison();
  generation++;
  if(running)acceptHeard();
  const wasLive=running&&transport;
  if(wasLive){pclock.base=transport.elapsedSec;pclock.wall0=performance.now();}
  // A tempo typed for the next downbeat still applies when Stop comes first.
  // A staged project wins, as it would on that downbeat: it brings its own tempo.
  const pendingBpm=wasLive?transport.queuedBpm:null;
  running=false;clearInterval(timer);cancelAnimationFrame(frame);
  if(sound){sound.close();sound=null;}
  transport=null;
  if(!staged&&pendingChainSnapshot){
    chainSnapshot=pendingChainSnapshot;chainKey=pendingChainKey;pendingChainSnapshot=null;stoppedCacheKey='';
    if(releaseIncompatibleHolds(chainSnapshot))holdReleasedByEdit=true;
    performer.setSnapshot(chainSnapshot);
  }
  liveControls=null;shownControls=null;lastChainMove=null;
  queue=[];tripQueue=[];tripNow=null;navApply(M.barNav.stop(navState()));barRail(null);drawArrangement(null);$('play').textContent='▶ Play';press($('play'),false);
  // Returns a message for the Stop button when Stop itself changed something.
  showPendingTempo();
  // Stop opens a queued load the player already asked for, through the same
  // recovery check as any stopped load: it never skips the copy (W1). Only
  // Open anyway, chosen earlier, opens it with the copy kept for this visit.
  const waiting=M.session.takeOnStop(tabSession);staged=null;
  if(waiting){
    const req=waiting.request, next={...req.next,prepared:req.prep,force:waiting.force};
    if(blockedReplacement===req.next)blockedReplacement=null;
    if(applyLoaded(next,{newSelection:false}))return 'Stopped. “'+next.name+'” is loaded, from bar 1.';
    return 'Stopped. “'+next.name+'” was not opened: your edited song could not be kept. See the note under Save.';
  }
  if(pendingBpm!==null&&pendingBpm!==project.bpm){
    project.bpm=pendingBpm;$('bpm').value=pendingBpm;updateEchoUI(null);setDirty(true);showPendingTempo();
    return 'Stopped. Tempo set to '+pendingBpm+' BPM for the next play.';
  }
  return null;
}

async function start(take=null,padOnly=false){
  stopAb();
  stop();const token=generation;
  replay=take;preview=padOnly;shown=null;endAt=Infinity;
  for(const id of ['before','after'])$(id).pause();
  try {
    if(take)M.assertValidTake(take,G.chords);
    ctx??=new AudioContext();await ctx.resume();if(token!==generation)return;
    if(document.hidden)throw Error('Open this tab to play.');
    sound=new GrooveSound(ctx,project.volume);sound.attachMeter();
    if(!take&&!padOnly)navApply(M.barNav.start(navState()));
    tick=preview?48:take?0:selectedBar*16;motionTick=tick;
    const periodBars=project.sources.wave.periodBars||2;
    const priorInputTime=previewTime();
    transport=(!take&&!preview)?T.createTransport({bpm:project.bpm,periodBars,startBar:selectedBar}):null;
    wavePhase=transport?transport.wavePhase:(motionTick%(16*periodBars))/(16*periodBars);
    liftState=G.createLiftState(project.liftSeed);
    if(CE.compileKey(project)!==chainKey||pendingChainSnapshot){chainSnapshot=compileChain(project);chainKey=CE.compileKey(project);}
    pendingChainSnapshot=null;stoppedCacheKey='';
    releaseIncompatibleHolds(chainSnapshot);
    performer=CE.createPerformer(project,chainSnapshot);
    liveControls=null;shownControls=null;lastChainMove=null;
    // Each live Play reads the inputs from their start, so the same seed and
    // input timeline reproduce the same decisions.
    if(transport){
      if(secondary){
        if(secondary.options.restart)secondary=makeSecondary(secondary.data,secondarySettings(),0);
        else secondary.origin-=priorInputTime;
      }
      if(recording)playback.origin=playback.restart?0:playback.origin-priorInputTime;
      if(!recording||playback.restart||labSource!=='recording')makeEegFollower(0);
      if(!recording||playback.restart||heartTimeline!==recording.heart)makeHeartFollower(0);
    }
    // The downbeat scheduler owns the opening draw as well as later ones.
    due=ctx.currentTime+.035;
    if(!take&&!preview){phrase.beginPass();if(testLog)heard=phrase.complete.flatMap(o=>o.events);}
    running=true;sync();schedule();timer=setInterval(schedule,22);screen();
    $('play').textContent='■ Stop';press($('play'),true);
    msg(take?take.name:preview?'Pad · bars 4–6':(G.palettes[project.palette]?.name||'Afterimage')+' · live');
  }catch(err){stop();msg('Playback unavailable · '+err.message);}
}

function freeze(){
  if(replay||preview)return;
  if(running)acceptHeard();
  const events=captureEvents();
  if(!events.length)return;
  // The shelf stops growing after 16. Continue numbering replacements.
  const number=takes.reduce((max,t)=>Math.max(max,Number(/^Take (\d{1,9}) ·/.exec(t.name)?.[1]||0)),takes.length)+1;
  const take={name:M.takeName(number,events),events:structuredClone(events)};
  return storeFrozenTake(take);
}
