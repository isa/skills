/* Build interchange meshes from the same piece geometry and actuators as the viewer. */
async function exportAssemblyGLB(s){
  const T=A3D,X=A3Export,tau=2*Math.PI;
  const scene=new X.Scene(),root=new T.Group();
  root.name=s.title;
  root.userData={asset3d_source:JSON.stringify(s),asset3d_format:s.format,asset3d_period:s.period};
  scene.add(root);
  const parts=new Map(),motions=[],materials=new Map(),patterns=new Map(),revealGates=new Map();
  const layout=s.view?.explosion,smoothInspection=layout?.version===2;
  const stepsByPart=new Map(s.parts.map(p=>[p.id,AssemblyExplosion.entry(s,p)]));
  const explodedTime=AssemblyExplosion.exchangeTimeline([...stepsByPart.values()]);
  const explodedDuration=explodedTime.frameCount/60;
  if(layout)root.userData.asset3d_explosion_frames=explodedTime.frameCount;
  if(smoothInspection)root.userData.asset3d_explosion_plan=JSON.stringify(layout);
  const inventory=new Map((s.physicalInventory||[]).map(p=>[p.id,p.groups]));

  function patternTexture(finish){
    const wood=finish.pattern==='wood',key=wood?'wood-'+finish.color:'brush-'+finish.roughness;
    if(patterns.has(key))return patterns.get(key);
    const canvas=document.createElement('canvas');
    canvas.width=512;canvas.height=wood?256:4;
    const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(canvas.width,canvas.height);
    const tint=new T.Color(finish.color),channels=[tint.r,tint.g,tint.b];
    const lut=Array.from({length:4097},(_,i)=>{const c=i/4096;return Math.round(255*(c<=.0031308?12.92*c:1.055*c**(1/2.4)-.055));});
    for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
      const u=tau*(x+.5)/canvas.width,v=tau*(1-(y+.5)/canvas.height),i=4*(y*canvas.width+x);
      if(wood){
        const grain=1+.075*Math.sin(u+7*Math.sin(v));
        for(let c=0;c<3;c++)pixels.data[i+c]=lut[Math.min(4096,Math.round(4096*channels[c]*grain))];
      }else{
        const rough=Math.max(.05,Math.min(1,finish.roughness+.04*Math.sin(4*u+1.2*Math.sin(u))));
        pixels.data[i]=255;pixels.data[i+1]=Math.round(255*rough);pixels.data[i+2]=255;
      }
      pixels.data[i+3]=255;
    }
    ctx.putImageData(pixels,0,0);
    const tex=new T.CanvasTexture(canvas);tex.name=key;
    tex.wrapS=tex.wrapT=T.RepeatWrapping;if(wood)tex.colorSpace=T.SRGBColorSpace;
    patterns.set(key,tex);return tex;
  }
  function material(piece,finish){
    const key=JSON.stringify([piece.mat,piece.finish,piece.color,finish.opacity,piece.instrument,piece.shape==='dial']);
    if(materials.has(key))return materials.get(key);
    let m;
    if(piece.shape==='dial'){
      const map=AssemblyDial.texture(s.instruments[piece.instrument]);map.name=piece.instrument+' dial face';
      m=new T.MeshBasicMaterial({map,side:T.DoubleSide});
    }else{
      m=new T.MeshStandardMaterial({color:finish.color,metalness:finish.metalness,roughness:finish.roughness,
        opacity:finish.opacity,transparent:finish.opacity<1,side:T.DoubleSide});
      if(finish.pattern==='wood'){m.map=patternTexture(finish);m.color.set(0xffffff);}
      if(finish.pattern==='brushed'){m.roughnessMap=patternTexture(finish);m.roughness=1;}
    }
    m.name=[piece.finish||piece.mat,piece.color,piece.instrument].filter(Boolean).join(' ');
    m.userData={asset3d_material:piece.mat,asset3d_finish:JSON.stringify(finish),asset3d_pattern:finish.pattern};
    if(piece.shape==='dial')m.userData.asset3d_instrument=piece.instrument;
    materials.set(key,m);return m;
  }
  function patternUV(geometry,finish){
    if(finish.pattern==='plain')return;
    const pos=geometry.attributes.position,uv=new Float32Array(2*pos.count);
    for(let i=0;i<pos.count;i++){
      if(finish.pattern==='wood'){
        uv[2*i]=135*pos.getX(i)/tau;
        uv[2*i+1]=(11*pos.getZ(i)+2*pos.getY(i))/tau;
      }else{uv[2*i]=80*pos.getY(i)/tau;uv[2*i+1]=.5;}
    }
    if(geometry.attributes.uv)geometry.setAttribute('uv1',geometry.attributes.uv);
    geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  }
  function attachMotion(node,spec){
    const update=AssemblyMotion.actuator(node,spec,s.instruments,s.drives,s.tracks);
    if(!update)return null;
    let gate=null;
    if(['flow','brewStream'].includes(spec.motion.kind)){gate=new T.Group();gate.name=node.name+' visibility';}
    motions.push({node,move:spec.motion,update,gate});
    return gate;
  }
  for(const p of s.parts){
    const frame=new T.Group();frame.name=p.name;
    frame.userData={asset3d_id:p.id,asset3d_label:p.name,asset3d_why:p.why,asset3d_shell:p.shell,
      asset3d_explode:JSON.stringify(p.explode)};
    const partGate=attachMotion(frame,p);if(partGate)frame.add(partGate);
    let surfaces=partGate||frame;
    const step=stepsByPart.get(p.id);
    if(layout)frame.userData.asset3d_inspection=JSON.stringify(layout.parts[p.id]);
    if(!smoothInspection && step.mode==='reveal'){
      const gate=new T.Group();gate.name=p.id+' inspection visibility';gate.userData.asset3d_reveal=p.id;
      surfaces.add(gate);surfaces=gate;revealGates.set(p.id,gate);
    }
    parts.set(p.id,frame);
    p.pieces.forEach((piece,i)=>{
      const geom=AssemblyGeometry.geometry(piece),finish=AssemblyFinish.resolve(s,piece);
      if(piece.shape!=='dial')patternUV(geom,finish);
      const mesh=new T.Mesh(geom,material(piece,finish));
      mesh.name=p.id+'_'+String(i+1).padStart(3,'0')+'_'+piece.shape;
      const group=inventory.get(p.id)?.find(g=>i>=g.first&&i<=g.last);
      mesh.userData={asset3d_part:p.id,asset3d_piece:i,asset3d_shape:piece.shape,asset3d_feature:group?.basis||p.name};
      const gate=attachMotion(mesh,piece),parent=surfaces;
      if(gate){parent.add(gate);gate.add(mesh);}else parent.add(mesh);
    });
  }
  for(const p of s.parts)(parts.get(p.parent)||root).add(parts.get(p.id));

  // Find a complete repeat for rational gear ratios. An arbitrary non-repeating drive
  // gets one accurately sampled operating period with its analytic source alongside.
  const periodic=motions.filter(({move})=>['spin','rock','slide','pulse','rod','piston','flow'].includes(move.kind)&&!move.window);
  let cycles=1;
  const trackRates=Object.values(s.tracks||{}).map(track=>track.advance/track.segments);
  const repeats=n=>trackRates.every(rate=>Math.abs(n*rate-Math.round(n*rate))<1e-7)&&periodic.every(({move})=>Math.abs(n*(move.rate??1)-Math.round(n*(move.rate??1)))<1e-7);
  while(s.playback!=='once'&&cycles<64&&!repeats(cycles))cycles++;
  const closed=repeats(cycles);if(!closed)cycles=1;
  root.userData.asset3d_operating_periods=cycles;root.userData.asset3d_rates_repeat=closed;
  const baseSteps=Math.max(2,Math.ceil(60*s.period),...Object.values(s.tracks||{}).map(t=>Math.ceil(Math.abs(t.advance)*8)),...motions.map(({move})=>Math.ceil(32*Math.abs(move.rate??1))));
  const steps=baseSteps*cycles,duration=cycles*s.period;
  const regular=new Set(Array.from({length:steps+1},(_,i)=>Math.fround(i*s.period/baseSteps)));
  const add=t=>{if(t>0&&t<cycles)regular.add(Math.fround(t*s.period));};
  for(let cycle=0;cycle<cycles;cycle++){
    for(const dial of [...Object.values(s.instruments||{}),...Object.values(s.drives||{})])
      for(const [t] of dial.samples)add(cycle+t);
    // Protect resets and switches from interpolating across the preceding frame.
    for(const {move} of motions){
      if(move.kind==='drive'&&move.action==='rotate'){
        const samples=s.drives[move.channel].samples;
        for(let i=1;i<samples.length;i++){
          const [a,va]=samples[i-1],[b,vb]=samples[i];
          const n=Math.ceil(1.5*Math.abs((vb-va)*move.gain)/11.25);
          for(let j=1;j<n;j++)add(cycle+a+(b-a)*j/n);
        }
      }
      if(move.kind==='flow'){
        const [a,b]=move.window||[0,1];
        const n=Math.ceil(Math.abs(move.rate??1)*Math.max(48,4*move.path.length));
        for(let j=0;j<=n;j++)add(cycle+a+(b-a)*j/n);
      }
      const boundaries=[...(move.window||[]),1];
      if(move.kind==='flow'){
        const [lo,hi]=move.window||[0,1],rate=move.rate??1,phase=move.phase??0;
        const start=move.window?0:cycle;
        for(let n=Math.ceil(start*rate+phase);n<=Math.floor((start+1)*rate+phase);n++)
          boundaries.push(lo+(hi-lo)*((n-phase)/rate-start));
      }
      for(const t of boundaries)for(const d of [-.00001,0,.00001])add(cycle+t+d);
    }
  }
  const times=[...regular].sort((a,b)=>a-b),tracks=[];
  function addTrack(node,key,values,width,Type,discrete=false){
    if(values.every((v,i)=>Math.abs(v-values[i%width])<1e-7))return;
    const track=new Type(node.uuid+'.'+key,times,values,discrete?X.InterpolateDiscrete:undefined);
    // Keep held samples beside resets. DCC importers can merge subframe endpoint keys.
    tracks.push(track);
  }
  for(const {node,move,update,gate} of motions){
    const position=[],rotation=[],scale=[],visibility=[];let last=null;
    for(const seconds of times){
      update(AssemblyMotion.sceneTime(s,seconds===times[times.length-1]?cycles:seconds/s.period));
      let q=node.quaternion.toArray();
      if(last&&last.reduce((sum,v,i)=>sum+v*q[i],0)<0)q=q.map(v=>-v);
      last=q;rotation.push(...q);position.push(...node.position.toArray());scale.push(...node.scale.toArray());
      if(gate){const v=node.visible?1:0;visibility.push(v,v,v);}
    }
    addTrack(node,'position',position,3,X.VectorKeyframeTrack);
    addTrack(node,'quaternion',rotation,4,X.QuaternionKeyframeTrack);
    addTrack(node,'scale',scale,3,X.VectorKeyframeTrack);
    if(gate)addTrack(gate,'scale',visibility,3,X.VectorKeyframeTrack,true);
    update(0);
    if(gate){gate.scale.setScalar(node.visible?1:0);node.visible=true;}
  }
  root.updateMatrixWorld(true);
  const spread=[];
  // The live v2 route eases between stops. Bake its actual world displacement at
  // every exchange frame so Blender and FBX retain the acceleration within each leg.
  const inspectionFrames=smoothInspection
    ?Array.from({length:explodedTime.frameCount+1},(_,i)=>i):explodedTime.frames;
  const inspectionSeconds=inspectionFrames.map(f=>f/60);
  const inspectionAmounts=smoothInspection
    ?inspectionFrames.map(f=>AssemblyExplosion.amountAt(explodedTime,f)):explodedTime.stops;
  for(const p of s.parts){
    const part=parts.get(p.id),step=stepsByPart.get(p.id),parentStep=stepsByPart.get(p.parent);
    const start=part.getWorldPosition(new T.Vector3());
    const values=[];
    // Each frame keeps its original operating parent. Subtract its parent's own
    // scheduled world displacement so virtual extraction never moves another part.
    for(const u of inspectionAmounts){
      const world=start.clone().add(new T.Vector3(...AssemblyExplosion.displacement(step,u)));
      if(parentStep)world.sub(new T.Vector3(...AssemblyExplosion.displacement(parentStep,u)));
      values.push(...part.parent.worldToLocal(world).toArray());
    }
    spread.push(new X.VectorKeyframeTrack(part.uuid+'.position',inspectionSeconds,values));
    const gate=revealGates.get(p.id);
    if(gate){
      const scales=inspectionAmounts.flatMap(u=>{const a=AssemblyExplosion.visibility(step,u);return [a,a,a];});
      spread.push(new X.VectorKeyframeTrack(gate.uuid+'.scale',inspectionSeconds,scales));
    }
  }
  // NLA and FBX mixers may zero an unkeyed translation or scale when switching
  // actions. Explicit rest keys keep both clips independently playable.
  const restByTrack=new Map();
  root.traverse(node=>{
    for(const key of ['position','quaternion','scale'])restByTrack.set(node.uuid+'.'+key,node[key].toArray());
  });
  const operatingNames=new Set(tracks.map(t=>t.name)),explodedNames=new Set(spread.map(t=>t.name));
  function constant(track,end){
    const value=restByTrack.get(track.name);
    return new track.constructor(track.name,[0,end],[...value,...value],track.getInterpolation());
  }
  for(const track of tracks)if(!explodedNames.has(track.name))spread.push(constant(track,explodedDuration));
  for(const track of spread)if(!operatingNames.has(track.name))tracks.push(constant(track,duration));
  const animations=[new X.AnimationClip('Operating cycle',duration,tracks),new X.AnimationClip('Exploded view',explodedDuration,spread)];
  return new X.GLTFExporter().parseAsync(scene,{binary:true,onlyVisible:false,trs:true,animations});
}
