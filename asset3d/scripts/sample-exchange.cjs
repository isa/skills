/* Independent reference poses in Blender's Z-up coordinates, sampled from the live rig. */
const fs=require('node:fs'),path=require('node:path');
const T=require('../assets/vendor.js'),motion=require('../assets/motion.js'),shapes=require('../assets/geometry.js'),explosion=require('../assets/explosion.js');
const dir=process.argv[2],scene=JSON.parse(fs.readFileSync(path.join(dir,'model.scene')));
const glb=fs.readFileSync(path.join(dir,'model.glb'));
const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
const root=doc.nodes.find(n=>n.extras?.asset3d_source),cycles=root.extras.asset3d_operating_periods;
const parts=new Map(),rig=motion.rig(scene);
const entries=new Map(scene.parts.map(p=>[p.id,explosion.entry(scene,p)])),timeline=explosion.exchangeTimeline([...entries.values()]);
const planned=scene.view?.explosion?.version===1;
const expected={period:scene.period,cycles,poses:[],meshes:{}};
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
for(const step of entries.values()){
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
    const alpha=explosion.visibility(step,amount),displaced=pivot.clone().add(offset);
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
