'use strict';
// Compare only resolved events. Both renders begin with fresh synth state.
// The renditions and their level measurements never enter a project or take.
const DeskCompare=(()=>{
  const rate=48000;
  const targets=['cutoff','reverb','pan','warmth'];

  function timeline(events,limit=Infinity){
    const edges=[0];
    for(const e of events){
      const next=edges.at(-1)+e.time;
      if(!Number.isFinite(next)||e.time<=0)throw Error('Invalid step duration.');
      edges.push(Math.min(next,limit));
      if(next>=limit)break;
    }
    return {events,edges,duration:edges.at(-1)};
  }

  // Align step and fractional progress, even across a change of swing or BPM.
  // Never pitch-shift or time-stretch a recorded performance.
  function equivalentOffset(from,to,seconds){
    const t=seconds%from.duration;
    let i=0;
    while(i+1<from.edges.length-1 && from.edges[i+1]<=t)i++;
    const f=(t-from.edges[i])/(from.edges[i+1]-from.edges[i]);
    return to.edges[i]+f*(to.edges[i+1]-to.edges[i]);
  }

  // BS.1770 K-weighting at 48 kHz: shelf, then high pass. Integrate stereo
  // energy in 400 ms windows with 75% overlap and absolute/relative gates.
  // For a fragment shorter than a window, measure the available samples.
  function workBudget(active){
    let start=performance.now();
    return ()=>{
      if(performance.now()-start<10)return;
      return new Promise(resolve=>setTimeout(resolve,0)).then(()=>{
        if(!active())throw Error('Comparison cancelled.');
        start=performance.now();
      });
    };
  }
  async function loudness(buffer,check){
    const hop=4800, sums=new Float64Array(Math.ceil(buffer.length/hop));
    for(let c=0;c<buffer.numberOfChannels;c++){
      const samples=buffer.getChannelData(c);
      let x1=0,x2=0,y1=0,y2=0,z1=0,z2=0;
      for(let i=0;i<samples.length;i++){
        if((i&65535)===0){
          const pause=check();
          if(pause)await pause;
        }
        const x=samples[i];
        const y=1.53512485958697*x-2.69169618940638*x1+1.19839281085285*x2+1.69065929318241*y1-.73248077421585*y2;
        const z=y-2*y1+y2+1.99004745483398*z1-.99007225036621*z2;
        x2=x1;x1=x;y2=y1;y1=y;z2=z1;z1=z;
        sums[Math.floor(i/hop)]+=z*z;
      }
    }
    const blocks=[];
    if(buffer.length<4*hop)blocks.push(sums.reduce((a,b)=>a+b,0)/buffer.length);
    for(let i=0;(i+4)*hop<=buffer.length;i++)blocks.push((sums[i]+sums[i+1]+sums[i+2]+sums[i+3])/(4*hop));
    const mean=min=>{
      const kept=blocks.filter(x=>x>min);
      return kept.length?kept.reduce((a,b)=>a+b,0)/kept.length:0;
    };
    const floor=10**((-70+.691)/10);
    return mean(Math.max(floor,mean(floor)/10));
  }
  async function match(a,b,active=()=>true){
    const check=workBudget(active);
    const x=await loudness(a,check), y=await loudness(b,check);
    if(!x||!y)throw Error('One side is silent. Choose two audible passages.');
    const target=Math.min(x,y);
    return [Math.sqrt(target/x),Math.sqrt(target/y)];
  }

  function mappedRoutes(routes,target){
    if(!targets.includes(target))throw Error('Choose an EEG destination.');
    const other=routes.filter(c=>c.source!=='eeg');
    return [...other,{source:'eeg',target,depth:.8,shaper:'direct',bypass:false}];
  }
  async function mappingPair(p,source,channel,start,end,targetA,targetB,active,reader,engine,extra=null){
    if(!source?.eeg)throw Error('Open a recording with EEG to compare mappings.');
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>source.durationSec)
      throw Error('Choose an interval inside this recording.');
    if(end-start>60)throw Error('Choose up to 60 seconds for comparison.');
    // Warm up on the same bounded pre-roll, including when the selection is
    // far into a long file. Compute each input frame once, shared by A and B.
    const before=Math.min(start,16);
    const opts={channel,startSec:start-before,loop:false};
    const eeg=reader.follow(source,opts);
    const heart=source.heart?reader.followHeart(source,opts):null;
    const tracks=[targetA,targetB].map(target=>{
      const song=structuredClone(p);
      song.routes=mappedRoutes(song.routes,target);
      song.bypass=false;
      return {song,state:engine.createState(song),events:[]};
    });
    let usable=false;
    const check=workBudget(active);
    for(let sec=0;sec<before;sec+=.25){
      eeg.advanceTo(sec);heart?.advanceTo(sec);
      const pause=check();
      if(pause)await pause;
      if(!active())return;
    }
    while(tracks[0].state.transport.elapsedSec<end-start-1e-9){
      const t=before+tracks[0].state.transport.elapsedSec;
      const f=eeg.advanceTo(t), h=heart?.advanceTo(t);
      const signals={...extra?.read(t-before),arousal:f?.arousal,arousalOk:f?.arousalOk===true,eeg:f?.control??.5,eegOk:f?.quality==='usable',heart:h?.lift??0,heartOk:!!h};
      if(signals.eegOk)usable=true;
      for(const track of tracks){
        const {event}=engine.performStep(track.state,track.song,{signals:()=>signals});
        track.events.push(event);
      }
      const pause=check();
      if(pause)await pause;
      if(!active())return;
    }
    if(!usable)throw Error('No usable EEG in this interval. Try another channel or allow four seconds of good contact.');
    return tracks.map(track=>timeline(track.events,end-start));
  }

  return {rate,timeline,equivalentOffset,match,mappingPair,mappedRoutes,workBudget};
})();
if(typeof module!=='undefined')module.exports=DeskCompare;

