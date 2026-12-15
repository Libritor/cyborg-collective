'use strict';
// The scheduler records musical decisions. The presentation clock decides
// which of them reached the listener. UI and storage read that same history.
let phrase=PhraseHistory.create(), stripKey='', pendingKeep=null, savedOriginal=null;
let replacementTake=null, comparisonMode='takes';
function resetPhrase(){
  phrase=PhraseHistory.create();
  heard=[];stripKey='';pendingKeep=null;
}
function phraseSongChanged(next){
  stopComparison();
  savedOriginal=next.originalCopy||null;
  $('returnOriginal').hidden=!savedOriginal;
  $('keepPanel').hidden=true;
  $('phraseNotice').textContent='';
  refreshInterval();
  renderPhrase();
}
function captureEvents(){return phrase.events();}
function renderPhrase(){
  if(view!=='takes')return;
  const locked=!!(preview||replay||staged);
  const current=phrase.current, selected=phrase.selection, list=pendingKeep?.strip??phrase.strip;
  const count=selected?selected.ids.size:list.length;
  $('freeze').disabled=locked||(!count&&!current)||!!replacementTake||!!pendingKeep;
  $('keepPhrase').disabled=locked||!count||!!pendingKeep||!!replacementTake;
  $('saveVariation').disabled=locked;
  const key=list.map(o=>o.id).join(',')+'|'+(selected?[...selected.ids].join(','):'');
  if(key!==stripKey){
    stripKey=key;
    const strip=$('phraseBars'), focused=document.activeElement?.dataset.occurrence;
    strip.replaceChildren(...Array.from({length:8},(_,i)=>{
      const o=list[i];
      if(!o)return make('span','empty-bar','—');
      const button=make('button','phrase-bar');
      button.dataset.occurrence=o.id;
      button.append(make('small','','Pass '+o.id),make('strong','','Bar '+(o.bar+1)));
      button.title='Input '+o.inputSec.toFixed(2)+' s · revision '+o.revision;
      button.setAttribute('aria-label','Pass '+o.id+', bar '+(o.bar+1));
      press(button,!!selected?.ids.has(o.id));
      button.disabled=!!pendingKeep;
      button.onclick=()=>{phrase.toggle(o.id);renderPhrase();};
      return button;
    }));
    if(focused)strip.querySelector('[data-occurrence="'+focused+'"]')?.focus({preventScroll:true});
  }
  $('followPhrase').hidden=!selected||!!pendingKeep;
  $('barProgress').textContent=running&&transport&&current?'Bar '+(current.bar+1)+' · '+current.events.length+'/16':'';
  const summary=pendingKeep?'Selection held while you choose cables.':selected?count+' selected · playback order':count?
    count+' complete '+(count===1?'bar':'bars')+' · select passes or use all':current?
    'First bar in progress · freeze '+current.events.length+' steps':'Play to capture up to eight complete bars.';
  if($('buffer').textContent!==summary)$('buffer').textContent=summary;
  const label=count?'Freeze '+count+(count===1?' bar':' bars'):'Freeze';
  if($('freeze').textContent!==label)$('freeze').textContent=label;
}
$('followPhrase').onclick=()=>{phrase.follow();renderPhrase();};
function refreshTakes(){
  if(comparisonRun?.mode==='takes')stopComparison();
  $('takeCount').textContent=takes.length+' / '+TAKE_LIMIT;
  for(const id of ['takeA','takeB']){
    const sel=$(id);
    sel.replaceChildren(...takes.map((t,i)=>new Option(t.name,i)));
    sel.selectedIndex=Math.max(0,takes.length-(id==='takeA'?2:1));
    sel.disabled=takes.length<2;
  }
  updateTakeBytes();
  updateComparisonControls();
}
function updateTakeBytes(){
  const take=takes[$('takes').selectedIndex];
  $('shelfBytes').textContent=take?
    takeBytes(take).toLocaleString()+' bytes selected · '+takeBytes().toLocaleString()+' bytes total':
    'No takes yet. Freeze a phrase to keep it on this device.';
}
$('takes').onchange=updateTakeBytes;
function requestTakeReplacement(take){
  replacementTake=take;
  $('replacePanel').hidden=false;
  $('replacementName').textContent='The shelf is full. Replace one take with '+take.name+'?';
  $('replaceTake').replaceChildren(new Option('Choose a take…',''),...takes.map((t,i)=>new Option(t.name,i)));
  $('confirmTake').disabled=true;
  renderPhrase();$('replaceTake').focus();
}
$('replaceTake').onchange=()=>{$('confirmTake').disabled=!$('replaceTake').value;};
function closeReplacement(){
  replacementTake=null;$('replacePanel').hidden=true;renderPhrase();
}
$('cancelTake').onclick=closeReplacement;
$('confirmTake').onclick=async()=>{
  if(!replacementTake||!$('replaceTake').value)return;
  $('confirmTake').disabled=true;
  if(await storeFrozenTake(replacementTake,Number($('replaceTake').value)))closeReplacement();
  else $('confirmTake').disabled=!$('replaceTake').value;
};

