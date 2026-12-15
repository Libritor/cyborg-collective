'use strict';
// Same project commands as the graph, available at every viewport size.
const compactModule=$('compactModule');
function syncModuleList(){
  if($('patchBoard').hidden)return;
  const keys=G.sourceKeys(project).filter(k=>['manual','wave','sampleHold'].includes(G.instanceType(k)));
  const id=keys.includes(compactModule.value)?compactModule.value:keys[0];
  if(keys.join()!==compactModule.dataset.keys){
    compactModule.replaceChildren(...keys.map(k=>new Option(G.patchSources[k],k)));
    compactModule.dataset.keys=keys.join();
  }
  compactModule.value=id;
  const type=G.instanceType(id), settings=project.sources[id];
  for(const el of $('moduleTools').querySelectorAll('[data-setting]')){
    const key=el.dataset.setting;
    el.hidden=key==='phase'?type!=='wave':!Object.hasOwn(settings,key);
    if(!el.hidden)el.firstElementChild.value=settings[key]??0;
  }
  $('moduleCount').textContent=G.optionalCount(project)+' / '+G.MAX_OPTIONAL+' placed';
  $('compactRemove').disabled=!G.optionalIds(project).includes(id);
}
compactModule.onchange=syncModuleList;
for(const el of $('moduleTools').querySelectorAll('[data-setting]')){
  el.firstElementChild.onchange=e=>{
    if(!e.target.checkValidity()||!e.target.value){syncModuleList();return;}
    const key=el.dataset.setting;
    dispatch(M.commands.setSource(compactModule.value,{[key]:key==='shape'?e.target.value:+e.target.value}));
  };
}
$('compactDuplicate').onclick=()=>{
  const added=patchGraph.duplicate(compactModule.value);
  if(added){compactModule.value=added;syncModuleList();}
};
$('compactRemove').onclick=()=>patchGraph.removeSource(compactModule.value);