let comparisonRun=null;
function setComparisonVolume(level){
  if(comparisonRun?.master)comparisonRun.master.gain.setTargetAtTime(level,ctx.currentTime,.015);
}
function reportComparison(run,state,message){
  comparisonChanged({state,mode:run.mode,side:run.side,durationSec:run.tracks?.[run.side]?.duration??0,message});
}
function stopComparison(){
  const run=comparisonRun;
  if(!run)return;
  comparisonRun=null;
  if(run.master){
    const t=ctx.currentTime;
    run.master.gain.cancelScheduledValues(t);
    run.master.gain.setTargetAtTime(0,t,.002);
    for(const source of run.sources)source.stop(t+.012);
    setTimeout(()=>run.master.disconnect(),40);
  }
  reportComparison(run,'idle','Comparison stopped.');
}
function switchComparison(side,seek=null){
  const run=comparisonRun;
  if(!run?.master||!['A','B'].includes(side)||(run.current&&side===run.side&&seek===null))return;
  const old=run.current, track=run.tracks[side];
  const when=ctx.currentTime+.005;
  let offset=0;
  if(old){
    offset=seek===null?DeskCompare.equivalentOffset(run.tracks[run.side],track,old.offset+when-old.when):Math.max(0,Math.min(seek,track.duration-.001));
    old.gain.gain.cancelScheduledValues(when);
    old.gain.gain.setTargetAtTime(0,when,.0015);
    old.source.stop(when+.010);
  }
  const source=ctx.createBufferSource(),gain=ctx.createGain();
  source.buffer=track.buffer;source.loop=true;source.loopEnd=track.duration;
  gain.gain.setValueAtTime(0,when);
  gain.gain.linearRampToValueAtTime(track.scale,when+.005);
  source.connect(gain).connect(run.master);
  run.sources.add(source);
  source.onended=()=>{
    source.disconnect();gain.disconnect();
    run.sources.delete(source);
  };
  source.start(when,offset);
  run.current={source,gain,when,offset};run.side=side;
  reportComparison(run,'playing','Playing '+side+' · loudness matched');
}

async function startComparison(mode,plan){
  stopAb();stop();
  for(const id of ['before','after'])$(id).pause();
  const run=comparisonRun={mode,side:'A',sources:new Set()};
  const active=()=>comparisonRun===run;
  try{
    reportComparison(run,'rendering','Preparing both sides…');
    ctx??=new AudioContext();
    await ctx.resume();
    if(!active())return;
    if(document.hidden)throw Error('Open this tab to compare.');
    const pair=await plan(active);
    if(!active())return;
    const render=async track=>{
      if(!(track.duration>0&&track.duration<=60))throw Error('Choose up to 60 seconds for comparison.');
      const offline=new OfflineAudioContext(2,Math.ceil(track.duration*DeskCompare.rate),DeskCompare.rate);
      const synth=new GrooveSound(offline,1);
      const check=DeskCompare.workBudget(active);
      for(let i=0;i<track.edges.length-1;i++){
        synth.play(track.events[i],track.edges[i]);
        const pause=check();
        if(pause)await pause;
      }
      track.buffer=await offline.startRendering();
    };
    // Keep long Web Audio graphs out of memory while rendering the other side.
    if(pair.every(track=>track.duration<=16))await Promise.all(pair.map(render));
    else for(const track of pair){
      if(!active())return;
      reportComparison(run,'rendering','Rendering '+(track===pair[0]?'A':'B')+'…');
      await render(track);
    }
    if(!active())return;
    [pair[0].scale,pair[1].scale]=await DeskCompare.match(pair[0].buffer,pair[1].buffer,active);
    if(!active())return;
    run.tracks={A:pair[0],B:pair[1]};
    run.master=ctx.createGain();
    run.master.gain.value=project.volume;
    run.master.connect(ctx.destination);
    switchComparison('A');
  }catch(err){
    if(!active())return;
    stopComparison();
    reportComparison(run,'error',err.message);
  }
}
function compareTakes(takeA,takeB){
  return startComparison('takes',()=>{
    if(!takeA||!takeB)throw Error('Choose two frozen takes.');
    const count=Math.min(takeA.events.length,takeB.events.length);
    return [takeA,takeB].map(take=>{
      M.assertValidTake(take,G.chords);
      return DeskCompare.timeline(take.events.slice(0,count));
    });
  });
}
function compareMappings(startSec,endSec,mappingA,mappingB){
  return startComparison('mappings',active=>
    DeskCompare.mappingPair(project,recording,eegChannel(),startSec,endSec,mappingA,mappingB,active,MuseRecording,Perform,
      secondary?makeSecondary(secondary.data,secondarySettings(),0):null));
}
