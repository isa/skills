/* Independent reference poses in Blender's Z-up coordinates, sampled from the live rig. */
const fs=require('node:fs'),path=require('node:path');
const T=require('../assets/vendor.js'),motion=require('../assets/motion.js'),shapes=require('../assets/geometry.js');
const dir=process.argv[2],scene=JSON.parse(fs.readFileSync(path.join(dir,'model.scene')));
const glb=fs.readFileSync(path.join(dir,'model.glb'));
const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
const root=doc.nodes.find(n=>n.extras?.asset3d_source),cycles=root.extras.asset3d_operating_periods;
const parts=new Map(),rig=motion.rig(scene);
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
samples.push(...[0,30,60].map(frame=>({clip:'Exploded view',frame})));
for(const sample of samples){
  const exploded=sample.clip==='Exploded view',t=exploded?0:sample.frame/(60*scene.period);
  // A non-integral duration is sampled at the actual end key when rounded for a DCC timeline.
  const phase=!exploded&&sample.frame===end?cycles:t;
  rig.tick(phase);
  for(const meshes of parts.values())for(const m of meshes)if(m.update)m.update(motion.sceneTime(scene,phase));
  rig.root.updateMatrixWorld(true);
  const bounds={};
  for(const p of scene.parts){
    const frame=rig.frames.get(p.id);
    for(const {node,box,key} of parts.get(p.id)){
      if(!node.visible||!frame.visible){bounds[key]=null;continue;}
      const b=box.clone().applyMatrix4(node.matrixWorld);
      if(exploded)b.translate(new T.Vector3(...p.explode).multiplyScalar(sample.frame/60));
      bounds[key]=[b.min.x,-b.max.z,b.min.y,b.max.x,-b.min.z,b.max.y];
    }
  }
  expected.poses.push({...sample,bounds});
}
fs.writeFileSync(path.join(dir,'poses.json'),JSON.stringify(expected));
