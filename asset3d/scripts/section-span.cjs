// Measure a local silhouette thickness by intersecting real triangles with a transverse plane.
const T=require('../assets/vendor.js');
module.exports=function sectionSpan(meshes,frame,test){
  const origin=frame.localToWorld(new T.Vector3(...test.at));
  const normal=new T.Vector3(...test.normal).transformDirection(frame.matrixWorld);
  const across=new T.Vector3(...test.direction).transformDirection(frame.matrixWorld);
  across.addScaledVector(normal,-across.dot(normal)).normalize();
  let min=Infinity,max=-Infinity,clipped=false;
  const distance=test.radius,verts=[new T.Vector3(),new T.Vector3(),new T.Vector3()];
  function sample(p){const x=p.dot(across);min=Math.min(min,x);max=Math.max(max,x);}
  for(const mesh of meshes){
    const pos=mesh.geometry.attributes.position,idx=mesh.geometry.index,n=idx?.count??pos.count;
    for(let i=0;i<n;i+=3){
      for(let j=0;j<3;j++)verts[j].fromBufferAttribute(pos,idx?idx.getX(i+j):i+j).applyMatrix4(mesh.node.matrixWorld).sub(origin);
      const d=verts.map(p=>p.dot(normal));
      if(d.every(v=>v>1e-8)||d.every(v=>v< -1e-8))continue;
      const hits=[];
      for(let j=0;j<3;j++){
        const k=(j+1)%3;
        if(Math.abs(d[j])<=1e-8)hits.push(verts[j]);
        if(d[j]*d[k]<0)hits.push(verts[j].clone().lerp(verts[k],d[j]/(d[j]-d[k])));
      }
      for(let j=0;j<hits.length;j++){
        const a=hits[j],b=hits[(j+1)%hits.length],ab=b.clone().sub(a),inA=a.lengthSq()<=distance*distance,inB=b.lengthSq()<=distance*distance;
        if(inA)sample(a);
        const t=Math.max(0,Math.min(1,-a.dot(ab)/(ab.lengthSq()||1)));
        if((!inA||!inB)&&a.clone().addScaledVector(ab,t).lengthSq()<distance*distance-1e-9)clipped=true;
      }
    }
  }
  if(clipped)throw Error('The section reaches the edge of its sampling window; use a station enclosing the actual profile');
  if(!Number.isFinite(min))throw Error('The section misses the physical surface');
  return max-min;
};
