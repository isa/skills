/* Physical frames stay at operating phase zero while the inspection drawing opens. */
const AssemblyExplosion = (() => {
  const clamp=value=>Math.max(0,Math.min(1,value));
  function entry(scene,part){
    const layout=scene.view?.explosion;
    return layout?.version===1?layout.parts[part.id]:{offset:part.explode,mode:'slide',start:0,end:1};
  }
  function progress(step,amount){return clamp((amount-step.start)/(step.end-step.start));}
  function travel(step,amount){
    if(step.mode!=='reveal')return progress(step,amount);
    const [a,b]=invisibleWindow(step);
    if(amount<=a)return 0;
    if(amount>=b)return 1;
    return (amount-a)/(b-a);
  }
  function displacement(step,amount){
    const u=travel(step,amount);
    if(step.mode==='slide'&&step.via){
      if(u<=.5)return step.via.map(n=>n*(2*u));
      return step.via.map((n,i)=>n+(step.offset[i]-n)*(2*u-1));
    }
    return step.offset.map(n=>n*u);
  }
  function visibility(step,amount){
    if(step.mode!=='reveal'||amount<=step.start||amount>=step.end)return 1;
    const [a,b]=invisibleWindow(step);
    if(amount<a)return (a-amount)/(a-step.start);
    if(amount>b)return (amount-b)/(step.end-b);
    return 0;
  }
  function invisibleWindow(step){
    const width=step.end-step.start;
    return [step.start+.4*width,step.start+.6*width];
  }
  function keys(step){
    if(step.mode==='reveal')return [step.start,...invisibleWindow(step),step.end];
    if(step.via)return [step.start,step.start+(step.end-step.start)/2,step.end];
    return [step.start,step.end];
  }
  // FBX bakes whole frames. Place every change of slope on a frame to keep a moving
  // reveal entirely hidden, including staged windows shorter than one nominal frame.
  function exchangeTimeline(steps){
    const stops=[...new Set([0,1,...steps.flatMap(keys)])].sort((a,b)=>a-b);
    const matches=n=>stops.every(u=>Math.abs(u*n-Math.round(u*n))<1e-7);
    let ticks=60;
    while(ticks<=600&&!matches(ticks))ticks++;
    if(ticks>600)ticks=60;
    // Preserve distinct boundaries even if two parts choose nearly identical
    // decimal times. glTF keys are strictly increasing and FBX bakes whole frames.
    const frames=[0];
    for(const u of stops.slice(1))frames.push(Math.max(frames[frames.length-1]+1,Math.round(u*ticks)));
    return {stops,frames,frameCount:frames[frames.length-1]};
  }
  function frameAt(timeline,u){
    const i=timeline.stops.indexOf(u);
    return timeline.frames[i];
  }
  function amountAt(timeline,frame){
    const {stops,frames}=timeline;
    const boundary=frames.indexOf(frame);if(boundary>=0)return stops[boundary];
    let i=1;while(i<frames.length-1&&frame>frames[i])i++;
    return stops[i-1]+clamp((frame-frames[i-1])/(frames[i]-frames[i-1]))*(stops[i]-stops[i-1]);
  }
  return {entry,travel,displacement,visibility,keys,invisibleWindow,exchangeTimeline,frameAt,amountAt};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=AssemblyExplosion;
