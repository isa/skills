/* Independent reference poses in Blender's Z-up coordinates, sampled from the live rig. */
const fs=require('node:fs'),path=require('node:path');
const T=require('../assets/vendor.js'),motion=require('../assets/motion.js'),shapes=require('../assets/geometry.js'),explosion=require('../assets/explosion.js');
const dir=process.argv[2],scene=JSON.parse(fs.readFileSync(path.join(dir,'model.scene')));
const glb=fs.readFileSync(path.join(dir,'model.glb'));
const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
const root=doc.nodes.find(n=>n.extras?.asset3d_source),cycles=root.extras.asset3d_operating_periods;
const parts=new Map(),rig=motion.rig(scene);
const entries=new Map(scene.parts.map(p=>[p.id,explosion.entry(scene,p)])),timeline=explosion.exchangeTimeline([...entries.values()]);
const version=scene.view?.explosion?.version,smooth=version===2,planned=smooth||version===1;
const expected={period:scene.period,cycles,poses:[],meshes:{}};
if(smooth){
  if(root.extras.asset3d_explosion_frames!==timeline.frameCount ||
     !require('node:util').isDeepStrictEqual(JSON.parse(root.extras.asset3d_explosion_plan),scene.view.explosion))
    throw Error('GLB lost the complete inspection route');
  if(doc.nodes.some(n=>n.extras?.asset3d_reveal))throw Error('Smooth inspection introduced a visibility gate');
  const clip=doc.animations.find(a=>a.name==='Exploded view'),binStart=28+glb.readUInt32LE(12);
  for(const channel of clip.channels){
    const {path:property,node}=channel.target,sampler=clip.samplers[channel.sampler];
    if(property==='translation' && doc.nodes[node]?.extras?.asset3d_id){
      if((sampler.interpolation||'LINEAR')!=='LINEAR')throw Error('Inspection translation must interpolate continuously between its checked samples');
      continue;
    }
    // The exchange file may contain constant operating rest keys. Inspect all
    // non-part-translation outputs, including any keys between sampled poses.
    const a=doc.accessors[sampler.output],v=doc.bufferViews[a.bufferView];
    const width={SCALAR:1,VEC3:3,VEC4:4}[a.type];
    if(!width||a.componentType!==5126||a.sparse)throw Error('Unexpected inspection animation accessor for '+property);
    const start=binStart+(v.byteOffset||0)+(a.byteOffset||0),stride=v.byteStride||width*4;
    const cubic=sampler.interpolation==='CUBICSPLINE',first=cubic?1:0;
    for(let i=0;i<a.count;i++)for(let k=0;k<width;k++){
      const ref=cubic&&i%3!==1?0:glb.readFloatLE(start+first*stride+4*k);
      const value=glb.readFloatLE(start+i*stride+4*k);
      if(!Number.isFinite(value)||Math.abs(value-ref)>1e-7)
        throw Error('Smooth inspection animated '+property+' on '+(doc.nodes[node]?.name||'a non-part target'));
    }
  }
}
for(const p of scene.parts){
  const frame=rig.frames.get(p.id);
  const meshes=p.pieces.map((piece,i)=>{
    const g=shapes.geometry(piece),node=new T.Object3D();
    const update=motion.actuator(node,piece,scene.instruments,scene.drives,scene.tracks);
    g.computeBoundingBox();frame.add(node);
    const key=p.id+':'+i;
    const glNode=doc.nodes.find(n=>n.extras?.asset3d_part===p.id&&n.extras.asset3d_piece===i);
    if(!glNode)throw Error('Missing mesh '+key);
    const primitives=doc.meshes[glNode.mesh].primitives;
    const triangles=primitives.reduce((sum,pr)=>sum+doc.accessors[pr.indices??pr.attributes.POSITION].count/3,0);
    if(triangles!==(g.index?.count??g.attributes.position.count)/3)throw Error('Triangle count changed for '+key);
    const attrs=primitives[0].attributes;
    if(!('NORMAL' in attrs)||g.attributes.uv&&!('TEXCOORD_0' in attrs))throw Error('Lost mesh attributes for '+key);
    expected.meshes[key]={triangles,uv:g.attributes.uv!==undefined};
    return {node,update,box:g.boundingBox,key};
  });
  parts.set(p.id,meshes);
}
const end=Math.ceil(60*scene.period*cycles-1e-6);
const phases=[0,.131,.31,.51,.749,.94,1];
const samples=[...new Set([...phases.map(f=>Math.round(60*scene.period*f)),Math.round(end*.57),end])]
  .map(frame=>({clip:'Operating cycle',frame}));
