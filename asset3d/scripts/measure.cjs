/* Compare the actual Three.js mesh surfaces and motion with an independent reference plan.
   node measure.cjs model.scene inspection.json */
const fs = require('node:fs');
const T = require('../assets/vendor.js');
const M = require('../assets/motion.js');
const G = require('../assets/geometry.js');
const {MeshBVH} = require('./mesh-distance.cjs');
const triangleIslands = require('./mesh-islands.cjs');
const sectionSpan = require('./section-span.cjs');
const explosionInspection = require('./explosion-inspection.cjs');

function measure(scene, plan, {kinematicsOnly=false,partial=false,component=false,inventoryBounds=false,explosionOnly=false,fitExplosion=false,withdrawalProbe=false}={}) {
  const rig = M.rig(scene), parts = new Map(scene.parts.map(p => [p.id, p]));
  const pieces = new Map(), updates = [];
  function part(id) {
    if (!parts.has(id)) throw Error('Unknown part ' + id);
    return rig.frames.get(id);
  }
  function selected(ref) {
    const frame = part(ref.part), specs = parts.get(ref.part).pieces;
    const indices = ref.featureName!==undefined?specs.flatMap((p,i)=>p.featureName===ref.featureName?[i]:[]):
      ref.pieces ?? (ref.piece === undefined ? specs.map((_,i)=>i) : [ref.piece]);
    if (!indices.length) throw Error('Empty mesh selection on '+ref.part);
    return indices.map(i => {
      if (!Number.isInteger(i) || !specs[i]) throw Error('Missing mesh '+ref.part+'['+i+']');
      const key=ref.part+':'+i;
      if (!pieces.has(key)) {
        const node = new T.Object3D(), geometry=G.geometry(specs[i]);
        const move=M.actuator(node,specs[i],scene.instruments,scene.drives,scene.tracks);
        if(move)updates.push(move);
        frame.add(node);
        pieces.set(key,{node,geometry});
      }
      return pieces.get(key);
    });
  }
  function tick(t) {
    t=M.sceneTime(scene,t);rig.tick(t);
    for(const update of updates) update(t);
    rig.root.updateMatrixWorld(true);
  }
  function tree(g) {return g.boundsTree ??= new MeshBVH(g,{indirect:true});}
  function point(ref) {return part(ref.part).localToWorld(new T.Vector3(...(ref.at||[0,0,0])));}
  function bounds(mesh) {
    const {node,geometry}=mesh;
    if(!geometry.boundingBox)geometry.computeBoundingBox();
    return geometry.boundingBox.clone().applyMatrix4(node.matrixWorld);
  }
  function span(meshes,axis) {
    let lo=Infinity,hi=-Infinity;
    for(const {node,geometry} of meshes){
      const xyz=geometry.attributes.position, v=new T.Vector3();
      for(let i=0;i<xyz.count;i++){const n=v.fromBufferAttribute(xyz,i).applyMatrix4(node.matrixWorld)[axis];lo=Math.min(lo,n);hi=Math.max(hi,n);}
    }
    return hi-lo;
  }
  function mounted(meshes,p) {
    return Math.min(...meshes.map(({node,geometry})=>{
      const result=tree(geometry).closestPointToPoint(node.worldToLocal(p.clone()));
      return node.localToWorld(result.point).distanceTo(p);
    }));
  }
  function separation(as,bs) {
    let distance=Infinity;
    const left=as.map(mesh=>({mesh,box:bounds(mesh)})),right=bs.map(mesh=>({mesh,box:bounds(mesh)}));
    const candidates=[];
    for(const lhs of left)for(const rhs of right){
      if(lhs.mesh===rhs.mesh)throw Error('Select different physical meshes');
      const x=Math.max(0,lhs.box.min.x-rhs.box.max.x,rhs.box.min.x-lhs.box.max.x);
      const y=Math.max(0,lhs.box.min.y-rhs.box.max.y,rhs.box.min.y-lhs.box.max.y);
      const z=Math.max(0,lhs.box.min.z-rhs.box.max.z,rhs.box.min.z-lhs.box.max.z);
      candidates.push({a:lhs.mesh,b:rhs.mesh,lower:Math.hypot(x,y,z)});
    }
    candidates.sort((a,b)=>a.lower-b.lower);
    for(const {a,b,lower} of candidates){
      if(lower>=distance)break;
      tree(b.geometry);
      const relative=a.node.matrixWorld.clone().invert().multiply(b.node.matrixWorld);
      const lhs={},rhs={};
      tree(a.geometry).closestPointToGeometry(b.geometry,relative,lhs,rhs);
      const d=a.node.localToWorld(lhs.point).distanceTo(b.node.localToWorld(rhs.point));
      distance=Math.min(distance,d);
    }
    return distance;
  }
  function quantity(ref, t){
    if(ref.between)return point(ref.between[0]).distanceTo(point(ref.between[1]));
    if(ref.instrument||ref.drive){
      const map=ref.instrument?scene.instruments:scene.drives,id=ref.instrument||ref.drive;
      if(!map?.[id])throw Error('Unknown quantity '+id);
      return M.reading(map[id],M.sceneTime(scene,t));
    }
    if(!M.axes[ref.axis])throw Error('Expected an x, y or z coordinate');
    return point(ref)[ref.axis];
  }
  function dimension(ref) {
    if(ref.between){
      const ends=ref.between.map(v=>({ref:v,meshes:selected(v)}));
      return ()=>{
        const pts=ends.map(({ref,meshes})=>{
          const p=point(ref), envelope=new T.Box3();
          for(const mesh of meshes)envelope.union(bounds(mesh));
          if(!envelope.expandByScalar(.00001).containsPoint(p))throw Error('The landmark lies outside the geometry of '+ref.part);
          return p;
        });
        return pts[0].distanceTo(pts[1]);
      };
    }
    const ids=ref.assembly?[...parts.keys()]:ref.parts;
    const meshes=ids?ids.flatMap(id=>selected({part:id})):selected(ref);
    return ()=>span(meshes,ref.axis);
  }
  function proportion(p) {
    const a=dimension(p.a),b=dimension(p.b),expected=p.numerator/p.denominator;
    const range=[expected*(1-p.tolerance),expected*(1+p.tolerance)];
    tick(0);
    const top=a(),bottom=b(),actual=top/bottom;
    return {id:p.id,kind:'proportion',role:p.role,pass:Number.isFinite(actual)&&actual>=range[0]-1e-6&&actual<=range[1]+1e-6,
      range,actual,measured:[top,bottom],sourceRatio:[p.numerator,p.denominator],unit:p.unit,locator:p.locator};
  }
  function projected(c){
    // Two independent landmarks register a scaled, near-orthographic source view.
    // Rotation, translation and magnification cancel. The other points remain holdouts.
    const axes=c.plane.split('');
    const points=[...c.registration,...c.landmarks].map(mark=>{
      const meshes=selected(mark);
      tick(0);
      let p;
      if(mark.meshCenter){
        const box=new T.Box3();
        for(const m of meshes)box.union(bounds(m));
        p=box.getCenter(new T.Vector3());
      }else p=point(mark);
      return {id:mark.part,p:[p[axes[0]]*(c.flipX?-1:1),-p[axes[1]]],px:mark.pixel};
    });
    const [a,b]=points, vx=b.p[0]-a.p[0],vy=b.p[1]-a.p[1],x=b.px[0]-a.px[0],y=b.px[1]-a.px[1];
    const length=Math.hypot(x,y),squared=vx*vx+vy*vy;
    if(squared<1e-12||length<5)throw Error('Source registration points must be separated');
    const real=(x*vx+y*vy)/squared,imag=(y*vx-x*vy)/squared;
    const residuals=points.slice(2).map(m=>{
      const dx=m.p[0]-a.p[0],dy=m.p[1]-a.p[1];
      const pixel=[a.px[0]+real*dx-imag*dy,a.px[1]+imag*dx+real*dy];
      return {part:m.id,expected:m.px,actual:pixel,relativeError:Math.hypot(pixel[0]-m.px[0],pixel[1]-m.px[1])/length};
    });
    return {id:c.id,kind:'source-projection',pass:residuals.every(m=>m.relativeError<=c.tolerance),tolerance:c.tolerance,residuals};
  }
  function connected(config) {
    const all=[];
    for(const [id,p] of parts)selected({part:id}).forEach((mesh,i)=>{
      const shape=p.pieces[i].shape;
      const surfaces=['mesh','chainLink'].includes(shape)?triangleIslands(mesh.geometry):[mesh.geometry];
      surfaces.forEach((geometry,island)=>all.push({node:mesh.node,geometry,part:id,piece:i,island:surfaces.length>1?island:null}));
    });
    const index=(ref)=>{const i=all.findIndex(m=>m.part===ref.part&&m.piece===ref.piece);if(i<0)throw Error('Unknown support mesh '+ref.part+'['+ref.piece+']');return i;};
    const anchors=[config.root,...(config.independent||[])].map(index);
    const phases=config.phases||[0,.25,.5,.75];
    for(const t of phases){
      tick(t);
      const union=all.map((_,i)=>i);
      function root(i){while(union[i]!==i){union[i]=union[union[i]];i=union[i];}return i;}
      const whole=new T.Box3();
      const visible=all.map(({node})=>{for(let n=node;n;n=n.parent)if(!n.visible)return false;return true;});
      const boxes=all.map((mesh,i)=>{const b=bounds(mesh);if(visible[i])whole.union(b);return b;});
      const gap=whole.getSize(new T.Vector3()).length()*config.gapFraction;
      for(let i=0;i<all.length;i++){
        if(!visible[i])continue;
        const broad=boxes[i].clone().expandByScalar(gap),a=all[i];
        for(let j=i+1;j<all.length;j++){
          if(!visible[j]||root(i)===root(j)||!broad.intersectsBox(boxes[j]))continue;
          const b=all[j], sz=a.node.getWorldScale(new T.Vector3());
          const lower=Math.max(1e-9,Math.min(Math.abs(sz.x),Math.abs(sz.y),Math.abs(sz.z)));
          if(lower<1e-8)continue;
          tree(b.geometry);
          const rel=a.node.matrixWorld.clone().invert().multiply(b.node.matrixWorld);
          const lhs={},rhs={};
          const max=gap/lower+1e-7;
          const hit=tree(a.geometry).closestPointToGeometry(b.geometry,rel,lhs,rhs,gap/Math.max(lower,Math.abs(sz.x),Math.abs(sz.y),Math.abs(sz.z)),max);
          if(hit&&a.node.localToWorld(lhs.point).distanceTo(b.node.localToWorld(rhs.point))<=gap+1e-6)union[root(j)]=root(i);
        }
      }
      const grounded=new Set(anchors.filter(i=>visible[i]).map(root)),loose=new Map();
      for(const [i,m] of all.entries()){
        const r=root(i);if(!visible[i]||grounded.has(r))continue;
        if(!loose.has(r))loose.set(r,[]);
        loose.get(r).push(m.part+'['+m.piece+']'+(m.island===null?'':' surface '+m.island));
      }
      if(loose.size)return {id:'support-network',kind:'connectivity',pass:false,phase:t,gap,
        islands:[...loose.values()].map(island=>({size:island.length,meshes:island.slice(0,16)}))};
    }
    return {id:'support-network',kind:'connectivity',pass:true,phases,meshes:pieces.size,surfaceIslands:all.length};
  }
  function dialSurfaces(){
    const dials=[];
    for(const [id,p] of parts)for(const [i,spec] of p.pieces.entries())if(spec.shape==='dial')
      dials.push({id,i,spec,...selected({part:id,piece:i})[0]});
    if(!dials.length)return {id:'dial-surface',kind:'coplanar-artwork',pass:true,dials:0};
    const all=[];
    for(const [id,p] of parts)selected({part:id}).forEach((m,i)=>all.push({...m,id,i}));
    tick(0);
    for(const dial of dials){
      const [w,h]=dial.spec.size,tol=Math.max(.00002,Math.min(w,h)*.0004);
      const probes=[[0,.24],[0,-.24],[-.24,0],[.24,0],[-.19,-.19],[.19,.19],[-.19,.19],[.19,-.19]];
      for(const other of all){
        if(other.node===dial.node)continue;
        const local=dial.node.matrixWorld.clone().premultiply(other.node.matrixWorld.clone().invert());
        const hits=probes.filter(([x,y])=>{
          const p=new T.Vector3(x*w,y*h,0).applyMatrix4(local),g=other.geometry;
          if(!g.boundingBox)g.computeBoundingBox();
          if(g.boundingBox.distanceToPoint(p)>tol*2)return false;
          const close=tree(g).closestPointToPoint(p);
          return other.node.localToWorld(close.point).distanceTo(dial.node.localToWorld(new T.Vector3(x*w,y*h,0)))<tol;
        });
        if(hits.length>=3)return {id:'dial-surface',kind:'coplanar-artwork',pass:false,
          error:dial.id+'['+dial.i+'] overlaps '+other.id+'['+other.i+'] across '+hits.length+' face samples. Seat the printed dial just in front of its backing.'};
      }
    }
    return {id:'dial-surface',kind:'coplanar-artwork',pass:true,dials:dials.length};
  }
  function changingResponse(){
    const tracks=plan.tests.filter(t=>['turns','reading','relation','excursion','excursion-ratio'].includes(t.kind));
    for(const c of tracks){
      if(c.kind==='turns'&&(c.range[0]>0||c.range[1]<0))return {id:'operating-response',kind:'motion',pass:true,test:c.id};
      if(c.kind==='turns')continue;
      for(const ref of [c.a,...(['relation','excursion-ratio'].includes(c.kind)?[c.b]:[])]){
        const vals=[];for(let i=0;i<=32;i++){tick(i/32);vals.push(quantity(ref,i/32));}
        const min=Math.min(...vals),max=Math.max(...vals);
        if(max-min>1e-7*Math.max(1,Math.abs(min),Math.abs(max)))return {id:'operating-response',kind:'motion',pass:true,test:c.id,min,max};
      }
    }
    return {id:'operating-response',kind:'motion',pass:false,error:'The tested motion and readings are constant. Check the visible response across two distinct phases.'};
  }
  function run(c){
    const phases=c.phases||[0,.125,.25,.375,.5,.625,.75,.875,1];
    const samples=[];
    const a=['seat','clearance','section-span','side-of-plane'].includes(c.kind)?selected(c.a):null;
    const b=['seat','clearance'].includes(c.kind)?selected(c.b):null;
    const spans=c.kind==='span'?[dimension({...c.a,axis:c.axis}),c.b?dimension({...c.b,axis:c.relativeAxis||c.axis}):()=>1]:null;
    if(a&&b&&a.some(mesh=>b.includes(mesh)))throw Error('The two mesh selections overlap');
    if(c.kind==='side-of-plane'){
      const normal=new T.Vector3(...c.plane.normal).normalize(),base=new T.Vector3(...(c.plane.at||[0,0,0]));
      const datum=part(c.plane.part),v=new T.Vector3();
      if(!normal.lengthSq())throw Error('Use a nonzero datum normal');
      for(const t of phases){
        tick(t);let low=Infinity,high=-Infinity;const inverse=datum.matrixWorld.clone().invert();
        for(const mesh of a){
          const local=inverse.clone().multiply(mesh.node.matrixWorld),vertices=mesh.geometry.attributes.position;
          for(let i=0;i<vertices.count;i++){
            const signed=v.fromBufferAttribute(vertices,i).applyMatrix4(local).sub(base).dot(normal);
            low=Math.min(low,signed);high=Math.max(high,signed);
          }
        }
        samples.push({phase:t,value:low},{phase:t,value:high});
      }
    }else if(['excursion','excursion-ratio'].includes(c.kind)){
      const times=c.phases||Array.from({length:193},(_,i)=>i/192);
      if(times.length<2)throw Error('A travel measurement needs at least two poses');
      const ranges=[c.a,...(c.kind==='excursion-ratio'?[c.b]:[])].map(ref=>{
        const values=times.map(t=>{tick(t);return quantity(ref,t);});
        return Math.max(...values)-Math.min(...values);
      });
      samples.push({phase:times.at(-1),value:ranges[0]/(ranges[1]??1)});
    }else if(c.kind==='turns'){
      const frame=part(c.part),axis=M.axes[c.axis];
      if(!axis)throw Error('Unknown spin axis');
      const ref=axis.x?new T.Vector3(0,1,0):new T.Vector3(1,0,0);
      // Measure spin around the part's axis in its parent frame; subtract the rest orientation.
      const rest=new T.Quaternion().setFromEuler(new T.Euler(...(parts.get(c.part).rot||[0,0,0]).map(x=>x*Math.PI/180)));
      let prior,angle=0;
      for(let i=0;i<=192;i++){
        tick(i/192);
        const q=rest.clone().invert().multiply(frame.quaternion),v=ref.clone().applyQuaternion(q);
        if(Math.abs(v.dot(axis))>.01)throw Error('Rotation leaves the specified axis');
        if(prior)angle+=Math.atan2(axis.dot(new T.Vector3().crossVectors(prior,v)),prior.dot(v));
        prior=v;
        if(i>0&&c.uniform!==false)samples.push({phase:i/192,value:angle/(2*Math.PI*i/192)});
      }
      samples.push({phase:1,value:angle/(2*Math.PI)});
    }else{
      for(const t of phases){
        tick(t);let v;
        switch(c.kind){
          case 'seat': {
            const anchor=point({part:c.a.part,at:c.at});
            v=Math.max(mounted(a,anchor),mounted(b,anchor));break;
          }
          case 'clearance': v=separation(a,b);break;
          case 'section-span': v=sectionSpan(a,part(c.a.part),c);break;
          case 'span': v=spans[0]()/spans[1]();break;
          case 'distance':v=point(c.a).distanceTo(point(c.b));break;
          case 'reading':v=quantity(c.a,t);break;
          case 'relation':{
            const x=quantity(c.a,t),y=quantity(c.b,t);
            if(c.op==='ratio')v=x/y;
            else if(c.op==='product')v=x*y;
            else if(c.op==='difference')v=x-y;
            else throw Error('Unknown relation operation');
            break;
          }
          case 'period':v=scene.period;break;
          default:throw Error('Unknown reference measurement '+c.kind);
        }
        samples.push({phase:t,value:v});
      }
    }
    const failed=samples.find(p=>!Number.isFinite(p.value)||p.value<c.range[0]-1e-6||p.value>c.range[1]+1e-6);
    return {id:c.id,kind:c.kind,pass:!failed,range:c.range,min:Math.min(...samples.map(s=>s.value)),max:Math.max(...samples.map(s=>s.value)),...(failed?{firstFailure:failed}:{})};
  }
  function checked(id,kind,fn){try{return fn();}catch(e){return {id,kind,pass:false,error:e.message};}}
  function explosionEvidence(fit=false){
    const groups=Array.from(parts.keys(),id=>[id,selected({part:id})]);
    tick(withdrawalProbe?(plan.phase??0):0);
    const data=explosionInspection.measureParts(scene,groups);
    if(withdrawalProbe)return require('./withdrawal.cjs').probe(data,plan);
    if(fit)return explosionInspection.fit(data);
    const original={version:1,clearance:data.diagonal*.015,parts:Object.fromEntries(
      scene.parts.map(p=>[p.id,{offset:p.explode,mode:'slide',start:0,end:1}]))};
    const layout=scene.view?.explosion||original;
    if(layout.version!==2)return explosionInspection.inspect(data,layout);
    // A live inspection starts wherever the user stopped the operation. Include source
    // extrema and event phases as well as the regular operating-cycle sweep.
    const phases=[...new Set([0,.125,.25,.375,.5,.625,.75,.875,1,...(scene.inspection?.phases||[]),...(scene.inspection?.explosionPhases||[])])].sort((a,b)=>a-b);
    if(phases.some(t=>!Number.isFinite(t)||t<0||t>1))throw Error('Withdrawal operating phases must lie between zero and one');
    function verifyPose(state){
      try{return explosionInspection.inspect(state,layout);}
      catch(error){
        return ['exploded-positions','exploded-travel'].map(id=>({id,kind:'withdrawal-contract',pass:false,failureCount:1,failures:[{reason:error.message}]}));
      }
    }
    const aggregate=verifyPose(data);
    if(aggregate[0].kind==='withdrawal-contract')return aggregate;
    for(const row of aggregate)row.failures=row.failures.map(f=>({...f,phase:0}));
    for(const phase of phases.slice(1)){
      tick(phase);
      const evidence=verifyPose(explosionInspection.measureParts(scene,groups));
      for(let i=0;i<aggregate.length;i++){
        const row=aggregate[i],other=evidence[i];
        row.pass&&=other.pass;row.failureCount+=other.failureCount;
        row.failures.push(...other.failures.slice(0,24-row.failures.length).map(f=>({...f,phase})));
        if(i===0){row.minimumGap=Math.min(row.minimumGap,other.minimumGap);row.minimumPixels=Math.min(row.minimumPixels,other.minimumPixels);}
      }
    }
    for(const row of aggregate)row.operatingPhases=phases;
    return aggregate;
  }
  if(fitExplosion || explosionOnly || withdrawalProbe)return explosionEvidence(fitExplosion);
  if(inventoryBounds){
    const groups=Array.from(parts.keys(),id=>[id,selected({part:id})]);
    tick(0);
    const v=new T.Vector3(),rounded=p=>p.toArray().map(x=>Number(x.toFixed(6)));
    return Object.fromEntries(groups.map(([id,meshes])=>[id,meshes.map(({node,geometry})=>{
      const box=new T.Box3(),positions=geometry.attributes.position;
      for(let i=0;i<positions.count;i++)box.expandByPoint(v.fromBufferAttribute(positions,i).applyMatrix4(node.matrixWorld));
      return [rounded(box.min),rounded(box.max)];
    })]));
  }
  if(partial)return [
    ...(plan.proportions||[]).map(p=>checked(p.id,'proportion',()=>proportion(p))),
    ...plan.tests.map(c=>checked(c.id,c.kind,()=>run(c))),
  ];
  if(kinematicsOnly){
    const kinds=['turns','reading','relation','distance','period','excursion','excursion-ratio'];
    return plan.tests.filter(c=>kinds.includes(c.kind)).map(c=>checked(c.id,c.kind,()=>run(c)));
  }
  return [
    ...plan.proportions.map(p=>checked(p.id,'proportion',()=>proportion(p))),
    ...(plan.projected||[]).map(c=>checked(c.id,'source-projection',()=>projected(c))),
    checked('support-network','connectivity',()=>connected(plan.supports)),
    ...(component?[]:[checked('operating-response','motion',changingResponse)]),
    checked('dial-surface','coplanar-artwork',dialSurfaces),
    ...plan.tests.map(c=>checked(c.id,c.kind,()=>run(c))),
    ...(!component && scene.format==='asset3d.scene' && scene.view ? explosionEvidence() : []),
  ];
}
module.exports=measure;
if(require.main===module){
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
  const flags=new Set(process.argv.slice(2).filter(a=>a.startsWith('--')));
  const args=process.argv.slice(2).filter(a=>!flags.has(a));
  const scene=read(args[0]||0),plan=args[1]?read(args[1]):scene.inspection;
  const report=measure(scene,plan,{component:flags.has('--component'),inventoryBounds:flags.has('--world-bounds'),
    explosionOnly:flags.has('--check-explosion'),fitExplosion:flags.has('--fit-explosion'),withdrawalProbe:flags.has('--probe-withdrawal')});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
  if(Array.isArray(report)&&report.some(r=>!r.pass))process.exitCode=1;
}
