'use strict';
// Warmth uses one fixed oversampled atan curve. The drive is an AudioParam
// before it and the level compensation another after it, so a change is
// scheduled at its own audio time instead of rewriting the curve early.
// At 0% a second shaper with an identity curve and the same oversampling takes
// over: linear, level-matched and with identical latency.
const MODULATION_SLEW = 0.018; // AudioParam time constant in seconds.
const WARMTH_MAX_DRIVE = 2.4;
const ONE_GAINS = Object.freeze([1, 1, 1, 1, 1, 1, 1]);
const warmthDrive = w => 1 + Math.max(0, Math.min(1, w)) * 1.4;
// One note's voice (voices.js). Knobs act as ratios and offsets from the base's
// defaults, so a default voice builds exactly the audio graph it always did.
const voiceOf=(role,spec)=>Voices.resolve(role,spec);
// A note's tail moves by the release knob's offset; at the default it ends where it always did.
const noteEnd=(duration,v)=>v.releaseDelta===0?duration:Math.max(Math.min(duration,v.attack)+.02,duration+v.releaseDelta);
// Plain waves come from the registry (Voices.isPlain): id → oscillator type.
const OSC_TYPE=Voices.PLAIN_OSCILLATORS;
function depthAtTime(control,t){
  return control.target+(control.from-control.target)*Math.exp(-(t-control.t)/MODULATION_SLEW);
}
class GrooveSound extends LegacyGrooveSound {
  constructor(ctx,volume) {
    super(ctx,volume);
    // Reroute bus through preTrim -> 4x atan WaveShaper -> makeUp -> master limiter -> output.
    try { this.bus.disconnect(this.output); } catch {}
    try { this.delay.disconnect(); this.feedback.disconnect(); } catch {}

    this.preTrim=ctx.createGain();
    this.preTrim.gain.value=.35;
    const curve=(n,f)=>Float32Array.from({length:n},(_,i)=>f(i/(n-1)*2-1));
    this.shaper=ctx.createWaveShaper();
    this.shaper.oversample='4x';
    this.shaper.curve=curve(4097,v=>Math.atan(v*WARMTH_MAX_DRIVE));
    this.driveIn=ctx.createGain();
    this.driveOut=ctx.createGain();
    this.satMix=ctx.createGain();
    this.cleanIn=ctx.createGain();this.cleanIn.gain.value=.25;
    this.cleanShaper=ctx.createWaveShaper();
    this.cleanShaper.oversample='4x';
    this.cleanShaper.curve=curve(4097,v=>v);
    this.cleanOut=ctx.createGain();this.cleanOut.gain.value=4/Math.atan(1);
    this.cleanMix=ctx.createGain();
    this.makeUp=ctx.createGain();
    this.makeUp.gain.value=(1/.35)*.88;
    this.preTrim.connect(this.driveIn).connect(this.shaper).connect(this.driveOut).connect(this.satMix).connect(this.makeUp);
    this.preTrim.connect(this.cleanIn).connect(this.cleanShaper).connect(this.cleanOut).connect(this.cleanMix).connect(this.makeUp);
    this.warmth=null;   // the first event sets Warmth outright at its own time

    this.limiter=ctx.createDynamicsCompressor();
    this.limiter.threshold.value=-6;
    this.limiter.knee.value=6;
    this.limiter.ratio.value=12;
    this.limiter.attack.value=.002;
    this.limiter.release.value=.08;

    this.bus.connect(this.preTrim);
    this.makeUp.connect(this.limiter).connect(this.output);

    // Procedural stereo reverb bus (deterministic seeded IR, 14ms pre-delay ramp, band-limited return)
    this.reverbIn=ctx.createGain();
    this.reverbHp=ctx.createBiquadFilter();
    this.reverbHp.type='highpass';
    this.reverbHp.frequency.value=180;
    this.reverbLp=ctx.createBiquadFilter();
    this.reverbLp.type='lowpass';
    this.reverbLp.frequency.value=4600;
    this.convolver=ctx.createConvolver();
    this.convolver.buffer=this.buildImpulse(2.2,2.6);
    this.reverbReturn=ctx.createGain();
    this.reverbReturn.gain.value=.24;
    this.reverbIn.connect(this.reverbHp).connect(this.reverbLp).connect(this.convolver).connect(this.reverbReturn).connect(this.bus);

    // Dedicated lush stereo-chorus + HPF + kick-ducked Pad Bus
    this.padIn=ctx.createGain();
    this.padHp=ctx.createBiquadFilter();
    this.padHp.type='highpass';
    this.padHp.frequency.value=175;
    this.padDuck=ctx.createGain();
    this.padDuck.gain.value=1.0;
    this.padDry=ctx.createGain();
    this.padDry.gain.value=.72;
    this.padRevSend=ctx.createGain();
    this.padRevSend.gain.value=.60;

    this.padChorusLfo=ctx.createOscillator();
    this.padChorusLfo.type='sine';
    this.padChorusLfo.frequency.value=.42;
    this.padLfoPos=ctx.createGain();this.padLfoPos.gain.value=.0045;
    this.padLfoNeg=ctx.createGain();this.padLfoNeg.gain.value=-.0045;
    this.padDelayL=ctx.createDelay(.1);this.padDelayL.delayTime.value=.022;
    this.padDelayR=ctx.createDelay(.1);this.padDelayR.delayTime.value=.028;
    this.padPanL=ctx.createStereoPanner();this.padPanL.pan.value=-.75;
    this.padPanR=ctx.createStereoPanner();this.padPanR.pan.value=.75;
    this.padGainL=ctx.createGain();this.padGainL.gain.value=.42;
    this.padGainR=ctx.createGain();this.padGainR.gain.value=.42;

    this.padChorusLfo.connect(this.padLfoPos).connect(this.padDelayL.delayTime);
    this.padChorusLfo.connect(this.padLfoNeg).connect(this.padDelayR.delayTime);
    this.padChorusLfo.start(ctx.currentTime);

    this.padIn.connect(this.padHp);
    this.padHp.connect(this.padDry).connect(this.padDuck);
    this.padHp.connect(this.padDelayL).connect(this.padGainL).connect(this.padPanL).connect(this.padDuck);
    this.padHp.connect(this.padDelayR).connect(this.padGainR).connect(this.padPanR).connect(this.padDuck);
    this.padMix=ctx.createGain();
    this.padMix.gain.value=1.0;
    this.lastPadGain=1.0;
    this.padDuck.connect(this.padMix);
    this.padMix.connect(this.bus);
    this.padMix.connect(this.padRevSend).connect(this.reverbIn);

    this.padNotes=new Map();
    this.padRests=new Set();
    this.melodic=[[],[]];
    this.padKey=null;this.padVoice='warm';
    this.pulseFilter=ctx.createBiquadFilter();
    this.pulseFilter.frequency.value=1500;
    this.pulseFilter.Q.value=.86;
    this.pulsePan=ctx.createStereoPanner();
    this.pulsePan.pan.value=0;
    this.pulseReverbSend=ctx.createGain();
    this.pulseReverbSend.gain.value=.32;
    this.pulseFilter.connect(this.pulsePan);
    this.pulsePan.connect(this.bus);
    this.pulsePan.connect(this.pulseReverbSend).connect(this.reverbIn);

    const wave=partials=>ctx.createPeriodicWave(new Float32Array(partials.length),Float32Array.from(partials));
    this.reed=wave([0,1,.32,.49,.12,.23,.08,.12,.05,.06]);
    this.organWave=wave([0,1,.72,.55,.35,.18,.25,.08,.15]);
    this.bassWave=wave([0,1,.45,.24,.12,.06]);
    this.padWave=wave([0,1,.62,.34,.15,.15,.07,.06,.035]);
  }
  // Same transfer as the earlier per-setting curves, atan(drive·x)/atan(drive),
  // with drive steps of 5% as before, applied from audio time t.
  setWarmth(warmth,t,immediate=this.warmth===null) {
    const w=Math.round(Math.max(0,Math.min(1,warmth))*20)/20;
    if(w===this.warmth)return;
    const wasClean=this.warmth===0, clean=w===0;
    this.warmth=w;
    const drive=warmthDrive(w), set=(param,v)=>immediate?param.setValueAtTime(v,t):param.setTargetAtTime(v,t,MODULATION_SLEW);
    set(this.driveIn.gain,drive/WARMTH_MAX_DRIVE);
    set(this.driveOut.gain,1/Math.atan(drive));
    if(immediate||clean!==wasClean){
      set(this.satMix.gain,clean?0:1);
      set(this.cleanMix.gain,clean?1:0);
    }
  }
  buildImpulse(seconds,decay) {
    const sr=this.ctx.sampleRate, len=Math.floor(sr*seconds), pre=Math.floor(sr*.014);
    const buf=this.ctx.createBuffer(2,len,sr);
    let seed=0x5f3759df;
    const rand=()=>{seed^=seed<<13;seed>>>=0;seed^=seed>>>17;seed>>>=0;seed^=seed<<5;seed>>>=0;return seed/2147483648-1;};
    for(let ch=0;ch<2;ch++){
      const data=buf.getChannelData(ch);
      for(let i=0;i<len;i++){
        const fadeIn=i<pre?i/pre:1;
        const env=fadeIn*Math.pow(1-i/len,decay);
        data[i]=rand()*env;
      }
    }
    return buf;
  }
  duckPad(t,depth) {
    const target=Math.max(.12,1-depth);
    this.padDuck.gain.cancelScheduledValues(t);
    this.padDuck.gain.setTargetAtTime(target,t,.012);
    this.padDuck.gain.setTargetAtTime(1.0,t+.045,.14);
  }
  playPulse(t,midi,duration,amp,voice='reed',cutoff=1500) {
    const c=this.ctx, freq=440*2**((midi-69)/12), v=voiceOf('pulse',voice);
    amp*=v.trim;
    const end=noteEnd(duration,v), at=a=>a*v.attackScale, det=cents=>v.detuneScale===null?cents:cents*v.detuneScale;
    if(v.base==='pluck'){
      const filter=c.createBiquadFilter(), env=c.createGain();
      filter.type='lowpass';filter.Q.value=2.2;
      filter.frequency.setValueAtTime(Math.min(9000,Math.max(cutoff*2.2,freq*7)),t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(380,freq*1.4),t+Math.min(end,.18));
      env.gain.setValueAtTime(.00001,t);
      env.gain.linearRampToValueAtTime(amp*.95,t+at(.005));
      env.gain.exponentialRampToValueAtTime(amp*.38,t+end*.55);
      env.gain.exponentialRampToValueAtTime(.00001,t+end);
      const o1=c.createOscillator(), o2=c.createOscillator(), g1=c.createGain(), g2=c.createGain();
      o1.type='sawtooth';o2.type='square';
      o1.frequency.value=freq;o2.frequency.value=freq;
      o1.detune.value=-det(6);o2.detune.value=det(6);
      g1.gain.value=.58;g2.gain.value=.34;
      o1.connect(g1).connect(filter);o2.connect(g2).connect(filter);
      filter.connect(env).connect(this.pulseFilter);
      o1.start(t);o2.start(t);o1.stop(t+end+.002);o2.stop(t+end+.002);
      o1.onended=()=>[o1,o2,g1,g2,filter,env].forEach(n=>n.disconnect());
      return {gain:env.gain,oscs:[o1,o2],until:t+end,v,amp:amp*.95};
    }
    if(v.base==='bell'){
      const carriers=[], mod=c.createOscillator(), modGain=c.createGain(), env=c.createGain();
      // A detuned bell gets a second carrier on the same modulator.
      for(const cents of v.detune>0?[-v.detune,v.detune]:[0]){
        const carrier=c.createOscillator();carrier.type='sine';carrier.frequency.value=freq;
        if(cents)carrier.detune.value=cents;
        let out=carrier;
        if(cents){out=c.createGain();out.gain.value=.5;carrier.connect(out);carriers.push(out);}
        mod.connect(modGain);modGain.connect(carrier.frequency);
        out.connect(env);carriers.push(carrier);
      }
      mod.type='sine';mod.frequency.value=freq*2.002;
      modGain.gain.setValueAtTime(freq*2.2,t);
      modGain.gain.exponentialRampToValueAtTime(Math.max(12,freq*.15),t+Math.min(end,.22));
      const dur=Math.max(end,.28);
      env.gain.setValueAtTime(.00001,t);
      env.gain.linearRampToValueAtTime(amp*1.05,t+at(.004));
      env.gain.exponentialRampToValueAtTime(amp*.35,t+dur*.5);
      env.gain.exponentialRampToValueAtTime(.00001,t+dur);
      env.connect(this.pulseFilter);
      const oscs=carriers.filter(n=>n.stop);
      for(const o of oscs){o.start(t);o.stop(t+dur+.002);}
      mod.start(t);mod.stop(t+dur+.002);
      oscs[0].onended=()=>[...carriers,mod,modGain,env].forEach(n=>n.disconnect());
      return {gain:env.gain,oscs:[...oscs,mod],until:t+dur,v,amp:amp*1.05};
    }
    if(v.base==='organ'){
      const env=c.createGain();
      env.gain.setValueAtTime(.00001,t);
      env.gain.linearRampToValueAtTime(amp*.85,t+at(.018));
      env.gain.exponentialRampToValueAtTime(amp*.68,t+end*.72);
      env.gain.exponentialRampToValueAtTime(.00001,t+end);
      const o1=c.createOscillator(), o2=c.createOscillator(), g1=c.createGain(), g2=c.createGain();
      o1.setPeriodicWave(this.organWave);o2.setPeriodicWave(this.organWave);
      o1.frequency.value=freq;o2.frequency.value=freq;
      o1.detune.value=-det(5);o2.detune.value=det(5);
      g1.gain.value=.55;g2.gain.value=.55;
      o1.connect(g1).connect(env);o2.connect(g2).connect(env);
      env.connect(this.pulseFilter);
      o1.start(t);o2.start(t);o1.stop(t+end+.002);o2.stop(t+end+.002);
      o1.onended=()=>[o1,o2,g1,g2,env].forEach(n=>n.disconnect());
      return {gain:env.gain,oscs:[o1,o2],until:t+end,v,amp:amp*.85};
    }
    // Reed and the plain waves share the tone envelope.
    return this.tone(t,midi,duration,amp,false,null,v);
  }
  playBass(t,midi,duration,amp,accent=false,voice='authored') {
    const c=this.ctx, freq=440*2**((midi-69)/12), v=voiceOf('bass',voice);
    amp*=v.trim;
    const end=noteEnd(duration,v), r=v.brightRatio, plain=OSC_TYPE[v.base];
    const sub=c.createOscillator(), subGain=c.createGain();
    const filter=c.createBiquadFilter(), env=c.createGain();
    // The body: the authored partials, or a plain wave; a detune knob makes it a pair.
    const pair=v.detune>0?[-v.detune,v.detune]:[0];
    const bodies=pair.map(cents=>{
      const o=c.createOscillator();
      if(plain)o.type=plain;else o.setPeriodicWave(this.bassWave);
      o.frequency.value=freq;if(cents)o.detune.value=cents;
      if(pair.length===1){o.connect(filter);return [o];}
      const g=c.createGain();g.gain.value=.5;o.connect(g).connect(filter);return [o,g];
    }).flat();
    sub.type='sine';sub.frequency.value=freq;subGain.gain.value=.55;
    filter.type='lowpass';filter.Q.value=plain?v.Q:1.1;
    if(plain){
      filter.frequency.setValueAtTime(Math.min(16000,v.brightness*(accent?1.6:1)),t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(60,v.brightness/3),t+Math.min(end,.18));
    }else{
      filter.frequency.setValueAtTime((accent?1150:720)*r,t);
      filter.frequency.exponentialRampToValueAtTime(240*r,t+Math.min(end,.18));
    }
    env.gain.setValueAtTime(.00001,t);
    env.gain.linearRampToValueAtTime(amp,t+.01*v.attackScale);
    env.gain.exponentialRampToValueAtTime(amp*.55,t+end*.65);
    env.gain.exponentialRampToValueAtTime(.00001,t+end);
    sub.connect(subGain).connect(filter);
    filter.connect(env).connect(this.bus);
    const oscs=bodies.filter(n=>n.stop);
    for(const o of oscs){o.start(t);o.stop(t+end+.002);}
    sub.start(t);sub.stop(t+end+.002);
    oscs[0].onended=()=>[...bodies,sub,subGain,filter,env].forEach(n=>n.disconnect());
    return {gain:env.gain,oscs:[...oscs,sub],until:t+end,v,amp};
  }
  playKick(t,amp) {
    const c=this.ctx;
    const osc=c.createOscillator(), env=c.createGain();
    osc.type='sine';
    osc.frequency.setValueAtTime(132,t);
    osc.frequency.exponentialRampToValueAtTime(43,t+.075);
    env.gain.setValueAtTime(.00001,t);
    env.gain.linearRampToValueAtTime(amp,t+.004);
    env.gain.exponentialRampToValueAtTime(.00001,t+.29);
    osc.connect(env).connect(this.bus);
    osc.start(t);osc.stop(t+.295);
    osc.onended=()=>[osc,env].forEach(n=>n.disconnect());

    const click=c.createBufferSource(), hp=c.createBiquadFilter(), cg=c.createGain();
    click.buffer=this.noise;
    hp.type='highpass';hp.frequency.value=2800;
    cg.gain.setValueAtTime(amp*.28,t);
    cg.gain.exponentialRampToValueAtTime(.00001,t+.016);
    click.connect(hp).connect(cg).connect(this.bus);
    click.start(t);click.stop(t+.02);
    click.onended=()=>[click,hp,cg].forEach(n=>n.disconnect());
  }
  playSnareHit(t,accent,pan=0,revAmt=.38,gain=1) {
    const c=this.ctx;
    const bus=c.createGain(), panner=c.createStereoPanner();
    panner.pan.value=pan;
    bus.connect(panner).connect(this.bus);
    let revSend=null;
    if(revAmt>0){revSend=c.createGain();revSend.gain.value=revAmt;panner.connect(revSend).connect(this.reverbIn);}

    const s1=c.createOscillator(), s2=c.createOscillator(), sg=c.createGain();
    s1.type='triangle';s1.frequency.setValueAtTime(185,t);s1.frequency.exponentialRampToValueAtTime(130,t+.07);
    s2.type='sine';s2.frequency.value=330;
    sg.gain.setValueAtTime(.00001,t);sg.gain.linearRampToValueAtTime((accent?.19:.075)*gain,t+.003);
    sg.gain.exponentialRampToValueAtTime(.00001,t+.12);
    s1.connect(sg);s2.connect(sg);sg.connect(bus);
    s1.start(t);s2.start(t);s1.stop(t+.125);s2.stop(t+.125);

    const n=c.createBufferSource(), bp=c.createBiquadFilter(), ng=c.createGain();
    n.buffer=this.noise;bp.type='bandpass';bp.frequency.value=1950;bp.Q.value=.85;
    ng.gain.setValueAtTime(.00001,t);ng.gain.linearRampToValueAtTime((accent?.28:.12)*gain,t+.006);
    ng.gain.exponentialRampToValueAtTime(.00001,t+.175);
    n.connect(bp).connect(ng).connect(bus);
    n.start(t);n.stop(t+.185);
    n.onended=()=>[s1,s2,sg,n,bp,ng,bus,panner,revSend].forEach(node=>{if(node)node.disconnect();});
  }
  playHat(t,accent,gain=1) {
    const c=this.ctx, dur=accent?.125:.048, amp=(accent?.095:.05)*gain;
    const out=c.createGain(), panner=c.createStereoPanner(), rev=c.createGain();
    panner.pan.value=.22;rev.gain.value=.12;
    out.connect(panner).connect(this.bus);
    panner.connect(rev).connect(this.reverbIn);

    const n=c.createBufferSource(), hpN=c.createBiquadFilter(), ng=c.createGain();
    n.buffer=this.noise;hpN.type='highpass';hpN.frequency.value=6800;
    ng.gain.setValueAtTime(.00001,t);ng.gain.linearRampToValueAtTime(amp*.8,t+.003);
    ng.gain.exponentialRampToValueAtTime(.00001,t+dur);
    n.connect(hpN).connect(ng).connect(out);
    n.start(t);n.stop(t+dur+.005);

    const ratios=[1,1.34,1.89,2.45,3.01,3.55], base=950;
    const hpC=c.createBiquadFilter(), cg=c.createGain();
    hpC.type='highpass';hpC.frequency.value=5800;
    cg.gain.setValueAtTime(.00001,t);cg.gain.linearRampToValueAtTime(amp*.32,t+.002);
    cg.gain.exponentialRampToValueAtTime(.00001,t+dur*.85);
    const oscs=ratios.map(r=>{
      const o=c.createOscillator();o.type='square';o.frequency.value=base*r;
      o.connect(hpC);o.start(t);o.stop(t+dur+.005);return o;
    });
    hpC.connect(cg).connect(out);
    n.onended=()=>[...oscs,n,hpN,ng,hpC,cg,out,panner,rev].forEach(node=>node.disconnect());
  }
  playTripletPerc(t,accent,gain=1) {
    const c=this.ctx, dur=accent?.068:.036, amp=(accent?.085:.042)*gain;
    const out=c.createGain(), panner=c.createStereoPanner(), rev=c.createGain();
    panner.pan.value=-.24;rev.gain.value=.16;
    out.connect(panner).connect(this.bus);
    panner.connect(rev).connect(this.reverbIn);

    // Bandpass shaker grain
    const n=c.createBufferSource(), bp=c.createBiquadFilter(), ng=c.createGain();
    n.buffer=this.noise;bp.type='bandpass';bp.frequency.value=3600;bp.Q.value=1.4;
    ng.gain.setValueAtTime(.00001,t);ng.gain.linearRampToValueAtTime(amp,t+.004);
    ng.gain.exponentialRampToValueAtTime(.00001,t+dur);
    n.connect(bp).connect(ng).connect(out);
    n.start(t);n.stop(t+dur+.005);

    // Crisp woody rim/clave pop on accent
    let rim=null, rg=null;
    if(accent){
      rim=c.createOscillator();rg=c.createGain();
      rim.type='triangle';
      rim.frequency.setValueAtTime(780,t);
      rim.frequency.exponentialRampToValueAtTime(520,t+.022);
      rg.gain.setValueAtTime(.00001,t);rg.gain.linearRampToValueAtTime(amp*.95,t+.002);
      rg.gain.exponentialRampToValueAtTime(.00001,t+.035);
      rim.connect(rg).connect(out);
      rim.start(t);rim.stop(t+.04);
    }
    n.onended=()=>[n,bp,ng,rim,rg,out,panner,rev].forEach(node=>{if(node)node.disconnect();});
  }
  // Reed and the plain waves (v given), or the legacy tone. A detuned voice plays a pair at ±detune.
  tone(t,midi,duration,amp,isBass=false,dest=null,v=null) {
    const c=this.ctx, env=c.createGain(), plain=v&&OSC_TYPE[v.base];
    const end=v?noteEnd(duration,v):duration;
    const cents=v&&v.detune>0?[-v.detune,v.detune]:[0];
    const nodes=cents.map(d=>{
      const osc=c.createOscillator();
      if(plain)osc.type=plain;else osc.setPeriodicWave(isBass?this.bassWave:this.reed);
      osc.frequency.value=440*2**((midi-69)/12);
      if(d)osc.detune.value=d;
      if(cents.length===1){osc.connect(env);return [osc];}
      const g=c.createGain();g.gain.value=.5;osc.connect(g).connect(env);return [osc,g];
    }).flat();
    const attack=Math.min(duration*.15,v?(plain?v.attack:.007*v.attackScale):isBass?.012:.007);
    env.gain.setValueAtTime(.00001,t);
    env.gain.linearRampToValueAtTime(amp,t+attack);
    env.gain.exponentialRampToValueAtTime(amp*(plain?v.sustain:.52),t+end*.65);
    env.gain.exponentialRampToValueAtTime(.00001,t+end);
    env.connect(dest||(isBass?this.bus:this.pulseFilter));
    const oscs=nodes.filter(n=>n.stop);
    for(const o of oscs){o.start(t);o.stop(t+end+.001);}
    oscs[0].onended=()=>[...nodes,env].forEach(n=>n.disconnect());
    return {gain:env.gain,oscs,until:t+end,v,amp,slack:.001};
  }
  // An echo repeat keeps the voice of the note it repeats, knobs included.
  scheduleEchoTap(t,midi,duration,amp,panVal,voice='reed') {
    const c=this.ctx, freq=440*2**((midi-69)/12), v=voiceOf('pulse',voice), r=v.brightRatio;
    amp*=v.trim;
    const end=noteEnd(duration,v), plain=OSC_TYPE[v.base];
    const env=c.createGain(), filter=c.createBiquadFilter(), pan=c.createStereoPanner(), rev=c.createGain();
    filter.type='lowpass';
    filter.Q.value=v.base==='pluck'?1.5:.7;
    if(v.base==='pluck'){
      filter.frequency.setValueAtTime(Math.min(4200,freq*5)*r,t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(420,freq*1.3)*r,t+Math.min(end,.16));
    } else {
      filter.frequency.value=(plain?v.defaults.brightness:1850)*r;
    }
    pan.pan.value=panVal;
    rev.gain.value=.28;
    const attack=Math.min(duration*.15,v.attackScale===1?.008:v.attack);
    env.gain.setValueAtTime(.00001,t);
    env.gain.linearRampToValueAtTime(amp,t+attack);
    env.gain.exponentialRampToValueAtTime(amp*.52,t+end*.65);
    env.gain.exponentialRampToValueAtTime(.00001,t+end);
    filter.connect(env).connect(pan);
    pan.connect(this.bus);
    pan.connect(rev).connect(this.reverbIn);

    if(v.base==='pluck'){
      const o1=c.createOscillator(), o2=c.createOscillator(), g1=c.createGain(), g2=c.createGain();
      o1.type='sawtooth';o2.type='square';
      o1.frequency.value=freq;o2.frequency.value=freq;
      o1.detune.value=-6*v.detuneScale;o2.detune.value=6*v.detuneScale;
      g1.gain.value=.58;g2.gain.value=.34;
      o1.connect(g1).connect(filter);o2.connect(g2).connect(filter);
      o1.start(t);o2.start(t);o1.stop(t+end+.002);o2.stop(t+end+.002);
      o1.onended=()=>[o1,o2,g1,g2,filter,env,pan,rev].forEach(n=>n.disconnect());
      return;
    }
    const osc=c.createOscillator();
    if(plain)osc.type=plain;
    else if(v.base==='bell')osc.type='sine';
    else if(v.base==='organ')osc.setPeriodicWave(this.organWave);
    else osc.setPeriodicWave(this.reed);
    osc.frequency.value=freq;
    osc.connect(filter);
    osc.start(t);osc.stop(t+end+.001);
    osc.onended=()=>[osc,filter,env,pan,rev].forEach(n=>n.disconnect());
  }
  startPad(t,midi,voice='warm') {
    const c=this.ctx, env=c.createGain(), filter=c.createBiquadFilter(), v=voiceOf('pad',voice);
    const drift=c.createOscillator(), amount=c.createGain();
    const freq=440*2**((midi-69)/12), r=v.brightRatio, style=v.base, plain=OSC_TYPE[style];
    const det=cents=>cents*v.detuneScale;

    filter.type='lowpass';
    let bloom;
    if(plain){
      filter.Q.value=v.Q;
      filter.frequency.setValueAtTime(v.brightness*.26,t);
      filter.frequency.linearRampToValueAtTime(v.brightness,t+1.4);
      amount.gain.value=310*r;bloom=v.brightness*1.05;
    }else if(style==='brass'){
      filter.Q.value=1.5;
      filter.frequency.setValueAtTime(360*r,t);
      filter.frequency.linearRampToValueAtTime(2600*r,t+1.1);
      filter.frequency.exponentialRampToValueAtTime(1350*r,t+3.8);
      amount.gain.value=260*r;bloom=2450*r;
    }else if(style==='shimmer'){
      filter.Q.value=.65;
      filter.frequency.setValueAtTime(1400*r,t);
      filter.frequency.linearRampToValueAtTime(2200*r,t+1.5);
      amount.gain.value=320*r;bloom=2350*r;
    }else{
      filter.Q.value=.9;
      filter.frequency.setValueAtTime(480*r,t);
      filter.frequency.linearRampToValueAtTime(1850*r,t+1.4);
      amount.gain.value=310*r;bloom=1950*r;
    }
    drift.frequency.value=.07+(midi%5)*.011;
    drift.connect(amount).connect(filter.frequency);

    const spread=c.createStereoPanner();
    spread.pan.value=((midi%7)-3)*.16;
    filter.connect(env).connect(spread).connect(this.padIn);

    // The swell: peak at 0.58 s and settle by 1.05 s, both stretched by the attack knob.
    const peakT=.58*v.attackScale, settleT=v.attackScale===1?1.05:peakT+.47;
    const peak=(style==='brass'?.060:.064)*v.trim, sustain=(style==='brass'?.050:.056)*v.trim;
    env.gain.setValueAtTime(0,t);
    env.gain.linearRampToValueAtTime(peak,t+peakT);
    env.gain.linearRampToValueAtTime(sustain,t+settleT);

    const layers=[];
    const oscs=[];
    const addOsc=(typeOrWave,detuneCents,gainVal,panVal,mult=1)=>{
      const osc=c.createOscillator();
      if(typeof typeOrWave==='string')osc.type=typeOrWave;
      else osc.setPeriodicWave(typeOrWave);
      osc.frequency.value=freq*mult;
      osc.detune.value=detuneCents;
      const width=c.createStereoPanner(), balance=c.createGain();
      width.pan.value=panVal;balance.gain.value=gainVal;
      osc.connect(balance).connect(width).connect(filter);
      layers.push(width,balance);osc.start(t);oscs.push(osc);
    };
    if(plain){
      addOsc(plain,-v.detune,.6,-.65,1);
      addOsc(plain,v.detune,.6,.65,1);
    }else if(style==='brass'){
      addOsc('sawtooth',det(-7),.56,-.62,1);
      addOsc('sawtooth',det(7),.56,.62,1);
    }else if(style==='shimmer'){
      addOsc(this.padWave,det(-6),.82,-.65,1);
      addOsc(this.padWave,det(6),.74,.65,1);
      addOsc('sine',det(2),.24,0,2);
    }else{
      addOsc('sawtooth',det(-8),.48,-.65,1);
      addOsc('triangle',det(9),.72,.65,1);
    }

    drift.start(t);
    this.padNotes.set(midi,{start:t,style,peak,sustain,peakT,settleT,release:v.release,bloom,env,oscs,layers,drift,amount,filter,spread});
  }
  // A pad note releases with its own voice's release unless told otherwise.
  endPad(t,midi,release) {
    const v=this.padNotes.get(midi);
    if(!v)return;
    release??=v.release;
    if(v.env.gain.cancelAndHoldAtTime)v.env.gain.cancelAndHoldAtTime(t);
    else {
      const age=Math.max(0,t-v.start);
      const value=age<v.peakT?v.peak*age/v.peakT:age<v.settleT?v.peak-(v.peak-v.sustain)*(age-v.peakT)/(v.settleT-v.peakT):v.sustain;
      v.env.gain.cancelScheduledValues(t);
      v.env.gain.linearRampToValueAtTime(value,t);
    }
    v.env.gain.linearRampToValueAtTime(0,t+release);
    [...v.oscs,v.drift].forEach(osc=>osc.stop(t+release+.002));
    v.drift.onended=()=>[...v.oscs,...v.layers,v.drift,v.amount,v.env,v.filter,v.spread].forEach(n=>n.disconnect());
    this.padNotes.delete(midi);
  }
  releasePad(t,release) { for(const midi of [...this.padNotes.keys()])this.endPad(t,midi,release); }
  // An authored voice keeps its original envelope. A tick override has a
  // sustain plateau, so changing tempo can still move its release. Repeated
  // stop() calls replace an oscillator's scheduled stop in Web Audio.
  scheduleGate(n,t,until){
    n.until=until;
    const duration=until-t, gain=n.gain;
    if(t===n.start){
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(.00001,t);
      gain.linearRampToValueAtTime(n.amp,t+Math.min(n.v.attack,duration*.2));
      gain.exponentialRampToValueAtTime(n.amp*n.v.sustain,t+Math.min(.12,duration*.45));
    }else{
      if(gain.cancelAndHoldAtTime)gain.cancelAndHoldAtTime(t);
      else gain.cancelScheduledValues(t);
      gain.linearRampToValueAtTime(n.amp*n.v.sustain,t+Math.min(.008,duration*.25));
    }
    gain.setValueAtTime(n.amp*n.v.sustain,until-Math.min(duration*.35,n.v.release));
    gain.exponentialRampToValueAtTime(.00001,until);
    for(const osc of n.oscs)osc.stop(until+(n.slack??.002));
  }
  cutNote(n,t){
    const fade=Math.max(n.start,t-.005);
    if(n.gain.cancelAndHoldAtTime)n.gain.cancelAndHoldAtTime(fade);
    else {
      n.gain.cancelScheduledValues(fade);
      n.gain.setTargetAtTime(0,fade,.001);
    }
    if(t>fade)n.gain.linearRampToValueAtTime(0,t);
    for(const osc of n.oscs)osc.stop(t);
  }
  trackNote(lane,n,t,ticks,bpm){
    const active=this.melodic[lane];
    for(let i=active.length-1;i>=0;i--){
      const old=active[i];
      // Preserve overlapping tails in old takes and untouched authored music.
      if(old.until>t&&!old.bpm&&!ticks)continue;
      if(old.until>t)this.cutNote(old,t);
      active.splice(i,1);
    }
    n.start=t;
    if(ticks){
      n.bpm=bpm;
      this.scheduleGate(n,t,t+ticks*60/(96*bpm));
    }
    active.push(n);
  }
  // Musical time left at a tempo change is unchanged. Rescale only the
  // unplayed portion, never the elapsed audio or the onset's swing.
  updateHolds(e,t){
    for(const active of this.melodic){
      for(let i=active.length-1;i>=0;i--){
        const n=active[i];
        if(n.until<=t||e.resetLengths){
          if(n.until>t)this.cutNote(n,t);
          active.splice(i,1);
        }else if(n.bpm&&Number.isFinite(e.bpm)&&e.bpm>0&&e.bpm!==n.bpm){
          this.scheduleGate(n,t,t+(n.until-t)*n.bpm/e.bpm);
          n.bpm=e.bpm;
        }
      }
    }
    if(e.resetLengths)this.releasePad(t,.006);
    if(e.i===0||e.resetLengths||e.lengths?.[2])this.padRests.clear();
  }
  play(e,t) {
    this.updateHolds(e,t);
    const [pulse,bass,pad,kick,snare,hat]=e.level;
    const g=e.gains||ONE_GAINS;
    if(g[2]!==this.lastPadGain){this.lastPadGain=g[2];this.padMix.gain.setTargetAtTime(g[2],t,.03);}
    // A new pad voice waits for the next chord entrance (a downbeat or a changed
    // chord), so the sounding chord finishes with the voice it started with.
    const padVoice=e.voices?.pad||'warm', padKey=JSON.stringify(padVoice);
    const desired=pad?(this.padRests.size?e.pad.filter(m=>!this.padRests.has(m)):e.pad):[];
    if(padKey!==this.padKey){
      if(!this.padNotes.size||e.i===0||!desired.length||desired.some(m=>!this.padNotes.has(m))){
        this.releasePad(t,pad?undefined:.055);
        this.padKey=padKey;this.padVoice=padVoice;
      }
    }
    for(const midi of [...this.padNotes.keys()])if(!desired.includes(midi))this.endPad(t,midi,pad?undefined:.055);
    for(const midi of desired)if(!this.padNotes.has(midi))this.startPad(t,midi,this.padVoice);
    if(e.padBloom){
      for(const v of this.padNotes.values()){
        if(v.start < t - .01){
          v.filter.frequency.setTargetAtTime(v.bloom,t,.28);
        }
      }
    }
    // Each pad tone keeps its own tick count across a chord change.
    // The chord intersection above retires non-common tones immediately.
    // A completed gate leaves a rest until a new bar or explicit onset.
    for(const [midi,n] of this.padNotes){
      if(e.lengths?.[2])n.remaining=e.lengths[2];
      if(n.remaining===undefined)continue;
      const bpm=e.bpm||n.bpm;
      n.bpm=bpm;
      const seconds=n.remaining*60/(96*bpm);
      if(seconds<=e.time+1e-9){
        this.endPad(t+seconds,midi);
        this.padRests.add(midi);
      }else n.remaining-=e.time*bpm*96/60;
    }
    if(typeof e.warmth==='number')this.setWarmth(e.warmth,t);
    if(typeof e.reverb==='number'){
      // Keep the authored startup ramp until the first change of target.
      if(this.lastSpace!==undefined && e.reverb!==this.lastSpace)this.spaceSlew=MODULATION_SLEW;
      this.reverbReturn.gain.setTargetAtTime(e.reverb,t,this.spaceSlew??.03);
      this.lastSpace=e.reverb;
    }
    // The lead voice's Brightness knob sets the centre the Brightness modulation moves around.
    const pulseVoice=e.voices?.pulse||'reed', lead=voiceOf('pulse',pulseVoice);
    const cutoff=lead.brightRatio===1?e.cutoff:Math.max(60,Math.min(16000,e.cutoff*lead.brightRatio));
    this.pulseFilter.frequency.setTargetAtTime(cutoff,t,MODULATION_SLEW);
    this.pulsePan.pan.setTargetAtTime(e.pan,t,MODULATION_SLEW);
    if(pulse){
      const compensation=(1500/e.cutoff)**.12;
      const baseAmp=(pulse===2?.145:.088)*compensation*g[0];
      const dur=e.time*e.gate;
      const note=this.playPulse(t,e.pulse,dur,baseAmp,pulseVoice,cutoff);
      this.trackNote(0,note,t,e.lengths?.[0],e.bpm);
      if(e.echoSend && (e.echoMode==='centre' || e.echoMode==='pingpong')){
        const delay=e.echoDelay || (e.time*3);
        const ping=e.echoMode==='pingpong';
        this.scheduleEchoTap(t+delay,e.pulse,dur,baseAmp*.38,ping?-.72:0,pulseVoice);
        this.scheduleEchoTap(t+delay*2,e.pulse,dur,baseAmp*.19,ping?.72:0,pulseVoice);
      }
    }
    if(bass){
      const note=this.playBass(t,e.bass,e.time*e.bassGate,(bass===2?.32:.235)*g[1],bass===2,e.voices?.bass||'authored');
      this.trackNote(1,note,t,e.lengths?.[1],e.bpm);
    }
    // Free notes (C5): the part's voice at the note's own onset and length,
    // velocity 127 at the accent level, bar volume of the bar they start in, no echo.
    if(Array.isArray(e.free))for(const n of e.free.slice().sort((a,b)=>a.offset-b.offset)){
      const scale=n.velocity/127;
      const at=t+n.offset;
      const note=n.lane===0
        ?this.playPulse(at,n.midi,n.duration,.145*(1500/e.cutoff)**.12*scale*g[0],pulseVoice,cutoff)
        :this.playBass(at,n.midi,n.duration,.32*scale*g[1],false,e.voices?.bass||'authored');
      this.trackNote(n.lane,note,at,n.ticks,e.bpm);
    }
    // Smooth the depth control separately from the kick's attack/recovery envelope.
    const depth=e.padDuck??0;
    const prior=this.duckDepth;
    const effectiveDepth=prior?depthAtTime(prior,t):depth;
    if(!prior||prior.target!==depth)this.duckDepth={from:effectiveDepth,target:depth,t};
    if(kick){
      this.playKick(t,(kick===2?.57:.45)*g[3]);
      if(effectiveDepth>0.02)this.duckPad(t,effectiveDepth);
    }
    if(snare){
      this.playSnareHit(t,snare===2,0,.38,g[4]);
      if(e.snareEcho && e.echoDelay){
        this.playSnareHit(t+e.echoDelay,false,-.55,.25,g[4]);
        this.playSnareHit(t+e.echoDelay*2,false,.55,.20,g[4]);
      }
    }
    if(hat)this.playHat(t,hat===2,g[5]);
    if(Array.isArray(e.triplets))for(const hit of e.triplets)this.playTripletPerc(t+hit.offset,hit.level===2,g[6]);
  }
  // Stereo Out meter: a parallel tap after the limiter and master level. It adds
  // nothing in series, so it never changes the sound; offline renders skip it.
  attachMeter() {
    if(this.meter)return this.meter;
    const c=this.ctx, split=c.createChannelSplitter(2), taps=[c.createAnalyser(),c.createAnalyser()], buf=new Float32Array(1024);
    taps.forEach((a,ch)=>{a.fftSize=1024;split.connect(a,ch);});
    this.output.connect(split);
    this.meter={nodes:[split,...taps],read:()=>taps.map(a=>{
      a.getFloatTimeDomainData(buf);
      let peak=0;for(const x of buf){const v=Math.abs(x);if(v>peak)peak=v;}
      return peak>0?20*Math.log10(peak):-Infinity;
    })};
    return this.meter;
  }
  setVolume(volume,t=this.ctx.currentTime) {
    this.output.gain.setTargetAtTime(volume,t,.015);
  }
  close() {
    for(const active of this.melodic)for(const n of active){
      if(n.until>this.ctx.currentTime+.05)for(const osc of n.oscs)osc.stop(this.ctx.currentTime+.05);
    }
    this.releasePad(this.ctx.currentTime);
    try{this.padChorusLfo.stop();}catch{}
    super.close();
    setTimeout(()=>{
      [this.preTrim,this.driveIn,this.shaper,this.driveOut,this.satMix,this.cleanIn,this.cleanShaper,this.cleanOut,this.cleanMix,this.makeUp,this.limiter,this.pulseFilter,this.pulsePan,
       this.pulseReverbSend,this.reverbIn,this.reverbHp,this.reverbLp,this.convolver,this.reverbReturn,
       this.padIn,this.padHp,this.padDuck,this.padMix,this.padDry,this.padRevSend,this.padChorusLfo,
       this.padLfoPos,this.padLfoNeg,this.padDelayL,this.padDelayR,this.padPanL,this.padPanR,this.padGainL,this.padGainR,...(this.meter?.nodes||[])]
      .forEach(n=>{try{if(n)n.disconnect();}catch{}});
    },90);
  }
}
