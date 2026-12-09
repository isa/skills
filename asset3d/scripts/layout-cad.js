const source=inputs.source,inspection=inputs.inspection,unitScale=inputs.unitScale;
for(const [index,axis] of ['x','y','z'].entries())
  Object.defineProperty(Array.prototype,axis,{get(){return this[index];},set(v){this[index]=v;}});
const S=unitScale.sceneUnitsPerSourceUnit,rad=d=>d*Math.PI/180;
const out={unitScale,landmarks:{},dimensions:{},parts:[],groups:[],checks:[],stages:[],period:6,playback:'loop'};
const L=out.landmarks,D=out.dimensions;
const add=(p,q)=>p.map((v,i)=>v+q[i]),sub=(p,q)=>p.map((v,i)=>v-q[i]),scale=(p,s)=>p.map(v=>v*s);
function landmark(id,p){
  if(arguments.length===1){if(!Object.prototype.hasOwnProperty.call(L,id))throw Error('Unknown landmark '+id);return L[id];}
  if(!Array.isArray(p)||p.length!==3||p.some(v=>!Number.isFinite(v)))throw Error('Invalid landmark '+id);
  if(/^[A-Za-z_$][\w$]*$/.test(id)&&(!(id in globalThis)||(Object.hasOwn(L,id)&&globalThis[id]===L[id])))globalThis[id]=p;
  return L[id]=p;
}
function dim(id,n){if(!Number.isFinite(n))throw Error('Invalid dimension '+id);return D[id]=n;}
function group(id,instructions){out.groups.push({id,instructions});}
function part(id,name,why,at,group,form,options={}){
  if(!Array.isArray(at)||at.length!==3)throw Error('No world pivot for '+id);
  // Automatic display-only explode lanes are available when the author omits this optional UI parameter.
  const i=out.parts.length,angle=i*2.39996323;
  const explode=[Math.cos(angle)*1.65,((i%5)-2)*.32,Math.sin(angle)*1.65];
  out.parts.push({id,name,why,at,group,form,shell:false,explode,...options});
}
function joint(a,b,worldPoint){
  const left=out.parts.find(p=>p.id===a),right=out.parts.find(p=>p.id===b);
  if(!left||!right)throw Error('Register both joint parts before connecting '+a+' and '+b);
  out.checks.push({kind:'joint',a,b,pa:sub(worldPoint,left.at),pb:sub(worldPoint,right.at)});
}

// Shared vector and rotation arithmetic. Quaternions use [x,y,z,w].
function unit3(v){
  const length=Math.hypot(...v);
  if(!Number.isFinite(length)||length<1e-12)throw Error('A direction requires a nonzero vector');
  return v.map(n=>n/length);
}
const dot3=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross3=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function quatAxis(axis,angleRadians){
  return [...scale(unit3(axis),Math.sin(angleRadians/2)),Math.cos(angleRadians/2)];
}
function quatBetween(from,to){
  const a=unit3(from),b=unit3(to),w=1+dot3(a,b);
  if(w<1e-10){
    const ortho=Math.abs(a[0])<.8?[1,0,0]:[0,1,0];
    return [...unit3(cross3(a,ortho)),0];
  }
  const q=[...cross3(a,b),w],n=Math.hypot(...q);
  return q.map(v=>v/n);
}
function quatMul(a,b){
  return [...add(add(scale(a.slice(0,3),b[3]),scale(b.slice(0,3),a[3])),cross3(a,b)),a[3]*b[3]-dot3(a,b)];
}
function quatRotate(q,v){
  const t=scale(cross3(q,v),2);
  return add(v,add(scale(t,q[3]),cross3(q,t)));
}
function quatEulerXYZ(q){
  const [x,y,z,w]=q,n=Math.hypot(...q);
  if(Math.abs(n-1)>1e-6)throw Error('Use a unit quaternion for XYZ angles');
  const sine=Math.max(-1,Math.min(1,2*(x*z+w*y)));
  const gimbal=Math.abs(sine)>=.9999999;
  const rx=gimbal?Math.atan2(2*(y*z+w*x),1-2*(x*x+z*z)):Math.atan2(2*(w*x-y*z),1-2*(x*x+y*y));
  const rz=gimbal?0:Math.atan2(2*(w*z-x*y),1-2*(y*y+z*z));
  return [rx,Math.asin(sine),rz].map(r=>180*r/Math.PI);
}
function solve1D(fn,lo,hi,tolerance=1e-9){
  if(!(lo<hi&&tolerance>0))throw Error('Supply an ordered root bracket and positive tolerance');
  let a=fn(lo),b=fn(hi);
  if(!Number.isFinite(a)||!Number.isFinite(b)||a*b>0)throw Error('Root bracket must straddle a zero');
  if(a===0)return lo;
  if(b===0)return hi;
  for(let i=0;i<80&&hi-lo>tolerance;i++){
    const mid=(lo+hi)/2,c=fn(mid);
    if(!Number.isFinite(c))throw Error('Non-finite residual inside the root bracket');
    if(c===0)return mid;
    if((c<0)===(a<0)){lo=mid;a=c;}else hi=mid;
  }
  return (lo+hi)/2;
}

function applyLayout(change){
  // A declarative correction uses the same physical part and group identities as the drawing.
  for(const [id,values] of Object.entries(change.parts||{})){
    const part=out.parts.find(p=>p.id===id);
    if(!part)throw Error('Unknown part in layout update: '+id);
    for(const [key,value] of Object.entries(values)){
      if(!['at','parent','motion','form','why','name','explode','shell','instrument'].includes(key))
        throw Error('Unknown property in layout update: '+key);
      if(value===null)delete part[key];else part[key]=value;
    }
  }
  for(const [id,position] of Object.entries(change.landmarks||{}))landmark(id,position);
  for(const [id,instructions] of Object.entries(change.groups||{})){
    const group=out.groups.find(g=>g.id===id);
    if(!group||typeof instructions!=='string')throw Error('Provide source-linked instructions for the registered group '+id);
    group.instructions=instructions;
  }
  for(const key of ['tracks','drives','instruments','checks','stages','steps','period','playback','finishes','palette'])
    if(Object.hasOwn(change,key))out[key]=change[key];
}
