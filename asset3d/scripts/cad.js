// Pure construction API evaluated inside QuickJS. No host objects are exposed.
for(const [index,axis] of ['x','y','z'].entries())
  Object.defineProperty(Array.prototype,axis,{get(){return this[index];},set(v){this[index]=v;}});
const L=layout.landmarks||{}, D=layout.dimensions||{}, S=layout.unitScale.sceneUnitsPerSourceUnit;
const TAU=2*Math.PI, radians=x=>x*Math.PI/180, degrees=x=>x*180/Math.PI;
const add=(p,q)=>p.map((n,i)=>n+q[i]), sub=(p,q)=>p.map((n,i)=>n-q[i]);
const scale=(p,s)=>p.map(v=>v*s), mid=(a,b)=>scale(add(a,b),.5);
const origins=Object.fromEntries(layout.parts.map(p=>[p.id,p.at]));
const allowed=new Set(layout.parts.filter(p=>p.group===group).map(p=>p.id));
const result={pieces:{},tracks:{},motions:{}};
const ownerScope=[];
const fromUnits=value=>Array.isArray(value)?value.map(n=>n*S):value*S;
const offsetUnits=(worldPoint,sourceOffset)=>add(worldPoint,fromUnits(sourceOffset));
function datum(anchor){
  if(Array.isArray(anchor)&&anchor.length===1)return datum(anchor[0]);
  if(typeof anchor==='string'){
    const point=L[anchor]||origins[anchor];
    if(!Array.isArray(point))throw Error('Unknown world landmark or part '+anchor);
    return point.slice();
  }
  if(Array.isArray(anchor)&&anchor.length===4&&typeof anchor[0]==='string')
    return offsetUnits(datum(anchor[0]),anchor.slice(1));
  if(anchor&&Array.isArray(anchor.between)&&anchor.between.length===2&&Number.isFinite(anchor.t)){
    const [a,b]=anchor.between.map(datum);
    return offsetUnits(add(a,scale(sub(b,a),anchor.t)),anchor.offset||[0,0,0]);
  }
  throw Error('Invalid anchor '+JSON.stringify(anchor)+'. Every station needs its own name or ["name",dx,dy,dz] in source units, or {between:[start,end],t:fraction,offset:[dx,dy,dz]}. Available landmarks: '+Object.keys(L).join(', '));
}
function drawForms(partId,forms,defaults={}){
  withPart(partId,()=>{
    for(const f of forms){
      const mat=f.mat||defaults.mat,attr={...defaults.extra,...f.extra};
      if(!f.id)throw Error('Name each physical feature in the source-unit drawing');
      const origin=f.origin||defaults.origin,axis=['x','y','z'].indexOf(f.axis||defaults.axis);
      function point(anchor){
        if(origin&&Array.isArray(anchor)&&anchor.length===3&&anchor.every(Number.isFinite))return offsetUnits(datum(origin),anchor);
        if(origin&&axis>=0&&Number.isFinite(anchor)){
          const v=[0,0,0];v[axis]=anchor;return offsetUnits(datum(origin),v);
        }
        return datum(anchor);
      }
      if(f.shape==='rod')rod(f.id,point(f.a),point(f.b),fromUnits(f.diameter),mat,attr);
      else if(f.shape==='tube')tube(f.id,f.path.map(point),fromUnits(f.radius),mat,attr);
      else if(f.shape==='sweep')sweep(f.id,f.stations.map(([station,rx,ry])=>({at:point(station),rx:fromUnits(rx),ry:fromUnits(ry)})),mat,f.side||[0,0,1],f.sides||16,attr);
      else if(f.shape==='lathe')lathe(f.id,point(f.at),f.profile.map(fromUnits),mat,f.rot||zero,attr);
      else body(f.id,f.shape,point(f.at),fromUnits(f.size),mat,f.rot||zero,attr);
    }
  });
}
function ownerOf(id){
  if(allowed.has(id))return id;
  if(!Object.prototype.hasOwnProperty.call(origins,id)&&typeof id==='string'&&id.length>0){
    const namedOwner=ownerScope[ownerScope.length-1]||(allowed.size===1?[...allowed][0]:null);
    if(namedOwner)return namedOwner;
  }
  throw Error('Unknown physical part '+id+' in group '+group+'. Assigned owners: '+[...allowed].join(', '));
}
function withPart(id,draw){
  if(!allowed.has(id))throw Error('Choose a registered part from '+[...allowed].join(', '));
  ownerScope.push(id);
  try{return draw();}finally{ownerScope.pop();}
}
function local(id,p){
  const owner=ownerOf(id);
  if(!Array.isArray(p)||p.length!==3||p.some(n=>!Number.isFinite(n)))throw Error(id+' needs a finite world position [x,y,z], received '+JSON.stringify(p));
  return sub(p,origins[owner]);
}
const zero=[0,0,0];
function put(id,p){
  const owner=ownerOf(id);
  if(!p || typeof p!=='object' || !p.shape)throw Error('Supply a native piece for '+id);
  if(owner!==id)p.featureName=id;
  (result.pieces[owner]??=[]).push(p);
  return p;
}
function body(id,shape,center,size,mat,rot=zero,extra={}){
  return put(id,{shape,at:local(id,center),size,mat,rot,...extra});
}
function rod(id,a,b,diameter,mat,extra={}){
  const [x,y,z]=sub(b,a),length=Math.hypot(x,y,z);
  if(length<=1e-9)throw Error('Coincident ends of a strut on '+id);
  return body(id,'cylinder',mid(a,b),[diameter,length,diameter],mat,
    [degrees(Math.atan2(z,y)),0,-degrees(Math.asin(x/length))],extra);
}
function tube(id,path,radius,mat,extra={}){
  return put(id,{shape:'tube',path:path.map(p=>local(id,p)),radius,mat,...extra});
}
function lathe(id,center,profile,mat,rot=zero,extra={}){
  return put(id,{shape:'lathe',at:local(id,center),profile,mat,rot,...extra});
}
function surfaceGrid(id,uSegments,vSegments,point,mat,options={}){
  if(typeof mat!=='string')throw Error('surfaceGrid material needs a semantic key such as graphite. Set the pigment with {color:"#RRGGBB"} in the final options argument.');
  if(![uSegments,vSegments].every(n=>Number.isInteger(n)&&n>0&&n<=120)||typeof point!=='function')
    throw Error('A parametric surface needs 1–120 cells per axis and a world-point function');
  const {thickness=0,bottomY,omit=()=>false,flip=false,...appearance}=options;
  if(!Number.isFinite(thickness)||thickness<0||typeof omit!=='function')throw Error('Use a nonnegative surface thickness and a cell mask function');
  if(bottomY!==undefined&&(!Number.isFinite(bottomY)||thickness!==0))throw Error('Choose either a horizontal bottomY in world coordinates or a positive thickness');
  const solid=thickness>0||bottomY!==undefined;
  const localBottom=bottomY===undefined?null:bottomY-origins[ownerOf(id)][1];
  const vertices=[],faces=[],top=new Map(),border=new Map();
  function vertex(i,j){
    const key=j*(uSegments+1)+i;
    if(!top.has(key)){
      top.set(key,vertices.length);
      vertices.push(local(id,point(i/uSegments,j/vSegments)));
    }
    return top.get(key);
  }
  function borderEdge(a,b){
    const key=Math.min(a,b)+','+Math.max(a,b);
    if(border.has(key))border.delete(key);else border.set(key,[a,b]);
  }
  for(let j=0;j<vSegments;j++)for(let i=0;i<uSegments;i++){
    if(omit((i+.5)/uSegments,(j+.5)/vSegments))continue;
    const a=vertex(i,j),b=vertex(i+1,j),c=vertex(i+1,j+1),d=vertex(i,j+1);
    faces.push([a,d,b],[b,d,c]);
    if(solid){borderEdge(a,d);borderEdge(d,c);borderEdge(c,b);borderEdge(b,a);}
  }
  if(!faces.length)throw Error('The surface mask removed every cell');
  if(solid){
    const n=vertices.length,topFaces=faces.length;
    for(let i=0;i<n;i++){
      const [x,y,z]=vertices[i];
      if(localBottom!==null&&localBottom>=y)throw Error('The section bottomY must be below every sampled top vertex');
      vertices.push([x,localBottom??(y-thickness),z]);
    }
    for(let i=0;i<topFaces;i++){const [a,b,c]=faces[i];faces.push([c+n,b+n,a+n]);}
    for(const [a,b] of border.values())faces.push([b,a,a+n],[b,a+n,b+n]);
  }
  if(flip)for(const face of faces)face.reverse();
  return put(id,{shape:'mesh',mat,vertices,faces,...appearance});
}
function batch(id,draw){
  const owner=ownerOf(id),items=result.pieces[owner]??=[];
  const start=items.length;
  withPart(owner,draw);
  const pieces=items.splice(start);
  if(pieces.length)items.push({shape:'batch',pieces});
}
function rollerCircuit(id,key,pulleys,pitch,width,height,advance,options={}){
  // Parallel sprockets in travel order. A positive winding is clockwise.
  const xy=pulleys.map(p=>p.at), w=pulleys.map(p=>p.winding);
  const r=pulleys.map(p=>constructionVersion===1?p.teeth*pitch/TAU:pitch/(2*Math.sin(Math.PI/p.teeth)));
  const maxSkew=options.maxLateralAngle,pinSpan=options.pinSpan;
  if(pinSpan!==undefined&&(!Number.isFinite(pinSpan)||pinSpan<width))
    throw Error('The pin span is the full width over the pin ends and must reach both outside plates');
  if(maxSkew!==undefined&&(!Number.isFinite(maxSkew)||maxSkew<=0||maxSkew>=90))
    throw Error('Give the supported lateral chain angle in degrees between 0 and 90');
  if(maxSkew===undefined&&new Set(xy.map(p=>p[2].toFixed(6))).size!==1)
    throw Error('All pulley centers must share a plane unless the chain permits a documented lateral angle');
  const entry=[],exit=[],pts=[];
  for(let i=0;i<xy.length;i++){
    const j=(i+1)%xy.length,[x,y]=sub(xy[j],xy[i]),distance=Math.hypot(x,y);
    const heading=Math.atan2(y,x)-Math.asin((w[i]*r[i]-w[j]*r[j])/distance);
    if(!Number.isFinite(heading))throw Error('Pitch circles need a real common tangent');
    if(maxSkew!==undefined){
      const tangentLength=Math.sqrt(distance*distance-(w[i]*r[i]-w[j]*r[j])**2);
      const skew=degrees(Math.atan2(Math.abs(xy[j][2]-xy[i][2]),tangentLength));
      if(skew>maxSkew+1e-9)throw Error('Free span '+i+' to '+j+' has a lateral angle of '+skew.toFixed(3)+' degrees, above '+maxSkew);
    }
    exit[i]=heading+w[i]*Math.PI/2;entry[j]=heading+w[j]*Math.PI/2;
  }
  const lengths=[],wrap=[],atAngle=(i,angle)=>add(xy[i],[r[i]*Math.cos(angle),r[i]*Math.sin(angle),0]);
  let distance=0;
  for(let i=0;i<xy.length;i++){
    const first=atAngle(i,entry[i]);
    if(pts.length)distance+=Math.hypot(...sub(first,pts[pts.length-1]));
    lengths[i]=distance;
    const delta=-w[i]*(((w[i]*(entry[i]-exit[i]))%TAU+TAU)%TAU);
    const n=Math.max(2,Math.ceil(Math.abs(delta)/radians(3)));
    for(let s=0;s<=n;s++){
      const p=atAngle(i,entry[i]+delta*s/n);
      if(s)distance+=Math.hypot(...sub(p,pts[pts.length-1]));
      pts.push(p);
    }
  }
  // Keep the transmission uncrossed in side elevation. Winding determines the tangent branch.
  const orient=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  for(let i=0;constructionVersion>=2&&i<pts.length;i++)for(let j=i+2;j<pts.length;j++){
    if(i===0&&j===pts.length-1)continue;
    const a=pts[i],b=pts[(i+1)%pts.length],c=pts[j],d=pts[(j+1)%pts.length];
    if(orient(a,b,c)*orient(a,b,d)<-1e-12&&orient(c,d,a)*orient(c,d,b)<-1e-12)
      throw Error('The chain crosses itself in side elevation. Correct the tangent branches by checking pulley order, winding signs and the actual return-guide locations.');
  }
  distance+=Math.hypot(...sub(pts[0],pts[pts.length-1]));
  const count=2*Math.round(distance/(2*pitch));
  if(count<4||count>360||Math.abs(distance/count-pitch)>pitch*.012)
    throw Error('Adjust the tensioner to fit an even number of chain pitches. Path '+distance+' with pitch '+pitch);
  result.tracks[key]={points:pts.map(p=>local(id,p)),normal:[0,0,1],segments:count,advance};
  if(maxSkew!==undefined)result.tracks[key].maxLateralAngle=maxSkew;
  for(let i=0;i<count;i++)put(id,{shape:'chainLink',mat:'steel',size:[pitch,height,width],outer:i%2===0,...(pinSpan===undefined?{}:{pinSpan}),motion:{kind:'track',track:key,index:i}});
  return {count,effectivePitch:distance/count,toothPhaseDegrees:entry.map((a,i)=>degrees(a-w[i]*(.5*pitch-lengths[i]%pitch)/r[i]))};
}