// Keep pins its own selection even if bars roll out while choosing cables.
$('keepPhrase').onclick=()=>{
  const bars=phrase.chosen();
  if(!bars.length)return;
  pendingKeep={bars,strip:phrase.strip.slice(),revision:tabSession.revision};
  $('keepDescription').textContent='Bars '+bars.map(o=>o.bar+1).join(' → ')+' become '+(bars.length===1?'bar 1':'bars 1–'+bars.length)+
    (bars.length===8?'.':'. Later bars retain their score.')+' Opening the copy releases private inputs.';
  $('keepCables').replaceChildren(...project.routes.map(c=>{
    const label=make('label','',G.patchSources[c.source]+' → '+G.patchTargets[c.target]);
    const select=make('select');
    select.dataset.route=c.id;
    const captured=bars.every(o=>o.pushes.every(values=>Object.hasOwn(values,c.id)));
    select.add(new Option('Fixed','fixed'));select.add(new Option('Live','live'));
    select.options[0].disabled=!captured;
    select.value=captured?'fixed':'live';
    label.append(select);
    return label;
  }));
  $('keepHint').hidden=!project.routes.length;
  $('keepPanel').hidden=false;
  $('phraseNotice').textContent='';
  stripKey='';renderPhrase();
  $('saveVariation').focus();
};
function cancelKeep(){
  pendingKeep=null;$('keepPanel').hidden=true;stripKey='';renderPhrase();
}
$('cancelVariation').onclick=cancelKeep;
function freshName(cat,base,suffix){
  for(let i=1;;i++){
    const end=suffix+(i===1?'':' '+i);
    const name=base.slice(0,60-end.length)+end;
    if(![cat.saved,cat.unknown,cat.older].some(dict=>Object.hasOwn(dict,name)))return name;
  }
}
$('saveVariation').onclick=()=>{
  if(!pendingKeep||replay||preview||staged)return;
  const notice=$('phraseNotice');
  if(transport?.queuedBpm!=null){
    notice.textContent='Wait for the new tempo on the next downbeat, then choose Keep again.';
    cancelKeep();return;
  }
  if(pendingKeep.revision!==tabSession.revision){
    cancelKeep();notice.textContent='Song changed. Select Keep again to review the current cables.';return;
  }
  try{
    const fixed=Array.from($('keepCables').querySelectorAll('select')).filter(s=>s.value==='fixed').map(s=>s.dataset.route);
    const variation=G.keepVariation(project,pendingKeep.bars,fixed);
    const text=localStorage.getItem(projectStore);
    if(text!==null){
      const data=JSON.parse(text);
      if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Saved projects are unreadable.');
    }
    const cat=M.readProjectCatalogue(text);
    const base=$('projectName').value.trim()||'Untitled loop';
    const originalName=freshName(cat,base,' · original');
    const name=freshName(cat,base,' · variation');
    const original=G.serializeProject(project,originalName), copy=G.serializeProject(variation,name);
    if(fileTooLarge(original)||fileTooLarge(copy))return;
    const decoded=G.deserializeProject(copy);
    G.deserializeProject(original);
    // Commit the two new names together. No existing name is replaced.
    cat.saved[originalName]=original;cat.saved[name]=copy;
    writeCatalogue(cat);
    publishCatalogue(cat);knownProjects[originalName]=original;knownProjects[name]=copy;
    refreshSavedProjects(name);
    stop();setDirty(false);
    selectedBar=0;loopBar=null;pendingLoop=null;cueBar=null;
    applyLoaded({...decoded,originalCopy:original,label:'Saved “'+originalName+'” and opened “'+name+'”.'});
    setView('score');revealView();
  }catch(err){
    notice.textContent='Could not keep the variation. '+err.message;
  }
};
$('returnOriginal').onclick=()=>{
  if(!savedOriginal)return;
  const decoded=G.deserializeProject(savedOriginal);
  applyLoaded({...decoded,label:'Returned to “'+decoded.name+'”.'});
};

