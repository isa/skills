// Fit continuously visible rigid withdrawals; keep genuinely captive service units together.
const T=require('../assets/vendor.js');
const {firstContact,firstRelease,mountedContact,minus,dot}=require('./swept-mesh.cjs');
const {endpointReport,sweptInterval,projectOffset}=require('./explosion-inspection.cjs');
const zero=[0,0,0],length=a=>Math.hypot(...a);
const plus=(a,b)=>a.map((v,k)=>v+b[k]),scale=(a,n)=>a.map(v=>v*n);
const unit=a=>scale(a,1/length(a));
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const same=(a,b,epsilon=1e-9)=>length(minus(a,b))<=epsilon;
const at=(p,d)=>dot(p,d);
const center=item=>item.bounds.slice(0,3).map(([a,b])=>(a+b)*.5);

function serviceUnits(data,compounds=[]){
  if(!Array.isArray(compounds))throw Error('Provide an array of documented service assemblies');
  const members=new Map(data.items.map(i=>[i.id,i])),used=new Set();
  const units=compounds.map(c=>{
    if(!Array.isArray(c.parts)||c.parts.length<2||typeof c.reason!=='string'||c.reason.trim().length<16)
      throw Error('Explain why the named physical parts stay assembled');
    return c.parts.map(id=>{
      if(!members.has(id)||used.has(id))throw Error('Invalid or repeated service assembly member '+id);
      used.add(id);return members.get(id);
    });
  });
  for(const i of data.items)if(!used.has(i.id))units.push([i]);
  if(units.length<2&&data.items.length>1)throw Error('The drawing must separate independent service units');
  return units;
}

function join(members){
  const bounds=members[0].bounds.map((_,k)=>[Math.min(...members.map(i=>i.bounds[k][0])),Math.max(...members.map(i=>i.bounds[k][1]))]);
  const frameBox=new T.Box3();for(const i of members)frameBox.union(i.frameBox);
  return {id:members[0].id,bounds,frameBox,members};
}

function checker(data,seats=[]){
  const eps=data.diagonal*1e-7,byId=new Map(data.items.map(i=>[i.id,i])),allow=new Map();
  const key=(a,i,b,j)=>JSON.stringify([a,i,b,j]);
  for(const s of seats){
    const a=byId.get(s.a?.part),b=byId.get(s.b?.part);
    if(!a||!b||a===b||!Number.isInteger(s.a.piece)||!Number.isInteger(s.b.piece)||!a.surfaces[s.a.piece]||!b.surfaces[s.b.piece]||!vector(s.direction)||Math.abs(length(s.direction)-1)>.002||!Number.isFinite(s.maxTravel)||s.maxTravel<=0||typeof s.reason!=='string'||s.reason.trim().length<16)
      throw Error('A mounted fit needs two specific surfaces, a signed unit withdrawal direction, a bounded engagement and its physical reason');
    const A=a.surfaces[s.a.piece],B=b.surfaces[s.b.piece];
    // A declared fit only applies when its surfaces actually meet at the pose being inspected.
    if(!mountedContact(A,B,eps))continue;
    const stop=firstRelease(A,B,s.direction,s.maxTravel,eps);
    allow.set(key(a.id,s.a.piece,b.id,s.b.piece),{direction:s.direction,maxTravel:stop});
    allow.set(key(b.id,s.b.piece,a.id,s.a.piece),{direction:scale(s.direction,-1),maxTravel:stop});
  }
  function conflict(a,b,from,to){
    if(same(from,to,eps))return null;
    const start=projectOffset(from,data.axes),end=projectOffset(to,data.axes);
    if(!sweptInterval(a.bounds,b.bounds,start,end,eps))return null;
    for(let i=0;i<a.pieces.length;i++)for(let j=0;j<b.pieces.length;j++){
      if(!sweptInterval(a.pieces[i],b.pieces[j],start,end,eps))continue;
      const A=a.surfaces[i],B=b.surfaces[j],s=allow.get(key(a.id,i,b.id,j));
      let after=0;
      if(s){
        const d0=dot(from,s.direction),d1=dot(to,s.direction);
        if(d0>=-eps&&d1>d0&&same(from,scale(s.direction,d0),eps*4)&&same(to,scale(s.direction,d1),eps*4)&&d0<s.maxTravel){
          after=Math.min(1,(s.maxTravel-d0)/(d1-d0));
          if(after===1)continue;
        }
      }
      const hit=firstContact(A,B,from,to,eps,after);
      if(hit)return {parts:[a.id,b.id],pieces:[i,j],along:hit};
    }
    return null;
  }
  return conflict;
}

