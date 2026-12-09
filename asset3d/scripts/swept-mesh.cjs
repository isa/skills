// Continuous narrow-phase intersection for two triangulated surfaces in linear relative translation.
const {MeshBVH}=require('./mesh-distance.cjs');
const T=require('../assets/vendor.js');
const Ray=new T.Raycaster().ray.constructor;

function geometryTree(mesh){
  if(mesh.tree)return mesh.tree;
  const geometry=mesh.geometry.clone().applyMatrix4(mesh.matrix);
  // Material groups do not change the occupied surface.
  geometry.clearGroups();
  const bvh=new MeshBVH(geometry,{indirect:true,maxLeafSize:8});
  const pos=geometry.attributes.position,idx=geometry.index?.array,cache=new Map();
  function triangle(number){
    if(cache.has(number))return cache.get(number);
    const points=[];
    for(let k=0;k<3;k++){
      const i=idx?idx[3*number+k]:3*number+k;
      points.push([pos.getX(i),pos.getY(i),pos.getZ(i)]);
    }
    const edges=points.map((p,i)=>minus(points[(i+1)%3],p)),normal=cross(edges[0],edges[1]);
    const tri={points,edges,normal,box:boxOf(points)};
    cache.set(number,tri);return tri;
  }
  const nodes=[],stack=[];
  bvh.traverse((depth,leaf,bounds,start,count)=>{
    const node={box:Array.from(bounds)};
    if(depth)stack[depth-1].children.push(node);else nodes.push(node);
    stack[depth]=node;
    if(leaf)node.faces=Array.from({length:count},(_,i)=>bvh.resolveTriangleIndex(start+i));
    else node.children=[];
  });
  mesh.tree={root:nodes[0],triangle,bvh,geometry};return mesh.tree;
}
const minus=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function boxOf(points){
  const b=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
  for(const p of points)for(let k=0;k<3;k++){b[k]=Math.min(b[k],p[k]);b[k+3]=Math.max(b[k+3],p[k]);}
  return b;
}
function boxMeets(a,b,start,delta,eps){
  for(let k=0;k<3;k++){
    const f=start[k],t=f+delta[k];
    if(a[k]+Math.min(f,t)>b[k+3]+eps||a[k+3]+Math.max(f,t)<b[k]-eps)return false;
  }
  return true;
}
function triangleInterval(a,b,start,delta,eps){
  if(!boxMeets(a.box,b.box,start,delta,eps))return null;
  let lo=0,hi=1;
  function test(axis){
    const norm=Math.sqrt(dot(axis,axis));
    if(norm<1e-18)return true;
    const tol=eps*norm,s=dot(start,axis),velocity=dot(delta,axis);
    const p=a.points.map(v=>dot(v,axis)),q=b.points.map(v=>dot(v,axis));
    const bottom=Math.min(...q)-Math.max(...p)-s,top=Math.max(...q)-Math.min(...p)-s;
    if(Math.abs(velocity)<norm*1e-14)return bottom<=tol && top>=-tol;
    const enter=bottom/velocity,exit=top/velocity;
    lo=Math.max(lo,Math.min(enter,exit));hi=Math.min(hi,Math.max(enter,exit));
    return lo<=hi+1e-12;
  }
  if(!test(a.normal)||!test(b.normal))return null;
  for(const x of a.edges)for(const y of b.edges)if(!test(cross(x,y)))return null;
  // The usual eleven axes coalesce for coplanar triangles. In-plane axes then decide.
  if(Math.abs(dot(a.normal,b.normal))**2>=(1-1e-10)*dot(a.normal,a.normal)*dot(b.normal,b.normal)){
    for(const e of a.edges)if(!test(cross(a.normal,e)))return null;
    for(const e of b.edges)if(!test(cross(b.normal,e)))return null;
  }
  return lo<=hi+1e-12&&hi>=0&&lo<=1?[Math.max(0,lo),Math.min(1,hi)]:null;
}
function contacts(a,b,from,to,eps,onInterval){
  const A=geometryTree(a),B=geometryTree(b),delta=minus(to,from),tolerance=eps/Math.max(eps,Math.hypot(...delta));
  function visit(n,m){
    if(!boxMeets(n.box,m.box,from,delta,eps))return null;
    if(n.faces&&m.faces){
      for(const i of n.faces)for(const j of m.faces){
        const hit=triangleInterval(A.triangle(i),B.triangle(j),from,delta,eps);
        if(hit&&onInterval(hit,tolerance))return hit;
      }
      return null;
    }
    const volume=n=>n.box.slice(0,3).reduce((p,v,i)=>p*(n.box[i+3]-v+eps),1);
    if(!m.children||n.children&&volume(n)>=volume(m)){
      for(const child of n.children){const hit=visit(child,m);if(hit)return hit;}
    }else for(const child of m.children){const hit=visit(n,child);if(hit)return hit;}
    return null;
  }
  return visit(A.root,B.root);
}
function firstContact(a,b,from,to,eps,after=0){
  return contacts(a,b,from,to,eps,(hit,tol)=>hit[1]>after+tol&&hit[0]<1+tol);
}
// Only closed connected shells enclose material. Test a point from each island of the
// other mesh, so an enclosed wick or piston is detected even before it crosses a wall.
function shellInfo(mesh){
  const tree=geometryTree(mesh);
  if(tree.shells)return tree.shells;
  const pos=tree.geometry.attributes.position,index=tree.geometry.index,count=(index?index.count:pos.count)/3;
  const extent=Math.max(1e-12,...tree.root.box.slice(0,3).map((v,k)=>tree.root.box[k+3]-v));
  const weld=extent*1e-6,ids=new Map(),edges=new Map(),parent=Array.from({length:count},(_,i)=>i);
  function root(i){while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;}
  function vertex(p){const key=p.map(x=>Math.round(x/weld)).join(',');if(!ids.has(key))ids.set(key,ids.size);return ids.get(key);}
  const active=[];
  for(let i=0;i<count;i++){
    const t=tree.triangle(i),v=t.points.map(vertex);
    if(new Set(v).size!==3||dot(t.normal,t.normal)<weld**4)continue;
    active.push(i);
    for(let k=0;k<3;k++){
      const a=v[k],b=v[(k+1)%3],key=a<b?a+','+b:b+','+a;
      const edge=edges.get(key);
      if(edge){parent[root(i)]=root(edge.face);edge.count++;}
      else edges.set(key,{face:i,count:1});
    }
  }
  const open=new Set(),islands=new Map();
  for(const e of edges.values())if(e.count!==2)open.add(root(e.face));
  for(const i of active){const r=root(i);if(!islands.has(r))islands.set(r,tree.triangle(i).points[0]);}
  const closed=new Set(active.filter(i=>!open.has(root(i))));
  return tree.shells={tree,closed,points:[...islands.values()]};
}
const rayDirections=[[1,.433,.247],[.371,1,.612],[.619,.239,1]].map(a=>new T.Vector3(...a).normalize());
function contains(shell,p,eps){
  if(!shell.closed.size)return false;
  const box=shell.tree.root.box;
  if(p.some((x,k)=>x<box[k]-eps||x>box[k+3]+eps))return false;
  let yes=0;
  for(const direction of rayDirections){
    const hits=shell.tree.bvh.raycast(new Ray(new T.Vector3(...p),direction),T.DoubleSide)
      .filter(hit=>shell.closed.has(hit.faceIndex)&&hit.distance>eps).sort((a,b)=>a.distance-b.distance);
    let n=0,last=-Infinity;
    for(const h of hits)if(h.distance-last>eps){last=h.distance;n++;}
    yes+=n%2;
  }
  return yes>=2;
}
function nested(a,b,offset,eps){
  const A=geometryTree(a).root.box,B=geometryTree(b).root.box;
  if(!boxMeets(A,B,offset,[0,0,0],eps))return false;
  const x=shellInfo(a),y=shellInfo(b);
  return x.points.some(p=>contains(y,p.map((v,k)=>v+offset[k]),eps))||
    y.points.some(p=>contains(x,minus(p,offset),eps));
}
function firstRelease(a,b,direction,maxTravel,eps){
  const spans=[];
  contacts(a,b,[0,0,0],direction.map(x=>x*maxTravel),eps,([lo,hi],tol)=>{
    let i=0;
    while(i<spans.length&&spans[i][1]<lo-tol)i++;
    const start=i;
    while(i<spans.length&&spans[i][0]<=hi+tol){
      lo=Math.min(lo,spans[i][0]);hi=Math.max(hi,spans[i][1]);i++;
    }
    spans.splice(start,i-start,[lo,hi]);
    return spans.length===1&&spans[0][0]<=0&&spans[0][1]>=1;
  });
  let end=0;
  for(const [lo,hi] of spans){
    if(lo>end+eps/maxTravel&&!nested(a,b,direction.map(x=>x*(lo+end)*maxTravel*.5),eps))break;
    end=hi;
  }
  if(end<1&&!spans.some(([lo])=>lo>end+eps/maxTravel)&&nested(a,b,direction.map(x=>x*(1+end)*maxTravel*.5),eps))end=1;
  return end*maxTravel;
}
function mountedContact(a,b,eps){
  // For zero translation the time interval spans the whole segment on an intersecting surface.
  return Boolean(firstContact(a,b,[0,0,0],[0,0,0],eps,-2))||nested(a,b,[0,0,0],eps);
}
module.exports={firstContact,firstRelease,mountedContact,minus,dot};