function animate(id, pose, intervals=96){
  if(!allowed.has(id) || !Number.isInteger(intervals) || intervals<1 || intervals>384)throw Error('Use an assigned part and 1–384 intervals');
  const frames=[];
  for(let i=0;i<=intervals;i++){const t=i/intervals,p=pose(t);frames.push([t,...(p.at||zero),...(p.rot||zero),...(p.scale||[1,1,1])]);}
  result.motions[id]={kind:'keyframes',frames};
}
const dot=(a,b)=>a.reduce((s,n,i)=>s+n*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function normalized(v){
  const n=Math.hypot(...v);if(n<1e-10)throw Error('A path needs distinct stations and a transverse reference direction');
  return scale(v,1/n);
}
function sweep(id,stations,mat,side=[0,0,1],sides=16,extra={}){
  if(!Array.isArray(stations)||stations.length<2||!Number.isInteger(sides)||sides<4||sides>96)throw Error('Give a sweep at least two stations and 4–96 perimeter samples');
  const vertices=[],faces=[];
  let transverse=normalized(side);
  stations.forEach((s,i)=>{
    const tangent=normalized(sub(stations[Math.min(i+1,stations.length-1)].at,stations[Math.max(0,i-1)].at));
    if(Math.abs(dot(tangent,transverse))>.9999)transverse=Math.abs(tangent[0])<.8?[1,0,0]:[0,1,0];
    transverse=normalized(sub(transverse,scale(tangent,dot(transverse,tangent))));
    const other=cross(tangent,transverse);
    for(let j=0;j<sides;j++){
      const a=TAU*j/sides;
      const p=add(s.at,add(scale(transverse,s.rx*Math.cos(a)),scale(other,s.ry*Math.sin(a))));
      vertices.push(local(id,p));
      if(i>0){
        const b=(i-1)*sides+j,c=(i-1)*sides+(j+1)%sides;
        faces.push([b,c,c+sides],[b,c+sides,b+sides]);
      }
    }
  });
  const last=(stations.length-1)*sides;
  for(let j=1;j<sides-1;j++)faces.push([0,j+1,j],[last,last+j,last+j+1]);
  return put(id,{shape:'mesh',mat,vertices,faces,...extra});
}
function helix(id,start,end,radius,wireRadius,turns,mat,extra={}){
  if(!(radius>wireRadius&&wireRadius>0&&turns>0))throw Error('Give the coil positive radii and turns');
  const axis=normalized(sub(end,start));
  const x=normalized(cross(axis,Math.abs(axis[0])<.85?[1,0,0]:[0,0,1])),z=cross(axis,x);
  const n=Math.min(126,Math.max(24,Math.ceil(turns*14))),points=[];
  for(let i=0;i<=n;i++){
    const f=i/n,a=f*TAU*turns;
    points.push(add(add(start,scale(sub(end,start),f)),add(scale(x,radius*Math.cos(a)),scale(z,radius*Math.sin(a)))));
  }
  return tube(id,points,wireRadius,mat,extra);
}