function inspect(data,layout){
  const {parts,stops}=layout,units=serviceUnits(data,layout.compounds),eps=data.diagonal*1e-8;
  if(!Array.isArray(stops)||stops.length<2||stops.length>128||stops[0]!==0||stops.at(-1)!==1||!stops.every((s,k)=>Number.isFinite(s)&&(!k||s>stops[k-1])))throw Error('Use strictly increasing withdrawal stops from zero to one');
  if(!parts||Object.keys(parts).length!==data.items.length||!Number.isFinite(layout.clearance)||layout.clearance<=0)throw Error('Supply all part paths and a positive final clearance');
  for(const u of units)for(const item of u){
    const p=parts[item.id];
    if(!p||!Array.isArray(p.path)||p.path.length!==stops.length||!p.path.every(vector)||!vector(p.offset)||!same(p.path[0],zero,eps)||!same(p.path.at(-1),p.offset,eps))throw Error('Invalid continuous path for '+item.id);
    if(p.mode&&p.mode!=='path')throw Error('Use a continuously visible path for '+item.id);
    if(!p.path.every((x,k)=>same(x,parts[u[0].id].path[k],eps)))throw Error('A service assembly must move as a rigid unit');
  }
  const merged=units.map(join),final=endpointReport({...data,items:merged},parts,Math.max(data.diagonal*.012,layout.clearance));
  const distances=stops.slice(1).map((_,k)=>Math.max(...data.items.map(({id})=>
    length(minus(parts[id].path[k+1],parts[id].path[k])))));
  const routeLength=distances.reduce((sum,d)=>sum+d,0),failures=[];
  for(let k=0;k<distances.length;k++){
    // A tiny slider interval can turn even a smooth polynomial into a visual jump.
    // Bound peak stage speed relative to the entire model's travel budget.
    if(distances[k]>4*routeLength*(stops[k+1]-stops[k])+eps)
      failures.push({stage:[stops[k],stops[k+1]],reason:'Give this withdrawal enough slider travel for its distance'});
  }
  const conflict=checker(data,layout.seats);let count=failures.length;
  for(let i=0;i<units.length;i++)for(let j=i+1;j<units.length;j++){
    let bad=null;
    for(let k=1;k<stops.length&&!bad;k++){
      for(const a of units[i]){
        for(const b of units[j]){
          const from=minus(parts[a.id].path[k-1],parts[b.id].path[k-1]);
          const to=minus(parts[a.id].path[k],parts[b.id].path[k]);
          bad=conflict(a,b,from,to);if(bad){bad.stage=[stops[k-1],stops[k]];break;}
        }
        if(bad)break;
      }
    }
    if(bad){count++;if(failures.length<24)failures.push(bad);}
  }
  return [final,{id:'exploded-travel',kind:'continuous-full-size-surfaces',pass:count===0,failureCount:count,failures,units:units.map(u=>u.map(i=>i.id)),alwaysVisible:true}];
}