function updateComparisonControls(){
  const frozen=comparisonMode==='takes';
  $('frozenHint').textContent=takes.length<2?'Freeze two takes to compare them.':
    $('takeA').value===$('takeB').value?'Choose two different takes.':'Switch at the same step. The shorter phrase sets the loop.';
  $('mappingHint').textContent=$('mapA').value===$('mapB').value?'Choose two different EEG destinations.':
    'Same recording, seed and passage. Apply replaces all EEG cables with one direct cable at 80% depth and enables routing.';
  $('startComparison').disabled=!!comparisonRun||(frozen?
    takes.length<2||$('takeA').value===$('takeB').value:
    !recording?.eeg||recording.durationSec<.25||$('mapA').value===$('mapB').value||!+$('intervalEnd').value);
}
let seekTimer;
function showPosition(){
  const run=comparisonRun;
  if(!run?.current)return;
  const {offset,when}=run.current;
  const seconds=(offset+Math.max(0,ctx.currentTime-when))%run.tracks[run.side].duration;
  $('comparisonSeek').value=seconds;
  const origin=run.mode==='mappings'?+$('intervalStart').value:0;
  $('seekTime').textContent=(origin+seconds).toFixed(2)+' s';
}
$('comparisonSeek').oninput=e=>{
  if(comparisonRun?.current)switchComparison(comparisonRun.side,+e.target.value);
};
function comparisonChanged({state,mode,side,message,durationSec}){
  const playing=state==='playing';
  const active=playing||state==='rendering';
  $('play').textContent=active?'■ Stop':'▶ Play';press($('play'),active);
  $('recMode').textContent=active?'Comparing · capture paused':'Live desk';
  $('seekRow').hidden=!playing;
  clearInterval(seekTimer);
  if(playing){
    $('comparisonSeek').max=durationSec;
    showPosition();seekTimer=setInterval(showPosition,120);
  }
  for(const letter of ['A','B']){
    const button=$('listen'+letter);
    button.disabled=!playing;press(button,playing&&side===letter);
  }
  $('stopComparison').disabled=!playing&&state!=='rendering';
  $('useMapping').hidden=!(playing&&mode==='mappings');
  $('useMapping').textContent='Apply '+side+' to song';
  $('comparisonStatus').textContent=message;
  updateComparisonControls();
}
function chooseComparison(mode){
  stopComparison();
  comparisonMode=mode;
  $('frozenChoices').hidden=mode!=='takes';$('mappingChoices').hidden=mode!=='mappings';
  press($('compareFrozen'),mode==='takes');press($('compareEeg'),mode==='mappings');
  $('comparisonStatus').textContent='';
  updateComparisonControls();
}
function updateInterval(changed){
  const start=$('intervalStart'),end=$('intervalEnd');
  if(changed===end){
    start.value=Math.max(+end.value-60,Math.min(+start.value,+end.value-.25));
  }else{
    end.value=Math.min(+start.value+60,Math.max(+end.value,+start.value+.25));
  }
  $('intervalFrom').textContent=(+start.value).toFixed(2)+' s';
  $('intervalTo').textContent=(+end.value).toFixed(2)+' s';
  $('intervalHint').textContent=eegChannel()+' · '+(+end.value-start.value).toFixed(2)+' s selected · 60 s max';
  updateComparisonControls();
}
function refreshInterval(){
  const available=!!recording?.eeg&&recording.durationSec>=.25;
  $('labCompare').hidden=!available;
  $('needRecording').hidden=available;$('intervalTools').hidden=!available;
  if(available){
    const start=$('intervalStart'),end=$('intervalEnd'),max=Math.floor(recording.durationSec*4)/4;
    start.max=max-.25;end.min=.25;end.max=max;
    start.value=playback.startSec;end.value=Math.min(max,playback.startSec+8);
    updateInterval(start);
  }
  updateComparisonControls();
}
for(const id of ['intervalStart','intervalEnd'])$(id).oninput=e=>{stopComparison();updateInterval(e.target);};
for(const id of ['mapA','mapB']){
  for(const key of ['cutoff','reverb','pan','warmth'])$(id).add(new Option(G.patchTargets[key],key));
  $(id).value=id==='mapA'?'cutoff':'reverb';
}
for(const id of ['takeA','takeB','mapA','mapB'])$(id).onchange=()=>{stopComparison();updateComparisonControls();};
$('compareFrozen').onclick=()=>chooseComparison('takes');
$('compareEeg').onclick=()=>chooseComparison('mappings');
$('goToLab').onclick=()=>{$('tab-lab').click();$('museOpen').focus();};
$('labCompare').onclick=()=>{$('tab-takes').click();chooseComparison('mappings');$('intervalStart').focus();};
$('startComparison').onclick=()=>{
  if(staged){msg('Finish the queued song change first.');return;}
  if(replay||preview){stop();replay=null;preview=false;shown=null;sync();}
  if(comparisonMode==='takes')compareTakes(takes[$('takeA').value],takes[$('takeB').value]);
  else compareMappings(+$('intervalStart').value,+$('intervalEnd').value,$('mapA').value,$('mapB').value);
};
$('listenA').onclick=()=>switchComparison('A');
$('listenB').onclick=()=>switchComparison('B');
$('stopComparison').onclick=stopComparison;
$('useMapping').onclick=()=>{
  if(comparisonRun?.mode!=='mappings'||!comparisonRun.current)return;
  const target=$('map'+comparisonRun.side).value;
  stopComparison();
  const applied=dispatch(M.commands.setRoutes(DeskCompare.mappedRoutes(project.routes,target),false),
    {message:'EEG now controls '+G.patchTargets[target]+'. Undo restores the previous cables.'});
  $('comparisonStatus').textContent=applied?'Applied '+G.patchTargets[target]+'. Undo restores your cables.':$('message').textContent;
};
refreshInterval();
