/* Use the exact same kinematics as the viewer and sample the assembled mechanism. */
const fs = require('node:fs');
const T = require('./vendor.js');
const M = require('./motion.js');
const G = require('./geometry.js');
function seatPorts(s) {
  const parts=new Map(s.parts.map(p=>[p.id,p]));
  const rig=M.rig(s);rig.tick(0);
  const world=(id,p)=>rig.frames.get(id).localToWorld(new T.Vector3(...(p||[0,0,0])));
  for(const c of s.checks||[]){
    if(c.kind!=='path')continue;
    const p=parts.get(c.part)?.pieces[c.piece];
    if(p?.shape!=='tube'||!parts.has(c.a)||!parts.has(c.b))continue;
    const pose=new T.Object3D();M.actuator(pose,p,s.instruments);pose.updateMatrix();
    const inv=new T.Matrix4().multiplyMatrices(rig.frames.get(c.part).matrixWorld,pose.matrix).invert();
    const start=world(c.a,c.pa).applyMatrix4(inv),end=world(c.b,c.pb).applyMatrix4(inv);
    const old=p.path;
    const d0=start.sub(new T.Vector3(...old[0])),d1=end.sub(new T.Vector3(...old.at(-1)));
    if(d0.length()<.001&&d1.length()<.001)continue;
    // Install flexible tubes on their declared ports; keep interior bends.
    const next=old.map((pt,i)=>{
      const f=i/(old.length-1);
      return new T.Vector3(...pt).addScaledVector(d0,(1-f)**3).addScaledVector(d1,f**3).toArray();
    });
    p.path=next;
    for(const item of parts.get(c.part).pieces)if(item.motion?.kind==='flow'&&JSON.stringify(item.motion.path)===JSON.stringify(old))item.motion.path=next;
  }
  return s;
}
function verify(s) {
  const rig=M.rig(s);
  const specs=new Map(s.parts.map(p=>[p.id,p]));
  const checks=s.checks||[];
  if(!checks.length)throw Error('Supply operating constraints for this assembly.');
  const group=id=>{ if(!specs.has(id))throw Error('Unknown constrained part '+id);return rig.frames.get(id);};
  const point=(id,at)=>group(id).localToWorld(new T.Vector3(...(at||[0,0,0])));
  const maxTolerance=.035;
  const need=(test,why)=>{if(!test)throw Error(why);};
  function wheel(id) {
    const p=specs.get(id)?.pieces.find(p=>['gear','internalGear'].includes(p.shape));
    need(p,'Expected a toothed wheel on '+id);
    const local=new T.Object3D();M.actuator(local,p);local.updateMatrix();
    const w=new T.Matrix4().multiplyMatrices(group(id).matrixWorld,local.matrix);
    return {p,center:new T.Vector3().setFromMatrixPosition(w),axis:new T.Vector3(0,1,0).transformDirection(w),
      tooth:new T.Vector3(1,0,0).transformDirection(w),r:p.size[0]/2,n:p.teeth,internal:p.shape==='internalGear'};
  }
  // Tooth phase uses the same zero angle as the involute geometry.
  function phase(w,dir) {
    const perp=new T.Vector3().crossVectors(w.axis,w.tooth);
    return Math.atan2(dir.dot(perp),dir.dot(w.tooth))*w.n/(2*Math.PI);
  }
  const seenMoving=new Set(),ranges=new Map(),leafTests=new Map();
  const transported=[],portBodies=new Map();
  function portBounds(id){
    if(!portBodies.has(id)){
      const boxes=[];
      for(const piece of specs.get(id).pieces){
        if(piece.motion?.kind==='flow')continue;
        const geometry=G.geometry(piece);geometry.computeBoundingBox();
        const local=new T.Object3D(),update=M.actuator(local,piece,s.instruments,s.drives,s.tracks);
        boxes.push({box:geometry.boundingBox.clone(),local,update});geometry.dispose();
      }
      portBodies.set(id,boxes);
    }
    return portBodies.get(id);
  }
  for(const part of s.parts)for(const piece of part.pieces){
    const move=piece.motion;
    if(move?.kind!=='flow')continue;
    const geometry=G.geometry(piece);geometry.computeBoundingBox();
    const center=geometry.boundingBox.getCenter(new T.Vector3());geometry.dispose();
    const local=new T.Object3D();M.actuator(local,piece,s.instruments,s.drives,s.tracks);local.updateMatrix();
    const endpoints=[move.path[0],move.path.at(-1)].map(v=>new T.Vector3(...v).add(center).applyMatrix4(local.matrix));
    const ports=[move.transport.from,move.transport.to];
    for(const port of ports){group(port.part);portBounds(port.part);}
    transported.push({id:part.id,endpoints,ports,window:move.window||[0,1]});
  }
  const xyz=v=>JSON.stringify(v.toArray().map(x=>+x.toFixed(3)));
  for (const c of checks) {
    need(['joint','slider','gearMesh','path','valveTiming','bore','axialGap'].includes(c.kind),'Unsupported check '+c.kind);
    if(c.kind==='axialGap'){
      need(c.a!==c.b&&M.axes[c.axis]&&Number.isFinite(c.min)&&Number.isFinite(c.max)&&c.max>=c.min,'Specify two parts, an axis and ordered gap bounds');
      if(c.window)need(c.window.length===2&&c.window[0]>=0&&c.window[1]<=1&&c.window[1]>c.window[0],'Invalid alignment interval');
    }
    if(c.kind==='joint'||c.kind==='slider'||c.kind==='gearMesh')need(c.a!==c.b,'A joint needs two different parts');
  }
  function moves(id){
    const p=specs.get(id);
    return p&&(p.motion||p.pieces.some(piece=>piece.motion)||p.parent&&moves(p.parent));
  }
  const N=192;
  for(let i=0;i<=N;i++) {
    const t=M.sceneTime(s,i/N);rig.tick(t);
    for(const flow of transported){
      const time=Math.max(flow.window[0],Math.min(flow.window[1],t));
      if(time!==t)rig.tick(time);
      flow.ports.forEach((port,j)=>{
        const pt=new T.Vector3(...port.at);
        const seated=portBounds(port.part).some(({box,local,update})=>{
          if(update)update(M.sceneTime(s,time));local.updateMatrix();
          return box.distanceToPoint(pt.clone().applyMatrix4(local.matrix.clone().invert()))<=maxTolerance;
        });
        const actual=group(flow.id).localToWorld(flow.endpoints[j].clone());
        need(seated&&actual.distanceTo(point(port.part,port.at))<=maxTolerance,
          flow.id+' transported material misses its physical '+(j?'destination on ':'source on ')+port.part+'. Check local mesh and path offsets.');
      });
      if(time!==t)rig.tick(t);
    }
    for(const c of checks){
      const label=c.kind+' on '+(c.b||c.part)+' at '+Math.round(100*t)+'%';
      const fail=reason=>{throw Error(label+': '+reason);};
      if(c.kind==='joint'){
        const d=point(c.a,c.pa).distanceTo(point(c.b,c.pb));
        if(d>maxTolerance)fail('anchor '+c.a+' '+xyz(point(c.a,c.pa))+' must meet '+c.b+' '+xyz(point(c.b,c.pb))+' in world coordinates. Child at is parent-local.');
      }else if(c.kind==='slider'){
        need(M.axes[c.axis] && Number.isFinite(c.stroke) && c.stroke>.01,'Slider needs a real axis and positive stroke');
        const pos=group(c.a).worldToLocal(point(c.b,c.pb)).sub(new T.Vector3(...(c.pa||[0,0,0])));
        const displacement=pos.dot(M.axes[c.axis]);
        pos.addScaledVector(M.axes[c.axis],-displacement);
        if(pos.length()>maxTolerance)fail('slider leaves its bore centerline');
        const range=ranges.get(c)||[Infinity,-Infinity];
        ranges.set(c,[Math.min(range[0],displacement),Math.max(range[1],displacement)]);
      }else if(c.kind==='axialGap'){
        if(c.window&&(t<c.window[0]||t>c.window[1]))continue;
        const delta=group(c.a).worldToLocal(point(c.b,c.pb)).sub(new T.Vector3(...(c.pa||[0,0,0])));
        const gap=delta.dot(M.axes[c.axis]);
        if(delta.addScaledVector(M.axes[c.axis],-gap).length()>.005||gap<c.min-.001||gap>c.max+.001)fail('working points leave the engagement axis or clearance range');
      }else if(c.kind==='bore'){
        const barrel=specs.get(c.a)?.pieces[c.barrelPiece??0],seal=specs.get(c.b)?.pieces[c.sealPiece??0];
        need(barrel && seal && barrel.shape==='ring'&&seal.shape==='cylinder','Bore check needs an annular barrel and a cylindrical piston');
        const boreR=barrel.size[0]*barrel.bore/2,sealR=seal.size[0]/2;
        need(sealR<=boreR+.002&&sealR>boreR*.93,'Seal radius must match the bore');
        const center=group(c.a).worldToLocal(point(c.b,seal.at)).sub(new T.Vector3(...(barrel.at||[0,0,0])));
        if(Math.hypot(center.x,center.z)>.008||Math.abs(center.y)+seal.size[1]/2>barrel.size[1]/2+.002)fail('piston leaves the bore');
      }else if(c.kind==='gearMesh'){
        const a=wheel(c.a),b=wheel(c.b);
        need(Math.abs(a.axis.dot(b.axis)-1)<.002,'Gear axes must point the same way');
        need(Math.abs(a.r/a.n-b.r/b.n)<.0001,'Mating gears need the same module');
        const dir=new T.Vector3().subVectors(b.center,a.center),dz=dir.dot(a.axis);
        need(Math.abs(dz)<(a.p.size[1]+b.p.size[1])/2-.01,'Gear faces need axial overlap');
        dir.addScaledVector(a.axis,-dz);
        const distance=dir.length(), internal=a.internal||b.internal;
        if(Math.abs(distance-(internal?Math.abs(a.r-b.r):a.r+b.r))>.012)fail('pitch circles do not meet');
        dir.normalize();
        let pa=phase(a,dir),pb=phase(b,internal && a.internal?dir:dir.clone().negate());
        if(b.internal){pa=phase(a,dir.clone().negate());pb=phase(b,dir.clone().negate());}
        const meshPhase=internal?pa-pb:pa+pb;
        const error=Math.abs(meshPhase-.5-Math.round(meshPhase-.5));
        if(error>.075)fail('teeth collide or lose phase ('+error.toFixed(3)+' tooth)');

      }else if(c.kind==='path'){
        const piece=specs.get(c.part)?.pieces[c.piece];
        need(piece?.path?.length>=2,'Flow check needs a tube with a path');
        const f=new T.Object3D(); M.actuator(f,piece); f.updateMatrix();
        const endpoint=j=>group(c.part).localToWorld(new T.Vector3(...piece.path[j]).applyMatrix4(f.matrix));
        const d1=endpoint(0).distanceTo(point(c.a,c.pa)),d2=endpoint(piece.path.length-1).distanceTo(point(c.b,c.pb));
        if(Math.max(d1,d2)>maxTolerance)fail('tube endpoints '+xyz(endpoint(0))+' and '+xyz(endpoint(piece.path.length-1))+' must meet true ports '+c.a+' '+xyz(point(c.a,c.pa))+' and '+c.b+' '+xyz(point(c.b,c.pb))+' in world coordinates.');
      }else if(c.kind==='valveTiming'){
        const part=specs.get(c.part), move=part?.motion||part?.pieces.find(p=>p.motion?.kind==='heartValve')?.motion;
        need(move,'Missing valve motion');
        if(move.kind==='heartValve'){
          need((move.inlet===true)===c.inlet,'Valve is connected to the wrong interval');
          const leaf=part.pieces.find(p=>p.motion?.kind==='heartValve');
          if(!leafTests.has(c)){
            const node=new T.Object3D(),update=M.actuator(node,leaf),rest=node.quaternion.clone();
            leafTests.set(c,{node,update,rest});
          }
          const {node,update,rest}=leafTests.get(c);update(t);
          const u=t%1,rotation=node.quaternion.angleTo(rest);
          const fullyOpen=c.inlet?(u<.43||u>.87):(u>.51&&u<.73);
          const shut=c.inlet?(u>.46&&u<.84):(u<.48||u>.76);
          if(fullyOpen&&rotation<1.0 || shut&&rotation>.005)fail('leaflet angle disagrees with the filling/ejection phase');
        }else{
          need(move.kind==='valve' && Math.abs(move.window[0]-c.window[0])<.002 && Math.abs(move.window[1]-c.window[1])<.002,'Incorrect valve phase');
          const f=((t%1)-c.window[0])/(c.window[1]-c.window[0]),lift=group(c.part).position.y-part.at[1];
          if((f<0||f>1)&&Math.abs(lift)>.002 || f>.35&&f<.65&&Math.abs(lift)<.5*Math.abs(move.amplitude))fail('measured valve travel disagrees with the stroke');
        }
      }
      for (const id of [c.a,c.b,c.part]) if (id && (moves(id))) seenMoving.add(id);
    }
  }
  for(const [c,range] of ranges)need(Math.abs(range[1]-range[0]-c.stroke)<Math.max(.012,.015*c.stroke),'Measured stroke of '+c.b+' differs from specified '+c.stroke);
  need(seenMoving.size>0,'The declared checks must cover the working mechanism');
  return checks.length;
}
module.exports={verify,seatPorts};
if(require.main===module){
  try {
    const scene=JSON.parse(fs.readFileSync(0,'utf8'));
    if(process.argv.includes('--seat')){
      process.stdout.write(JSON.stringify(seatPorts(scene)));
    }else{
      const count=verify(scene);
      process.stdout.write(String(count)+' operating constraints passed across 193 assembled poses.');
    }
  } catch(e) {
    process.stderr.write(e.message+'\n');process.exitCode=1;
  }
}
