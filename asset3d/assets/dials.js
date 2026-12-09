/* The dial texture and enlarged dial use the same markings and scale. */
const AssemblyDial = (() => {
  const inferred=new WeakMap();
  function decimals(dial){
    if(Number.isInteger(dial.decimals))return Math.max(0,Math.min(6,dial.decimals));
    if(inferred.has(dial))return inferred.get(dial);
    const values=[...new Set((dial.samples||[]).map(pair=>pair[1]).filter(Number.isFinite))];
    let digits=1;
    if(values.length<=32){
      while(digits<6&&new Set(values.map(v=>v.toFixed(digits))).size!==values.length)digits++;
    }else{
      const span=Math.abs(dial.max-dial.min);
      if(span>0)digits=Math.max(1,Math.min(6,Math.ceil(-Math.log10(span/100))));
    }
    inferred.set(dial,digits);return digits;
  }
  function formatReading(dial,value){return value.toFixed(decimals(dial));}
  function draw(canvas,dial,value=null,compact=false) {
    const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);ctx.save();ctx.scale(w,h);
    const cx=.5,cy=.5,r=.475;
    ctx.fillStyle='#faf7eb';ctx.beginPath();ctx.arc(cx,cy,.5,0,2*Math.PI);ctx.fill();
    const point=(angle,radius)=>[cx+Math.sin(angle)*radius,cy-Math.cos(angle)*radius];
    const angle=v=>(-125+250*(v-dial.min)/(dial.max-dial.min))*Math.PI/180;
    const stops=dial.marks, ink='#343a3c';
    ctx.strokeStyle=ink;ctx.lineCap='round';
    for(let i=0;i<stops.length-1;i++)for(let j=1;j<4;j++){
      const a=angle(stops[i]+(stops[i+1]-stops[i])*j/4);
      ctx.lineWidth=.006;ctx.beginPath();ctx.moveTo(...point(a,r*.57));ctx.lineTo(...point(a,r*.665));ctx.stroke();
    }
    for(const v of stops){
      const a=angle(v);ctx.lineWidth=.012;ctx.beginPath();ctx.moveTo(...point(a,r*.52));ctx.lineTo(...point(a,r*.665));ctx.stroke();
      ctx.fillStyle=ink;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='600 '+(compact?.103:.119)+'px Arial, sans-serif';
      // Font size is expressed in normalized canvas units.
      ctx.fillText(String(v),...point(a,r*(compact?.84:.85)));
    }
    ctx.font='600 .092px Arial, sans-serif';ctx.textAlign='center';ctx.fillStyle='#424a49';
    ctx.fillText(dial.unit,cx,.73);
    if(value!==null){
      const a=angle(value);
      ctx.strokeStyle='#a04b38';ctx.lineWidth=.017;ctx.beginPath();ctx.moveTo(...point(a,-.067));ctx.lineTo(...point(a,.30));ctx.stroke();
      ctx.fillStyle='#3d4443';ctx.beginPath();ctx.arc(cx,cy,.035,0,2*Math.PI);ctx.fill();
    }
    ctx.restore();
  }
  function texture(dial){
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;draw(canvas,dial);
    const map=new A3D.CanvasTexture(canvas);map.colorSpace=A3D.SRGBColorSpace;
    return map;
  }
  return {texture,draw,decimals,formatReading};
})();