// An object may withdraw along an author-specified shaft, bore or port as well as the
// world axes. Use both signs because either half of the assembly can be held stationary.
function directions(data,hints){
  const result=[];
  function add(v){
    if(!vector(v)||length(v)<1e-10)return;
    const n=unit(v);
    if(!result.some(d=>Math.abs(dot(n,d))>.99999))result.push(n);
  }
  for(const list of Object.values(hints||{}))for(const d of list)add(d);
  for(const d of data.axes)add(d.toArray());
  return result;
}
function fit(data){
  const hints=data.scene?.inspection?.withdrawal||{},compounds=hints.compounds||[],seats=hints.seats||[];
  const units=serviceUnits(data,compounds).map(join),axes=directions(data,hints.directions);
  const check=checker(data,seats),freeCache=new Map(),diameter=data.diagonal;
  for(const d of [[1,1,0],[1,-1,0],[0,1,1],[0,1,-1],[1,0,1],[1,0,-1]])if(!axes.some(x=>Math.abs(dot(x,unit(d)))>.99999))axes.push(unit(d));
  const positive=(a,b,axis)=>{
    const k=JSON.stringify([a.id,b.id,axis]);
    if(!freeCache.has(k)){
      const end=scale(axis,diameter*2.1);
      freeCache.set(k,a.members.every(i=>b.members.every(j=>!check(i,j,zero,end))));
    }
    return freeCache.get(k);
  };
  const memo=new Map();
  function divide(items){
    if(items.length===1)return {unit:items[0]};
    const key=JSON.stringify(items.map(i=>i.id).sort());
    if(memo.has(key))return memo.get(key);
    const candidates=[];
    for(const axis of axes){
      const ordered=[...items].sort((a,b)=>at(center(a),axis)-at(center(b),axis)||a.id.localeCompare(b.id));
      const spread=at(center(ordered.at(-1)),axis)-at(center(ordered[0]),axis);
      const cameraAngle=Math.abs(dot(axis,data.axes[5].toArray()));
      for(let n=1;n<items.length;n++){
        const left=ordered.slice(0,n),right=ordered.slice(n);
        const gap=at(center(right[0]),axis)-at(center(left.at(-1)),axis);
        candidates.push({left,right,axis,score:Math.abs(n/items.length-.5)*2-.7*spread/diameter-.45*gap/diameter+.22*cameraAngle});
      }
    }
    candidates.sort((a,b)=>a.score-b.score);
    for(const c of candidates){
      if(c.right.every(a=>c.left.every(b=>positive(a,b,c.axis)))){
        const left=divide(c.left),right=left&&divide(c.right);
        if(left&&right){const branch={left,right,axis:c.axis};memo.set(key,branch);return branch;}
      }
    }
    memo.set(key,null);return null;
  }
  const tree=divide(units);
  if(!tree)throw Error('A full-size rigid withdrawal could not be verified. Supply a signed service direction, an opening sequence or a documented captive unit in inspection.withdrawal. Opened components need an explicit source-supported path.');
  const items=new Map(data.items.map(i=>[i.id,i]));
  function arrange(node,pad){
    if(node.unit){const ids=node.unit.members.map(i=>i.id);return {ids,poses:[Object.fromEntries(ids.map(id=>[id,zero]))]};}
    const a=arrange(node.left,pad),b=arrange(node.right,pad),axis=node.axis;
    function extent(child,dir){
      let low=Infinity,high=-Infinity;
      for(const id of child.ids){
        const part=items.get(id),c=part.frameBox;
        const center=c.getCenter(new T.Vector3()),size=c.getSize(new T.Vector3());
        const middle=dot(center.toArray(),dir),half=size.toArray().reduce((s,x,k)=>s+Math.abs(x*dir[k])*.5,0);
        for(const pose of child.poses){const p=middle+dot(pose[id],dir);low=Math.min(low,p-half);high=Math.max(high,p+half);}
      }
      return [low,high];
    }
    const screen=data.axes.slice(3,5).map(v=>v.toArray());
    const range=dir=>Math.max(0,extent(a,dir)[1]-extent(b,dir)[0]+pad);
    const release=scale(axis,range(axis));
    const ranked=screen.map((dir,i)=>{
      if(dot(dir,axis)<0)dir=scale(dir,-1);
      const side=minus(dir,scale(axis,dot(dir,axis))),norm=length(side),deficit=Math.max(0,range(dir)-dot(release,dir));
      if(deficit<1e-9)return {side:zero,cost:0};
      const move=norm<1e-8?scale(axis,deficit/dot(axis,dir)):scale(side,deficit/(norm*norm));
      return {side:move,cost:length(move)*(i===0?1:1.08)};
    }).sort((x,y)=>x.cost-y.cost);
    const adjusted=plus(release,ranked[0].side),poses=[],total=a.ids.length+b.ids.length;
    function state(delta,k){
      const row={};
      for(const [child,weight] of [[a,-b.ids.length/total],[b,a.ids.length/total]]){
        const shift=scale(delta,weight),pose=child.poses[Math.min(k,child.poses.length-1)];
        for(const id of child.ids)row[id]=plus(pose[id],shift);
      }
      return row;
    }
    poses.push(state(zero,0));
    if(length(release)>1e-9)poses.push(state(release,0));
    if(!same(release,adjusted))poses.push(state(adjusted,0));
    for(let k=1;k<Math.max(a.poses.length,b.poses.length);k++)poses.push(state(adjusted,k));
    return {ids:[...a.ids,...b.ids],poses};
  }
  for(const fraction of [.10,.20,.36,.60,1.0]){
    const {ids,poses}=arrange(tree,diameter*fraction);
    if(poses.length===1)poses.push(poses[0]);
    const distances=poses.slice(1).map((p,i)=>Math.sqrt(Math.max(.00001,...ids.map(id=>length(minus(p[id],poses[i][id]))))));
    const sum=distances.reduce((a,b)=>a+b,0),stops=[0];for(const d of distances)stops.push(stops.at(-1)+d/sum);stops[stops.length-1]=1;
    const parts=Object.fromEntries(ids.map(id=>[id,{path:poses.map(p=>p[id]),offset:poses.at(-1)[id]}]));
    const layout={version:2,clearance:diameter*.015,stops,parts,...(compounds.length?{compounds}:{}),...(seats.length?{seats}:{})};
    if(endpointReport({...data,items:units},parts,layout.clearance).pass)return layout;
  }
  throw Error('The full-size withdrawals are physically clear but their default silhouettes need a better inspection view or authored waypoints');
}
function probe(data,request){
  const {moving,direction,reason}=request;
  if(!Array.isArray(moving)||!moving.length||!vector(direction)||length(direction)<1e-8)throw Error('Specify moving part IDs and a withdrawal direction');
  const known=new Set(data.items.map(i=>i.id));
  if([...moving,...(request.against||[])].some(id=>!known.has(id)))throw Error('Unknown withdrawal part');
  const travel=request.travel??2*data.diagonal;
  if(!Number.isFinite(travel)||travel<=0)throw Error('Use a positive withdrawal length in scene units');
  const d=unit(direction),to=scale(d,travel),eps=data.diagonal*1e-7,end=projectOffset(to,data.axes),origin=end.map(()=>0);
  const movingSet=new Set(moving),obstacles=new Set(request.against||[...known].filter(id=>!movingSet.has(id)));
  const candidateSeats=[],blocked=[];
  for(const a of data.items.filter(p=>movingSet.has(p.id)))for(const b of data.items.filter(p=>obstacles.has(p.id))){
    if(!sweptInterval(a.bounds,b.bounds,origin,end,eps))continue;
    for(let i=0;i<a.pieces.length;i++)for(let j=0;j<b.pieces.length;j++){
      if(!sweptInterval(a.pieces[i],b.pieces[j],origin,end,eps))continue;
      const A=a.surfaces[i],B=b.surfaces[j];
      const selector={a:{part:a.id,piece:i},b:{part:b.id,piece:j}};
      let release=0;
      if(mountedContact(A,B,eps)){
        release=firstRelease(A,B,d,travel,eps);
        if(release>eps)candidateSeats.push({...selector,direction:d,maxTravel:release+2*eps,reason:reason||'Review the source interface and engagement before accepting this measurement.'});
      }
      const hit=firstContact(A,B,zero,to,eps,release/travel);
      if(hit)blocked.push({...selector,stroke:hit.map(t=>t*travel)});
    }
  }
  return {direction:d,travel,candidateSeats,blocked};
}
module.exports={fit,inspect,probe};