const inspectionFrames=new Set([0,Math.round(timeline.frameCount/2),timeline.frameCount]);
if(smooth){
  for(let f=0;f<=timeline.frameCount;f++)inspectionFrames.add(f);
  for(let i=1;i<timeline.frames.length;i++){
    const from=timeline.frames[i-1],to=timeline.frames[i];
    for(const fraction of [.15,.35,.65,.85])inspectionFrames.add(Math.floor(from+(to-from)*fraction)+.5);
  }
}else for(const step of entries.values()){
  const keys=explosion.keys(step).map(u=>explosion.frameAt(timeline,u));
  for(let i=0;i<keys.length;i++){
    inspectionFrames.add(keys[i]);
    if(i>0)inspectionFrames.add(Math.round((keys[i-1]+keys[i])/2));
  }
}
samples.push(...[...inspectionFrames].sort((a,b)=>a-b).map(frame=>({clip:'Exploded view',frame})));
for(const sample of samples){
  const exploded=sample.clip==='Exploded view',t=exploded?0:sample.frame/(60*scene.period);
  // A non-integral duration is sampled at the actual end key when rounded for a DCC timeline.
  const phase=!exploded&&sample.frame===end?cycles:t;
  rig.tick(phase);
  for(const meshes of parts.values())for(const m of meshes)if(m.update)m.update(motion.sceneTime(scene,phase));
  rig.root.updateMatrixWorld(true);
  const bounds={},origins={},basis={},scaleGates={};
  const amount=exploded?explosion.amountAt(timeline,sample.frame):0;
  for(const p of scene.parts){
    const frame=rig.frames.get(p.id),pivot=frame.getWorldPosition(new T.Vector3()),step=entries.get(p.id);
    const offset=new T.Vector3(...explosion.displacement(step,amount));
    if(smooth && exploded && !Number.isInteger(sample.frame)){
      // The exchange curve interpolates the checked C2 route samples on one
      // straight leg. Verify its actual interpolation in all three importers.
      const lo=Math.floor(sample.frame),hi=Math.ceil(sample.frame);
      offset.fromArray(explosion.displacement(step,explosion.amountAt(timeline,lo)))
        .lerp(new T.Vector3(...explosion.displacement(step,explosion.amountAt(timeline,hi))),sample.frame-lo);
    }
    const alpha=explosion.visibility(step,amount),displaced=pivot.clone().add(offset);
    if(smooth && alpha!==1)throw Error('The inspection changed the visibility of '+p.id);
    if(planned){origins[p.id]=[displaced.x,-displaced.z,displaced.y];if(step.mode==='reveal')scaleGates[p.id]=alpha;}
    if(planned&&exploded){
      // Blender's local X, Y and Z correspond to native X, -Z and Y.
      // Compare the physical frame, even when all its own mesh geometry is hidden.
      const axes=frame.matrixWorld.elements;
      basis[p.id]=[0,8,4].map((k,i)=>{
        const sign=i===1?-1:1;
        return [axes[k]*sign,-axes[k+2]*sign,axes[k+1]*sign];
      });
    }
    for(const {node,box,key} of parts.get(p.id)){
      if(!node.visible||!frame.visible||alpha===0){bounds[key]=null;continue;}
      const b=box.clone().applyMatrix4(node.matrixWorld);
      if(exploded){
        if(alpha!==1){b.min.sub(pivot).multiplyScalar(alpha).add(pivot);b.max.sub(pivot).multiplyScalar(alpha).add(pivot);}
        b.translate(offset);
      }
      bounds[key]=[b.min.x,-b.max.z,b.min.y,b.max.x,-b.min.z,b.max.y];
    }
  }
  expected.poses.push({...sample,bounds,origins,basis,scaleGates});
}
fs.writeFileSync(path.join(dir,'poses.json'),JSON.stringify(expected));
