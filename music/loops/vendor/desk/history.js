'use strict';
// Chronological occurrences belong to one song. Replaying a take, navigating
// the score and scheduling future audio never advance this history.
const PhraseHistory=(()=>{
  function create(){
    const complete=[];
    let current=null,serial=0,selection=null;
    function beginPass(){current=null;}
    function present(event,{revision,tick,elapsedSec,inputSec,pushes}){
      if(event.i===0)current={id:++serial,bar:event.bar,tick,elapsedSec,revision,inputSec,events:[],pushes:[],positions:[]};
      if(!current||current.bar!==event.bar||event.i!==current.events.length){
        current=null;return;
      }
      current.events.push(event);
      current.pushes.push(pushes);
      current.positions.push({tick,elapsedSec,revision,inputSec});
      if(current.events.length===16){
        complete.push(current);
        if(complete.length>8)complete.shift();
        current=null;
      }
    }
    // A manual selection pins the displayed phrase. Playback may keep rolling
    // without silently changing what the next Freeze or Keep will use.
    function toggle(id){
      const list=selection?.list??complete.slice();
      if(!list.some(o=>o.id===id))return;
      selection??={list,ids:new Set()};
      if(selection.ids.has(id))selection.ids.delete(id);else selection.ids.add(id);
      if(!selection.ids.size)selection=null;
    }
    function chosen(){return selection?selection.list.filter(o=>selection.ids.has(o.id)):complete.slice();}
    function events(){
      const bars=chosen();
      return bars.length?bars.flatMap(o=>o.events):current?.events.slice()??[];
    }
    return {beginPass,present,toggle,chosen,events,follow(){selection=null;},
      get current(){return current;},get complete(){return complete;},
      get selection(){return selection;},get strip(){return selection?.list??complete;}};
  }
  function inputPosition(data,playback,t){
    if(!data)return t;
    const span=data.durationSec-playback.startSec,delta=Math.max(0,t-playback.origin);
    return playback.startSec+(playback.loop&&span>0?delta%span:Math.min(delta,span));
  }
  return {create,inputPosition};
})();
if(typeof module!=='undefined')module.exports=PhraseHistory;
