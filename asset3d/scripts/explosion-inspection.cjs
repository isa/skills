/* Fit a full-size inspection layout to measured geometry. Verify visible sweeps continuously. */
const T = require('../assets/vendor.js');
const E = require('../assets/explosion.js');

const cameras = [[840, 590], [390, 500]];
const mid = ([a,b]) => (a+b)/2;
const size = ([a,b]) => b-a;
const spanGap = (a,b) => Math.max(b[0]-a[1], a[0]-b[1]);

function measureParts(scene, groups) {
  const forward = new T.Vector3(...(scene.view?.cameraDirection || scene.inspection?.direction || [.64,.36,1])).normalize();
  const right = new T.Vector3().crossVectors(new T.Vector3(0,1,0),forward);
  if (right.lengthSq()<1e-12) throw Error('Choose a camera direction that also shows the front of the assembly');
  right.normalize();
  const up = new T.Vector3().crossVectors(forward,right).normalize();
  const axes = [new T.Vector3(1,0,0),new T.Vector3(0,1,0),new T.Vector3(0,0,1),right,up,forward];
  const empty = () => axes.map(()=>[Infinity,-Infinity]);
  const world = new T.Vector3(), assembled = new T.Box3();
  const items = groups.map(([id,meshes])=>{
    const bounds=empty(), frameBox=new T.Box3();
    const pieces=meshes.map(({geometry,node})=>{
      const box=empty(),positions=geometry.attributes.position;
      for (let i=0;i<positions.count;i++) {
        world.fromBufferAttribute(positions,i).applyMatrix4(node.matrixWorld);
        for (let a=0;a<axes.length;a++) {
          const v=world.dot(axes[a]);
          box[a][0]=Math.min(box[a][0],v);
          box[a][1]=Math.max(box[a][1],v);
        }
      }
      for(let a=0;a<axes.length;a++){
        bounds[a][0]=Math.min(bounds[a][0],box[a][0]);
        bounds[a][1]=Math.max(bounds[a][1],box[a][1]);
      }
      if(!geometry.boundingBox)geometry.computeBoundingBox();
      frameBox.union(geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
      return box;
    });
    assembled.union(frameBox);
    return {id,bounds,pieces,frameBox};
  });
  return {items,axes,diagonal:assembled.getSize(new T.Vector3()).length()};
}

function projectOffset(offset,axes) {
  const v=new T.Vector3(...offset);
  return axes.map(axis=>v.dot(axis));
}

// An interval of slider travel where two convex bounding slabs can overlap, on all six axes.
// Each occupied volume is inside its measured slabs, including hollow or completely nested pieces.
function sweptInterval(a,b,from,to,epsilon) {
  let enter=0,exit=1;
  for(let k=0;k<a.length;k++) {
    const start=from[k], speed=to[k]-start;
    let low=b[k][0]-a[k][1],high=b[k][1]-a[k][0];
    if(high-low<epsilon*2){low-=epsilon;high+=epsilon;}
    else{low+=epsilon;high-=epsilon;}
    if(Math.abs(speed)<epsilon) {
      if(start<low || start>high)return null;
      continue;
    }
    const t0=(low-start)/speed,t1=(high-start)/speed;
    enter=Math.max(enter,Math.min(t0,t1));
    exit=Math.min(exit,Math.max(t0,t1));
    if(enter>exit || exit<=0 || enter>=1)return null;
  }
  return [Math.max(0,enter),Math.min(1,exit)];
}

function pathConflict(a,b,first,second,axes,epsilon) {
  const stops=[...new Set([0,1,...E.keys(first),...E.keys(second)])].sort((x,y)=>x-y);
  const relative=t=>{
    const p=E.displacement(first,t),q=E.displacement(second,t);
    return projectOffset(p.map((v,k)=>v-q[k]),axes);
  };
  for(let i=1;i<stops.length;i++){
    const start=stops[i-1],end=stops[i],sample=(start+end)/2;
    if(E.visibility(first,sample)===0 || E.visibility(second,sample)===0)continue;
    if(E.travel(first,end)===0 && E.travel(second,end)===0)continue; // unchanged mounted fit
    const from=relative(start),to=relative(end);
    if(!sweptInterval(a.bounds,b.bounds,from,to,epsilon))continue;
    for(let ai=0;ai<a.pieces.length;ai++)for(let bi=0;bi<b.pieces.length;bi++){
      const hit=sweptInterval(a.pieces[ai],b.pieces[bi],from,to,epsilon);
      if(hit)return {parts:[a.id,b.id],pieces:[ai,bi],slider:hit.map(t=>start+(end-start)*t)};
    }
  }
  return null;
}

function entries(data,layout) {
  const ids=new Set(data.items.map(p=>p.id)), table=layout?.parts||{};
  if(layout?.version!==1 || !Number.isFinite(layout.clearance) || layout.clearance<=0 ||
     Object.keys(table).length!==ids.size || Object.keys(table).some(k=>!ids.has(k)))throw Error('The exploded plan must cover every selectable part');
  for(const item of data.items){
    const v=table[item.id];
    if(!v || !['slide','reveal'].includes(v.mode) || !Array.isArray(v.offset) || v.offset.length!==3 || !v.offset.every(Number.isFinite) ||
       !Number.isFinite(v.start)||!Number.isFinite(v.end)||v.start<0||v.start>=v.end||v.end>1)throw Error('Invalid exploded travel for '+item.id);
    if(v.via!==undefined && (v.mode!=='slide' || !Array.isArray(v.via) || v.via.length!==3 || !v.via.every(Number.isFinite)))
      throw Error('Invalid withdrawal waypoint for '+item.id);
  }
  return table;
}

function translated(data,table) {
  return data.items.map(item=>{
    const offset=table[item.id].offset,d=projectOffset(offset,data.axes);
    return {id:item.id,box:item.bounds.map(([lo,hi],k)=>[lo+d[k],hi+d[k]]),
            frame:item.frameBox.clone().translate(new T.Vector3(...offset))};
  });
}

function screenBounds(items,axes,width,height) {
  const union=new T.Box3();
  for(const item of items)union.union(item.frame);
  const center=union.getCenter(new T.Vector3());
  const [right,up,forward]=axes.slice(3),tan=Math.tan(33*Math.PI/360),aspect=width/height;
  let distance=0;
  for(const {frame} of items) {
    for(const x of [frame.min.x,frame.max.x])for(const y of [frame.min.y,frame.max.y])for(const z of [frame.min.z,frame.max.z]){
      const v=new T.Vector3(x,y,z).sub(center),depth=v.dot(forward);
      distance=Math.max(distance,depth+Math.abs(v.dot(up))/(tan*.82),depth+Math.abs(v.dot(right))/(tan*aspect*.85));
    }
  }
  distance*=1.025;
  const origins=axes.slice(3).map(a=>center.dot(a)), focal=height/(2*tan);
  return items.map(({box})=>{
    const ranges=[[Infinity,-Infinity],[Infinity,-Infinity]];
    for(const z of box[5]){
      const scale=focal/(distance-(z-origins[2]));
      if(!(scale>0))throw Error('Part lies behind the exploded camera');
      for(let k=0;k<2;k++)for(const val of box[k+3]){
        const p=(val-origins[k])*scale;
        ranges[k][0]=Math.min(ranges[k][0],p);ranges[k][1]=Math.max(ranges[k][1],p);
      }
    }
    return ranges;
  });
}

function endpointReport(data,table,clearance) {
  const items=translated(data,table),screens=cameras.map(([w,h])=>screenBounds(items,data.axes,w,h));
  let minimumGap=Infinity,minimumPixels=Infinity,failureCount=0;const failures=[];
  for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
    const gap=Math.max(...items[i].box.map((r,k)=>spanGap(r,items[j].box[k])));
    const pixels=Math.min(...screens.map(s=>Math.max(spanGap(s[i][0],s[j][0]),spanGap(s[i][1],s[j][1]))));
    minimumGap=Math.min(minimumGap,gap);minimumPixels=Math.min(minimumPixels,pixels);
    if(gap+1e-8<clearance || pixels<4){
      failureCount++;
      if(failures.length<24)failures.push({parts:[items[i].id,items[j].id],gap,pixels});
    }
  }
  return {id:'exploded-positions',kind:'full-size-clearance',pass:!failureCount,clearance,minimumGap,minimumPixels,failureCount,failures};
}

