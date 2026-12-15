'use strict';
class LegacyGrooveSound {
  constructor(ctx,volume){
    this.ctx=ctx;this.bus=ctx.createGain();this.output=ctx.createGain();this.output.gain.value=volume;
    this.bus.connect(this.output).connect(ctx.destination);
    this.delay=ctx.createDelay();this.delay.delayTime.value=.235;
    const feedback=ctx.createGain();feedback.gain.value=.29;this.feedback=feedback;
    this.delay.connect(feedback).connect(this.delay);this.delay.connect(this.bus);
    this.noise=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*.24),ctx.sampleRate);
    const samples=this.noise.getChannelData(0);let seed=951;
    for(let i=0;i<samples.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;samples[i]=seed/2147483648-1;}
  }
  voice(t,{midi,type='triangle',duration=.12,attack=.003,amp=.1,cutoff=3200,pan=0,echo=0,filterType='lowpass',kick=false}){
    const c=this.ctx, osc=type==='noise'?c.createBufferSource():c.createOscillator();
    if(type==='noise')osc.buffer=this.noise;
    else{osc.type=type;osc.frequency.value=440*2**((midi-69)/12);}
    if(kick){osc.frequency.setValueAtTime(140,t);osc.frequency.exponentialRampToValueAtTime(43,t+.09);}
    const filter=c.createBiquadFilter(),env=c.createGain(),stereo=c.createStereoPanner();
    filter.type=filterType;filter.frequency.setValueAtTime(cutoff,t);filter.Q.value=type==='sawtooth'?1.6:.7;
    if(type==='sawtooth')filter.frequency.exponentialRampToValueAtTime(Math.max(320,cutoff*.42),t+duration);
    env.gain.setValueAtTime(.00001,t);env.gain.exponentialRampToValueAtTime(amp,t+attack);
    env.gain.exponentialRampToValueAtTime(.00001,t+duration);
    stereo.pan.value=pan;osc.connect(filter).connect(env).connect(stereo).connect(this.bus);
    let send;
    if(echo){send=c.createGain();send.gain.value=echo;stereo.connect(send).connect(this.delay);}
    osc.start(t);osc.stop(t+duration+.005);
    osc.onended=()=>{osc.disconnect();filter.disconnect();env.disconnect();stereo.disconnect();if(send)send.disconnect();};
  }
  play(e,t){
    const [pulse,bass,pad,kick,snare,hat]=e.level,dt=e.time;
    if(pulse)this.voice(t,{midi:e.pulse,type:'sawtooth',duration:dt*(pulse===2?1.08:.72),amp:.061*pulse,cutoff:e.cutoff,pan:e.pan,echo:e.echo});
    if(bass)this.voice(t,{midi:e.bass,type:'triangle',duration:dt*2.7,amp:.11*bass,cutoff:850});
    if(pad)e.pad.forEach((m,i)=>this.voice(t,{midi:m,type:'triangle',attack:.12,duration:dt*15.8,amp:.018*pad,cutoff:1250,pan:(i-1.5)*.3}));
    if(kick)this.voice(t,{midi:32,type:'sine',kick:true,duration:.21,amp:.17*kick});
    if(snare){
      this.voice(t,{type:'noise',filterType:'highpass',cutoff:1350,duration:.14,amp:.07*snare});
      this.voice(t,{midi:53,type:'triangle',duration:.075,amp:.034*snare});
    }
    if(hat)this.voice(t,{type:'noise',filterType:'highpass',cutoff:7400,duration:hat===2?.083:.044,amp:.035*hat,pan:.23});
  }
  close(){
    const now=this.ctx.currentTime;this.output.gain.cancelScheduledValues(now);this.output.gain.setTargetAtTime(.00001,now,.006);
    setTimeout(()=>{this.output.disconnect();this.bus.disconnect();this.feedback.disconnect();this.delay.disconnect();},70);
  }
}
