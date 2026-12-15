'use strict';
// Samples, request lifetime and cursor belong to the tab. Only preferences
// survive a project round trip. All destinations share one pair of followers.
let secondary=null;
const secondarySettings=()=>project.recording2??{channel:'frontal',startSec:0,loop:true,restart:true};
function makeSecondary(data,settings,origin){
  const startSec=Math.min(settings.startSec,Math.max(0,Math.floor((data.durationSec-.001)*4)/4));
  const options={...settings,startSec};
  const eeg=data.eeg?MuseRecording.follow(data,options):null;
  const heart=data.heart?MuseRecording.followHeart(data,options):null;
  const span=data.durationSec-startSec;
  let signals={},cursor=startSec,ended=false,reason='';
  function read(time){
    const elapsed=Math.max(0,time-this.origin);
    ended=!options.loop&&elapsed>=span;
    cursor=startSec+(options.loop?elapsed%span:Math.min(elapsed,span));
    const e=ended?null:eeg?.advanceTo(elapsed), h=ended?null:heart?.advanceTo(elapsed);
    const eeg2Ok=e?.quality==='usable',heart2Ok=!!h&&h.state!=='unavailable'&&h.state!=='fallback';
    reason=ended?'End of recording':!eeg?'No EEG':eeg2Ok?'':e?.reason||'Waiting for usable EEG';
    signals={eeg2Ok,heart2Ok,eeg2:eeg2Ok?e.control:.5,heart2:heart2Ok?h.lift:0};
    return signals;
  }
  return {data,origin,read,options,get signals(){return signals;},get cursor(){return cursor;},get reason(){return reason;}};
}
function resetSecondary(){
  nextRequest('second');secondary=null;
  inputRt.second.notice='';inputRt.second.stats=null;
}
function setupSecondary(){
  const s=secondary?.options??secondarySettings();
  $('secondChannel').value=s.channel;
  $('secondStart').value=s.startSec;
  $('secondStart').max=secondary?Math.max(0,Math.floor((secondary.data.durationSec-.001)*4)/4):'';
  $('secondLoop').checked=s.loop;$('secondRestart').checked=s.restart;
  if(project.routes.some(r=>['eeg2','heart2'].includes(r.source)))$('secondPanel').open=true;
  showSecondary();
}
function showSecondary(){
  const rt=inputRt.second;
  const busy=rt.stats?.state==='reading'&&rt.stats.request===rt.request;
  $('secondCancel').hidden=!busy;
  $('secondClear').hidden=!secondary;
  $('secondPlayback').hidden=!secondary;
  for(const id of ['secondOpen','secondChannel','secondStart','secondLoop','secondRestart','secondRoute'])
    $(id).disabled=!!(replay||preview);
  const s=secondary?.signals;
  const text=secondary?secondary.cursor.toFixed(1)+' / '+secondary.data.durationSec.toFixed(1)+' s · EEG '+
    (s.eeg2Ok?pct(s.eeg2):'—')+' · Heart '+(s.heart2Ok?pct(s.heart2):'—'):'';
  if($('secondSummary').textContent!==text)$('secondSummary').textContent=text;
  const status=busy?'Reading · '+(rt.stats.bytes/1e6).toFixed(1)+' MB':
    rt.notice||(!secondary?'Choose another CSV to play alongside the main input.':secondary.reason||
      (secondary.options.startSec!==secondarySettings().startSec?'Saved start exceeds this recording. Adjust Start.':'Independent playback · use Patch to change destinations.'));
  if($('secondStatus').textContent!==status)$('secondStatus').textContent=status;
}
function openSecondary(){
  setView('lab');$('secondPanel').open=true;$('secondOpen').focus();
}
function loadSecondary(data){
  stopComparison();
  secondary=makeSecondary(data,secondarySettings(),inputTime());
  secondary.read(inputTime());setupSecondary();
}
function updateSecondary(){
  if(secondary)loadSecondary(secondary.data);
  else setupSecondary();
}
$('secondChannel').replaceChildren(...Array.from($('museChannel').options,o=>new Option(o.text,o.value)));
$('secondOpen').onclick=()=>$('secondCsv').click();
$('secondCsv').onchange=e=>{
  const f=e.target.files[0];e.target.value='';
  if(f)importHeartFile(f,'second');
};
$('secondPanel').ondrop=e=>{
  e.preventDefault();e.stopPropagation();
  if(e.dataTransfer.files[0])importHeartFile(e.dataTransfer.files[0],'second');
};
$('secondCancel').onclick=()=>{nextRequest('second');showSecondary();};
$('secondClear').onclick=()=>{stopComparison();resetSecondary();setupSecondary();};
for(const id of ['secondChannel','secondStart','secondLoop','secondRestart'])$(id).onchange=()=>{
  const start=$('secondStart');
  const next={channel:$('secondChannel').value,loop:$('secondLoop').checked,restart:$('secondRestart').checked,
    startSec:Math.max(0,Math.min(+start.max,Math.round((start.valueAsNumber||0)*4)/4))};
  const prev=project.recording2;
  if(!dispatch({kind:'recording-two',label:'second recording settings',
    apply(p){p.recording2=next;updateSecondary();},
    invert(p){if(prev)p.recording2=prev;else delete p.recording2;updateSecondary();}
  }))setupSecondary();
};
function routeExtra(source,target){
  const matches=c=>c.source===source&&c.target===target;
  const bypass=!project.bypass&&project.routes.some(c=>matches(c)&&!c.bypass);
  const routes=project.routes.some(matches)?project.routes.map(c=>matches(c)?{...c,bypass}:c):
    [...project.routes,{source,target,depth:.75,shaper:'direct',bypass:false}];
  if(dispatch(M.commands.setRoutes(routes,false))){
    const c=project.routes.find(c=>c.source===source&&c.target===target);
    selectedCableId=c.id;
    msg(G.patchSources[source]+' → '+G.patchTargets[target]+(c.bypass?' · bypassed':' · active'));
    renderLab();
  }
}
$('secondRoute').onclick=()=>routeExtra('eeg2','reverb');
$('arousalRoute').onclick=()=>routeExtra('arousal','padDuck');
function renderMetrics(f){
  const put=(id,text)=>{if($(id).textContent!==text)$(id).textContent=text;};
  const routed=(source,target)=>!project.bypass&&project.routes.some(c=>c.source===source&&c.target===target&&!c.bypass);
  put('secondRoute',routed('eeg2','reverb')?'Bypass EEG 2 → Space':'Route EEG 2 → Space');
  put('arousalRoute',routed('arousal','padDuck')?'Bypass Arousal → Pad breath':'Route Arousal → Pad breath');
  $('arousalRoute').disabled=!!(preview||replay);
  put('arousalValue',f?.arousalOk?pct(f.arousal):'—');
  put('arousalRaw',Number.isFinite(f?.arousalRaw)?f.arousalRaw.toFixed(3):'—');
  put('arousalGate',!f?.arousalOk?f?.arousalReason||'No usable EEG':f.arousalWarming?'Warming up':'Usable');
  put('arousalVariant',f?.arousalVariant||inputState('eeg').label);
}
setupSecondary();
