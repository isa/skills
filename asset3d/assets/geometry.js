/* A shared pitch module produces mating, 20-degree involute tooth flanks. */
const AssemblyGeometry = (() => {
  const T=typeof A3D!=='undefined'?A3D:require('./vendor.js'), tau=Math.PI*2;
  const motion=typeof AssemblyMotion!=='undefined'?AssemblyMotion:require('./motion.js');
  function section(points,thickness,holes=[]) {
    const profile=new T.Shape(points.map(p=>new T.Vector2(...p)));
    for(const [x,y,r] of holes){const hole=new T.Path();hole.absarc(x,y,r,0,tau,true);profile.holes.push(hole);}
    const g=new T.ExtrudeGeometry(profile,{depth:thickness,bevelEnabled:false,curveSegments:32});
    return g.translate(0,0,-thickness/2);
  }
  function circle(radius) {
    const path=new T.Path();
    path.absarc(0,0,radius,0,tau,true);
    return path;
  }
  function teeth(r,n,internal) {
    const m=2*r/n, base=r*Math.cos(Math.PI/9);
    const pitch=tau/n, half=pitch/4;
    const involute = radius => {
      const a=Math.acos(Math.min(1,base/radius));
      return Math.tan(a)-a;
    };
    const invPitch=involute(r);
    const root=internal?r+1.25*m:r-1.25*m, tip=internal?r-m:r+m;
    const points=[];
    for (let i=0;i<n;i++) {
      const a=i*pitch;
      const point=(rad,angle)=>points.push(new T.Vector2(rad*Math.cos(angle),rad*Math.sin(angle)));
      point(root,a-pitch*.5);
      for (const side of [-1,1]) {
        for (let j=0;j<=5;j++) {
          const t=side<0 ? j/5 : 1-j/5, rad=root+(tip-root)*t;
          const flank=half+(internal?1:-1)*(involute(rad)-invPitch);
          point(rad,a+side*T.MathUtils.clamp(flank,.018*pitch,.48*pitch));
        }
      }
    }
    return points;
  }
  function wheel(spec) {
    const [dx,h,dz]=spec.size, r=dx/2;
    const inside=spec.shape==='internalGear', geared=spec.shape!=='ring';
    const shape=new T.Shape();
    if (inside || !geared) {
      shape.absarc(0,0,inside?r+3.3*dx/spec.teeth:r,0,tau,false);
      shape.holes.push(inside?new T.Path(teeth(r,spec.teeth,true).reverse()):circle(r*(spec.bore??.65)));
    } else {
      const pts=teeth(r,spec.teeth,false);
      shape.setFromPoints(pts);
      shape.closePath();
      shape.holes.push(circle(r*(spec.bore??.22)));
    }
    const g=new T.ExtrudeGeometry(shape,{depth:h,bevelEnabled:false,curveSegments:40});
    g.translate(0,0,-h/2).rotateX(-Math.PI/2).scale(1,1,dz/dx);
    return g;
  }
  function loft(stations) {
    const sections=[];
    for(let i=0;i<stations.length-1;i++){
      const prior=stations[Math.max(0,i-1)],a=stations[i],b=stations[i+1],after=stations[Math.min(stations.length-1,i+2)];
      for(let j=0;j<4;j++){
        const t=j/4,tt=t*t,ttt=tt*t,dy=b[0]-a[0],row=[a[0]+dy*t];
        for(let k=1;k<5;k++){
          const m0=(b[k]-prior[k])*dy/(b[0]-prior[0]),m1=(after[k]-a[k])*dy/(after[0]-a[0]);
          const v=(2*ttt-3*tt+1)*a[k]+(ttt-2*tt+t)*m0+(-2*ttt+3*tt)*b[k]+(ttt-tt)*m1;
          row.push(k>=3?Math.max(.001,v):v);
        }
        sections.push(row);
      }
    }
    sections.push(stations[stations.length-1]);
    const pos=[],indices=[],n=40;
    for(const [y,x,z,rx,rz] of sections) {
      for(let j=0;j<n;j++) {
        const a=tau*j/n; pos.push(x+rx*Math.cos(a),y,z+rz*Math.sin(a));
      }
    }
    for(let i=0;i<sections.length-1;i++) for(let j=0;j<n;j++) {
      const a=i*n+j,b=i*n+(j+1)%n,c=a+n,d=b+n;
      indices.push(a,c,b,b,c,d);
    }
    for(let j=1;j<n-1;j++) indices.push(0,j,j+1,(sections.length-1)*n,(sections.length-1)*n+j+1,(sections.length-1)*n+j);
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
    g.setIndex(indices);g.computeVertexNormals();return g;
  }
  function geometry(p) {
    const [x,y,z]=p.size||[1,1,1];
    switch(p.shape) {
      case 'dial':return new T.CircleGeometry(.5,96).scale(x,y,1);
      case 'box': return new T.RoundedBoxGeometry(x,y,z,3,Math.min(.105,Math.min(x,y,z)*.19));
      case 'cylinder':return new T.CylinderGeometry(x/2*(p.top??1),x/2,y,48).scale(1,1,z/x);
      case 'ellipsoid':return new T.SphereGeometry(1,40,28).scale(x/2,y/2,z/2);
      case 'ring':case 'gear':case 'internalGear':return wheel(p);
      case 'tube':return new T.TubeGeometry(motion.curve(p.path),Math.min(256,Math.max(12,p.path.length*5)),p.radius,12,false);
      case 'lathe':return new T.LatheGeometry(p.profile.map(v=>new T.Vector2(...v)),56);
      case 'outline':return section(p.profile,p.depth,p.holes);
      case 'loft':return loft(p.sections);
      case 'mesh': {
        const g = new T.BufferGeometry();
        g.setAttribute('position',new T.Float32BufferAttribute(p.vertices.flat(),3));
        g.setIndex(p.faces.flat());g.computeVertexNormals();return g;
      }
      default:throw new Error('Unsupported geometry '+p.shape);
    }
  }
  function featureEdges(g,p) {
    // Keep mesh boundaries and sharp changes of surface normal.
    const threshold = p.shape==='gear'||p.shape==='internalGear'?38:33;
    const raw=new T.EdgesGeometry(g,threshold);
    const coords=Array.from(raw.getAttribute('position').array);raw.dispose();
    return coords;
  }
  return {geometry,featureEdges};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=AssemblyGeometry;
