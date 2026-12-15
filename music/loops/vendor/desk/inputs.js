// The song remembers its mapping. All samples and connection details belong
// to the current desk session and must be detached before a new downbeat.
function detachSongInputs(next){
  resetSecondary();nextRequest('heart');nextRequest('eeg');
  const previous=liveInput, mode=next.project.sources.eeg.mode;
  recording=null;liveInput=null;
  if(previous)queueMicrotask(()=>previous.disconnect());
  const rt=inputRt.heart;
  rt.notice='';rt.fileNote='';heartFileNote='';
  if(externalMode(mode)||rt.requested!=='sim'){
    heartTimeline=null;
    rt.requested=externalMode(mode)?mode:'file';
    rt.status='unavailable';
    rt.reason='the input was chosen for the previous song';
    makeHeartFollower();
  }
  if(labSource!==mode||externalMode(mode)){
    labSource=mode;
    makeEegFollower();
  }
}
function songInputs(){
  setupSecondary();
  resetRelayPanel();
  restoreRecordingSettings();
  setLabEegUi(project.sources.eeg.mode,true);
  showHeartSource();showMusePanel();
}
function externalInputState(key,requested){
  const eeg=key==='eeg', live=requested==='live', s=liveInput?.status();
  const f=eeg?eegFollower.peek():heartFollower.peek();
  const sig=currentSignals(), value=sig[key], ok=sig[key+'Ok'];
  const issue=live ? (s?.[key+'Reason']??'Connect to Collective') :
    !recording?'Open a recording':recordingEnded(inputTime())?'End of recording':
    !recording[key]?'No '+(eeg?'EEG':'heart')+' in this recording':
    eeg&&!['frontal','contact'].includes(eegChannel())&&!recording.channels.includes(eegChannel()) ?
      eegChannel()+' missing · choose another channel':
    eeg&&recording.durationSec-playback.startSec<4?'Less than four seconds of EEG':
    eeg&&!ok ? f?.reason||'Waiting for usable EEG on '+eegChannel() : '';
  const status=issue?'unavailable':f?.warming?'warming up':f?.state||'waiting';
  const label=(live?'Live ':'Recorded ')+(eeg?'EEG':'heart')+' · '+(issue||status);
  return {key,requested,effective:ok?(live?'live':'file'):'none',status,reason:issue||f?.reason||'',value,
    label,text:label+(eeg?' · control ':' · lift ')+pct(value)};
}
function updateMuseChannel(){
  stopComparison();
  if(recording)updateInterval($('intervalStart'));
  $('museChannel').value=eegChannel();
  liveInput?.setChannel(eegChannel());
  if(labSource==='recording')makeEegFollower();
}
function resetRelayPanel(){
  $('relayName').value='';$('relayUrl').value=MuseLive.DEFAULT_URL;
  showRelay();
}
function showRelayHealth(s,health){
  $('relayHealth').hidden=!health;
  for(const cell of $('relayContacts').children){
    const id=cell.dataset.channel, code=health?.contact?.[id];
    const label=code===1?'Good':code===2?'OK':code===4?'Poor':'Unknown';
    cell.dataset.contact=label;
    cell.classList.toggle('contributing',!!health?.used.includes(id));
    cell.firstElementChild.textContent=label;
  }
  let eeg='',heart='';
  if(health){
    eeg=health.raw?'256 Hz · ':'';
    eeg+=s.eegOk?'Using '+health.used.join(' + ')+(s.state==='warming up'?' · warming up':''):s.eegReason;
    heart=health.heartSeen?(s.heartOk?'Receiving heart rate':s.heartReason):
      health.optics?'Optical data arriving · waiting for a rate from MuseLog':
      'No rate or optical data yet. Check the heart display in MuseLog.';
  }
  $('relayEeg').textContent=eeg;
  $('relayHeart').textContent=heart;
}
function showRelay(){
  const s=liveInput?.status();
  const state=s?.eegOk&&!s.heartOk?'EEG active':s?.heartOk&&!s.eegOk?'Heart active':s?.state;
  $('liveSummary').textContent=s?' · '+state:'';
  $('relaySetup').hidden=$('relayIntro').hidden=!!s;
  $('relayChoice').hidden=!s;
  $('relayConnect').disabled=$('relayUrl').disabled=!!s;
  $('relayDisconnect').disabled=!s;
  const ready=s?.connected&&$('relayName').disabled;
  $('relaySelect').disabled=$('relayName').disabled=!s?.connected;
  if(ready&&document.activeElement===$('relayDisconnect'))$('relayName').focus();
  const list=$('relaySharers'), names=s?.sharers||[];
  const label=id=>liveInput.displayName(id)||id;
  if(names.length!==list.options.length||names.some((n,i)=>n!==list.options[i].value||label(n)!==list.options[i].text)){
    list.replaceChildren(...names.map(n=>new Option(label(n),n)));
  }
  const name=s?.selected&&liveInput.displayName(s.selected);
  const identity=name?name+' ('+s.selected+')':s?.selected;
  const health=liveInput?.diagnostics(s);
  showRelayHealth(s,health);
  const text=s?[identity,health?'':s.reason].filter(Boolean).join(' · '):'';
  $('relayStatus').hidden=!s;
  if($('relayStatus').textContent!==text)$('relayStatus').textContent=text;
}
function showMusePanel(){
  const reading=heartImport.state==='reading'&&heartImport.request===inputRt.heart.request;
  $('museCancel').hidden=!reading;
  for(const id of ['museStart','museLoop','museRestart','museChannel','museOpen','museResume'])
    $(id).disabled=!!(replay||preview);
  $('museClear').hidden=$('musePlayback').hidden=!recording;
  $('museChannel').value=eegChannel();
  const r=recording;
  $('channelChoice').hidden=!r&&!liveInput&&!externalMode(labSource);
  $('museResume').hidden=!r||(labSource==='recording'&&inputRt.heart.requested==='recording');
  let note=reading?'Reading recording · '+(heartImport.bytes/1e6).toFixed(1)+' MB':inputRt.heart.notice;
  if(r){
    const details=[r.durationSec.toFixed(1)+' s',r.channels.join(', ')||'No EEG',r.heart?r.heart.samples.length+' heart readings':'No heart',r.gaps+' gaps'];
    if(r.missingContact.length)details.push('No contact data for '+r.missingContact.join(', '));
    if(recordingEnded(inputTime()))details.push('End of recording');
    note=[note,...details].filter(Boolean).join(' · ');
  }
  if($('museFileStatus').textContent!==note)$('museFileStatus').textContent=note;
}
function restoreRecordingSettings(){
  const settings=project.recordingSettings;
  playback.loop=$('museLoop').checked=settings?.loop??true;
  playback.restart=$('museRestart').checked=settings?.restart??true;
  const max=recording?Math.max(0,Math.floor((recording.durationSec-.001)*4)/4):0;
  $('museStart').max=max;
  const requested=settings?.startSec??0;
  playback.startSec=Math.min(requested,max);
  $('museStart').value=playback.startSec;
  if(recording&&requested>max)msg('Saved start is past this recording. Adjust Start before playing.');
}
function saveRecordingSettings(){
  if(!dispatch(M.commands.setRecordingSettings(playback)))restoreRecordingSettings();
}
function restartRecording(){
  playback.origin=inputTime();
  if(recording)refreshInterval();
  if(labSource==='recording')makeEegFollower();
  if(inputRt.heart.requested==='recording')makeHeartFollower();
  tickSignals();
}
function chooseMuse(mode,data=null,client=null){
  stopComparison();
  const rt=inputRt.heart;
  nextRequest('heart');
  const old=liveInput;
  liveInput=client;recording=data;
  if(old){old.disconnect();resetRelayPanel();}
  playback.origin=inputTime();
  restoreRecordingSettings();
  heartTimeline=data?.heart||null;
  rt.requested=mode;rt.notice='';rt.reason='';rt.status='ready';rt.fileNote='';
  heartFileNote='';
  if(heartTimeline){
    const r=heartTimeline.rejected,m=heartTimeline.counts?.malformed||0;
    if(r.outOfOrder||r.unreadableTime||m)heartFileNote=' · file rows rejected: '+r.outOfOrder+' out of order, '+r.unreadableTime+' unreadable time, '+m+' wrong field count';
    rt.fileNote='Recorded file · '+heartTimeline.samples.length+' readings over '+Math.round(data.durationSec)+' s'+(heartTimeline.resampled?', resampled to one reading per elapsed second':'')+'. Kept in this tab only.';
  }
  makeHeartFollower();
  if(project.sources.eeg.mode!==mode)dispatch(M.commands.setSource('eeg',{mode}));
  else setLabEegUi(mode);
  refreshInterval();showRelay();showMusePanel();showHeartSource();tickSignals();
}
function releaseMuse(mode){
  stopComparison();
  const old=liveInput;
  if(mode==='live'){
    liveInput=null;old?.disconnect();resetRelayPanel();
  }else recording=null;
  if(labSource===mode)makeEegFollower();
  if(inputRt.heart.requested===mode){
    heartTimeline=null;heartFileNote='';inputRt.heart.reason='Recording released';makeHeartFollower();
  }
  refreshInterval();showMusePanel();tickSignals();
}
$('museResume').onclick=()=>{
  if(!recording||replay||preview)return;
  inputRt.heart.requested='recording';heartTimeline=recording.heart;
  if(labSource!=='recording')dispatch(M.commands.setSource('eeg',{mode:'recording'}));
  restartRecording();
};
$('museOpen').onclick=()=>$('heartCsv').click();
$('musePanel').ondragover=e=>e.preventDefault();
$('musePanel').ondrop=e=>{
  e.preventDefault();
  const f=e.dataTransfer.files[0];
  if(f)importHeartFile(f);
};
$('museCancel').onclick=()=>{nextRequest('heart');showMusePanel();showHeartSource();};
$('museClear').onclick=()=>releaseMuse('recording');
$('museChannel').onchange=e=>{
  dispatch(M.commands.setSource('eeg',{channel:e.target.value}));
  showMusePanel();
};
$('museStart').onchange=e=>{
  playback.startSec=Math.max(0,Math.min(+e.target.max,e.target.valueAsNumber||0));
  e.target.value=playback.startSec;saveRecordingSettings();restartRecording();
};
$('museLoop').onchange=e=>{playback.loop=e.target.checked;saveRecordingSettings();restartRecording();};
$('museRestart').onchange=e=>{playback.restart=e.target.checked;saveRecordingSettings();};
$('relayConnect').onclick=()=>{
  if(liveInput||replay||preview)return;
  const client=MuseLive.create({channel:eegChannel(),eegLost:()=>eegContactLost,heartLost:()=>heartContactLost,
    onChange:()=>{if(client===liveInput)showRelay();}});
  try{client.connect($('relayUrl').value.trim());}
  catch(err){client.disconnect();$('relayStatus').hidden=false;$('relayStatus').textContent=err.message;return;}
  chooseMuse('live',null,client);
  $('relayDisconnect').focus();
};
$('relaySelect').onclick=()=>{
  if(!liveInput||replay||preview)return;
  const id=liveInput.resolveName($('relayName').value);
  if(!id){
    const selected=liveInput.status().selected;
    const message=id===null?'Several streams use that name. Choose the pseudonym shown on your phone.':'Enter your MuseLog name or pseudonym.';
    $('relayStatus').textContent=message+(selected?' Still using '+selected+'.':'');
    return;
  }
  nextRequest('heart');
  $('relayName').value=id;
  liveInput.select(id);
  showRelay();
  heartTimeline=null;inputRt.heart.requested='live';makeHeartFollower();
  if(labSource!=='live')dispatch(M.commands.setSource('eeg',{mode:'live'}));
  tickSignals();
};
$('relayName').onkeydown=e=>{if(e.key==='Enter')$('relaySelect').click();};
$('relayDisconnect').onclick=()=>{releaseMuse('live');$('relayConnect').focus();};
resetRelayPanel();
