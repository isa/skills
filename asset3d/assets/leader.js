/* An opaque, constant-size point at the selected surface in canvas coordinates. */
const AssemblyMarker=(()=>{
  const ns='http://www.w3.org/2000/svg';
  function attach(viewer,{canvas,svg,avoid,target}){
    const marker=document.createElementNS(ns,'g');
    marker.setAttribute('class','selection-dot');
    for(const [radius,fill] of [[7.5,'#1c2023'],[5.25,'#ffffff'],[2.65,'#1c2023']]){
      const disc=document.createElementNS(ns,'circle');
      disc.setAttribute('r',radius);disc.setAttribute('fill',fill);marker.append(disc);
    }
    svg.append(marker);svg.setAttribute('aria-hidden','true');svg.style.pointerEvents='none';
    function hide(){svg.setAttribute('hidden','');svg.style.visibility='hidden';}
    hide();
    const stateOff=viewer.on('statechange',s=>{if(!s.labels||!s.selected||s.focused)hide();});
    const moveOff=viewer.on('anchor',a=>{
      if(!a.visible||(target&&!target.getClientRects().length)){hide();return;}
      const stage=canvas.getBoundingClientRect();
      const x=stage.left+a.x*stage.width/a.width,y=stage.top+a.y*stage.height/a.height;
      const obstacle=avoid?.getBoundingClientRect();
      if(obstacle&&x>=obstacle.left&&x<=obstacle.right&&y>=obstacle.top&&y<=obstacle.bottom){hide();return;}
      svg.removeAttribute('hidden');svg.style.visibility='visible';
      const overlay=svg.getBoundingClientRect();
      marker.setAttribute('transform','translate('+(x-overlay.left)+' '+(y-overlay.top)+')');
    });
    const off=()=>{stateOff();moveOff();destroyOff();marker.remove();hide();};
    const destroyOff=viewer.on('destroy',off);
    return off;
  }
  return {attach};
})();