function inspect(data,layout) {
  const table=entries(data,layout),minimum=data.diagonal*.012;
  const final=endpointReport(data,table,Math.max(minimum,layout.clearance)),failures=[];
  let failureCount=0;
  for(let i=0;i<data.items.length;i++)for(let j=i+1;j<data.items.length;j++){
    const a=data.items[i],b=data.items[j];
    const conflict=pathConflict(a,b,table[a.id],table[b.id],data.axes,data.diagonal*1e-8);
    if(conflict){failureCount++;if(failures.length<24)failures.push(conflict);}
  }
  return [final,{id:'exploded-travel',kind:'continuous-visible-sweep',pass:!failureCount,failureCount,failures,
          slides:data.items.filter(i=>table[i.id].mode==='slide').map(i=>i.id),
          inspectionReveals:data.items.filter(i=>table[i.id].mode==='reveal').map(i=>i.id)}];
}

function shelfLayout(data,padding) {
  const parts=[...data.items].sort((a,b)=>mid(b.bounds[4])-mid(a.bounds[4]) || mid(a.bounds[3])-mid(b.bounds[3]) || a.id.localeCompare(b.id));
  const width=p=>size(p.bounds[3]),height=p=>size(p.bounds[4]);
  const area=parts.reduce((sum,p)=>sum+(width(p)+padding)*(height(p)+padding),0);
  let best;
  for(const ratio of [.82,1,1.15,1.35,1.6,1.9,2.25]) {
    const limit=Math.max(...parts.map(width),Math.sqrt(area*ratio)),rows=[];
    let row;
    for(const p of parts){
      if(!row || row.width+padding+width(p)>limit){row={members:[],width:0,height:0};rows.push(row);}
      row.width+=(row.members.length?padding:0)+width(p);row.height=Math.max(row.height,height(p));
      row.members.push(p);
    }
    const w=Math.max(...rows.map(r=>r.width)),h=rows.reduce((sum,r)=>sum+r.height,0)+padding*(rows.length-1);
    const score=Math.max(w/1.34,h)+.03*(w+h);
    if(!best || score<best.score)best={rows,score,h};
  }
  const centers=data.axes.slice(3).map((_,i)=>(Math.min(...parts.map(p=>p.bounds[3+i][0]))+Math.max(...parts.map(p=>p.bounds[3+i][1])))/2);
  const table={};
  let y=centers[1]+best.h/2;
  for(const row of best.rows){
    let x=centers[0]-row.width/2;
    for(const p of row.members.sort((a,b)=>mid(a.bounds[3])-mid(b.bounds[3]) || a.id.localeCompare(b.id))) {
      const at=[x+width(p)/2,y-row.height/2,centers[2]],off=new T.Vector3();
      for(let k=0;k<3;k++)off.addScaledVector(data.axes[3+k],at[k]-mid(p.bounds[k+3]));
      table[p.id]={offset:off.toArray(),mode:'reveal',start:0,end:1};
      x+=width(p)+padding;
    }
    y-=row.height+padding;
  }
  return table;
}

function fit(data) {
  const clearance=data.diagonal*.015;
  let layout,report;
  for(const fraction of [.045,.075,.12,.19,.32,.52,.85,1.4]){
    layout={version:1,clearance,parts:shelfLayout(data,data.diagonal*fraction)};
    report=endpointReport(data,layout.parts,clearance);
    if(report.pass)break;
  }
  if(!report.pass)throw Error('Could not give every final part a visible gap: '+JSON.stringify(report.failures));
  const order=[...data.items].sort((a,b)=>size(b.bounds[3])*size(b.bounds[4])-size(a.bounds[3])*size(a.bounds[4]));
  const windows=[[0,1],[.10,.90],[.20,.80],[0,.40],[.60,1],[.40,.60],[.4,.5],[.5,.6]];
  const clear=(part,step)=>data.items.every(other=>other===part ||
    !pathConflict(part,other,step,layout.parts[other.id],data.axes,data.diagonal*1e-8));
  for(const part of order){
    const original=layout.parts[part.id];
    const routes=[null];
    for(const axis of data.axes)for(const sign of [-1,1]){
      // Withdraw along a shaft or viewing axis before carrying the part to its final cell.
      const travel=axis.clone().multiplyScalar(sign*data.diagonal*.55);
      routes.push(travel.toArray());
    }
    choose:for(const via of routes)for(const [start,end] of windows){
      const proposed={...original,mode:'slide',start,end,...(via?{via}:{})};
      if(clear(part,proposed)){
        layout.parts[part.id]=proposed;break choose;
      }
    }
  }
  // Stagger cutaway reveals so that visible context remains while a captured member changes views.
  const fadeWindows=[[0,.3],[.175,.475],[.35,.65],[.525,.825],[.7,1],[0,.55],[.45,1],[.15,.85],[0,1]];
  for(const part of order){
    if(layout.parts[part.id].mode!=='reveal')continue;
    let best=Infinity,chosen=layout.parts[part.id];
    for(const [start,end] of fadeWindows){
      const candidate={...chosen,start,end};
      if(!clear(part,candidate))continue;
      let cost=0;
      for(let i=0;i<=40;i++){
        const missing=order.reduce((sum,other)=>sum+1-E.visibility(other===part?candidate:layout.parts[other.id],i/40),0);
        cost+=missing*missing;
      }
      if(cost<best){chosen=candidate;best=cost;}
    }
    layout.parts[part.id]=chosen;
  }
  return layout;
}

module.exports={measureParts,fit,inspect};
