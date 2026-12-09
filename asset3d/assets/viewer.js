/* Public Asset3D v1 canvas renderer. The host owns every control and label. */
const Asset3D = (() => {
  const T=A3D;
  // Creases belong to individual meshes. A seam between two fitted parts needs both surfaces.
  function contactEdges(renderer,scene,camera){
    const target=new T.WebGLRenderTarget(1,1,{minFilter:T.NearestFilter,magFilter:T.NearestFilter,generateMipmaps:false});
    const size=new T.Vector2(),savedColor=new T.Color(),lastView=new T.Matrix4(),lastProjection=new T.Matrix4();
    const cameraFar={value:1},pixelStep={value:1},pixelFootprint={value:1};
    const ink=new T.ShaderMaterial({
      transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
      uniforms:{surfaceMap:{value:target.texture},inkColor:{value:new T.Color('#55595b')},pixelStep,pixelFootprint},
      vertexShader:'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
      fragmentShader:`
        #include <packing>
        uniform sampler2D surfaceMap;
        uniform vec3 inkColor;
        uniform float pixelStep, pixelFootprint;
        vec4 sampleAt(ivec2 p){
          return texelFetch(surfaceMap,clamp(p,ivec2(0),textureSize(surfaceMap,0)-1),0);
        }
        float contact(ivec2 p,ivec2 stepPx,vec4 a){
          vec4 b=sampleAt(p+stepPx);
          if(b.a==0. || a.a==b.a)return 0.;
          float za=unpackRGBToDepth(a.rgb), zb=unpackRGBToDepth(b.rgb);
          vec4 before=sampleAt(p-stepPx), after=sampleAt(p+2*stepPx);
          // Extrapolate each face to the shared pixel boundary, including on sloped seats.
          float da=before.a==a.a ? za-unpackRGBToDepth(before.rgb) : 0.;
          float db=after.a==b.a ? unpackRGBToDepth(after.rgb)-zb : 0.;
          float footprint=max(pixelFootprint*min(za,zb)*length(vec2(stepPx))/pixelStep,1.e-7);
          float midpointGap=abs((za+.5*da)-(zb-.5*db));
          float gap=max(0.,midpointGap-min(.5*abs(da-db),2.*footprint));
          return 1.-smoothstep(.85*footprint,2.5*footprint,gap);
        }
        void main(){
          ivec2 p=ivec2(gl_FragCoord.xy);
          vec4 a=sampleAt(p);
          if(a.a==0.)discard;
          int s=int(pixelStep);
          // Weight both sides of the seam to give diagonal strokes fractional coverage.
          float axial=contact(p,ivec2(s,0),a)+contact(p,ivec2(-s,0),a)
                     +contact(p,ivec2(0,s),a)+contact(p,ivec2(0,-s),a);
          float diagonal=contact(p,ivec2(s,s),a)+contact(p,ivec2(-s,s),a)
                        +contact(p,ivec2(s,-s),a)+contact(p,ivec2(-s,-s),a);
          float edge=min(.78,.27*axial+.15*diagonal);
          if(edge<=0.)discard;
          gl_FragColor=vec4(inkColor,edge);
          #include <colorspace_fragment>
        }`
    });
    const triangle=new T.BufferGeometry();
    triangle.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
    const overlay=new T.Mesh(triangle,ink);
    overlay.name='Assembly contact edges';overlay.frustumCulled=false;scene.add(overlay);
    let dirty=true,lastTime,lastExplosion;
    function partTag(index){
      return new T.ShaderMaterial({side:T.DoubleSide,clipping:true,toneMapped:false,
        uniforms:{partNumber:{value:(index+1)/255},fadeAlpha:{value:1},cameraFar},
        vertexShader:`
          #include <clipping_planes_pars_vertex>
          varying float eyeDepth;
          void main(){
            vec4 mvPosition=modelViewMatrix*vec4(position,1.);
            eyeDepth=-mvPosition.z;
            gl_Position=projectionMatrix*mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader:`
          #include <packing>
          #include <clipping_planes_pars_fragment>
          uniform float partNumber,cameraFar,fadeAlpha;
          varying float eyeDepth;
          void main(){
            #include <clipping_planes_fragment>
            if(fadeAlpha<1. && fadeAlpha<=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715)))))discard;
            gl_FragColor=vec4(packDepthToRGB(eyeDepth/cameraFar),partNumber);
          }`
      });
    }
    function add(body,tag){
      const surface=new T.Mesh(body.geometry,tag);
      surface.layers.set(1);body.add(surface);
    }
    function resize(){
      renderer.getDrawingBufferSize(size);target.setSize(size.x,size.y);
      pixelStep.value=Math.max(1,Math.round(.8*renderer.getPixelRatio()));
      pixelFootprint.value=2*Math.tan(T.MathUtils.degToRad(camera.fov*.5))*pixelStep.value/size.y;
      dirty=true;
    }
    function update(time,explosion){
      if(!overlay.visible)return;
      if(!dirty&&lastTime===time&&lastExplosion===explosion&&lastView.equals(camera.matrixWorld)&&lastProjection.equals(camera.projectionMatrix))return;
      dirty=false;lastTime=time;lastExplosion=explosion;
      lastView.copy(camera.matrixWorld);lastProjection.copy(camera.projectionMatrix);
      cameraFar.value=camera.far;
      const layers=camera.layers.mask,alpha=renderer.getClearAlpha();
      renderer.getClearColor(savedColor);renderer.setClearColor(0,0);
      camera.layers.set(1);renderer.setRenderTarget(target);renderer.render(scene,camera);
      renderer.setRenderTarget(null);camera.layers.mask=layers;renderer.setClearColor(savedColor,alpha);
    }
    return {partTag,add,resize,update,inkColor:ink.uniforms.inkColor.value,
      show(visible){overlay.visible=visible;dirty=true;},dispose(){target.dispose();}};
  }

  function mount(canvas,s,options={}) {
    if(!(canvas instanceof HTMLCanvasElement))throw new TypeError('mount expects a canvas');
    if(s.format!=='asset3d.scene' || s.version!==1)throw new TypeError('Expected asset3d.scene version 1');
    const byId=new Map(),events=new EventTarget(),lifetime=new AbortController();
    let active=true,raf=0,labelsEnabled=true,pickHighlight='#25302a';
    let emphasizeSelection=true,contextOpacity=.09;
    const emit=(type,data)=>events.dispatchEvent(new CustomEvent(type,{detail:data}));
    const listen=(type,fn)=>canvas.addEventListener(type,fn,{signal:lifetime.signal});
    const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'high-performance'});
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));
    renderer.outputColorSpace=T.SRGBColorSpace;renderer.localClippingEnabled=true;renderer.setClearColor(0x000000,0);
    renderer.toneMapping=T.ACESFilmicToneMapping;
    const scene=new T.Scene(),camera=new T.PerspectiveCamera(33,1,.015,200);
    const controls=new T.OrbitControls(camera,canvas);
    controls.enableDamping=true;controls.dampingFactor=.12;controls.enablePan=true;controls.maxPolarAngle=Math.PI*.91;
    const toon=AssemblyToon.layer(options.style??s.view.style??AssemblyToon.defaults());
    let navigation='orbit',spaceHeld=false;
    const hadTabIndex=canvas.hasAttribute('tabindex');
    if(!hadTabIndex)canvas.tabIndex=0;
    function navigationMode(temporary=false){
      const pan=navigation==='pan'||temporary||spaceHeld;
      controls.mouseButtons.LEFT=pan?T.MOUSE.PAN:T.MOUSE.ROTATE;
      controls.touches.ONE=pan?T.TOUCH.PAN:T.TOUCH.ROTATE;
    }
    const listenWindow=(type,fn)=>window.addEventListener(type,fn,{signal:lifetime.signal});
    listenWindow('keydown',e=>{
      if(e.code!=='Space'||e.ctrlKey||e.metaKey)return;
      const focused=document.activeElement;
      if(focused!==canvas&&!(focused===document.body&&canvas.matches(':hover')))return;
      e.preventDefault();spaceHeld=true;navigationMode();
    });
    function releasePan(){spaceHeld=false;navigationMode();}
    listenWindow('keyup',e=>{if(e.code==='Space')releasePan();});
    listenWindow('blur',releasePan);listen('blur',releasePan);
    canvas.addEventListener('pointerdown',e=>{
      canvas.focus({preventScroll:true});navigationMode(e.altKey);
    },{capture:true,signal:lifetime.signal});
    const defaultDir=new T.Vector3(...(options.cameraDirection||s.view.cameraDirection||[.64,.36,1])).normalize();
    const sky=new T.HemisphereLight(0xfff9ed,0xc7d0c7,.85);scene.add(sky);
    const key=new T.DirectionalLight(0xfff4e4,1.55);key.position.set(-3.4,7,4.4);scene.add(key);
    const fill=new T.DirectionalLight(0xe0ebe3,.40);fill.position.set(4,2,-3);scene.add(fill);
    const pmrem=new T.PMREMGenerator(renderer),studio=new T.RoomEnvironment();
    const environment=pmrem.fromScene(studio,.035);scene.environment=environment.texture;
    scene.environmentIntensity=.43;studio.dispose();pmrem.dispose();
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;
    key.castShadow=true;key.shadow.mapSize.set(1024,1024);key.shadow.bias=-.00022;key.shadow.normalBias=.012;
    const colors={...s.view.theme.palette},hostColors={};
    const cutDir=defaultDir.clone();
    const frontPlane=new T.Plane(cutDir.clone().negate(),100),ghostPlane=new T.Plane(cutDir.clone(),-100);
    const vp=new T.Vector2(1,1),rig=AssemblyMotion.rig(s),drawRoot=new T.Group();
    scene.add(drawRoot);
    const paintMaterials=[],clickables=[],pieceUpdates=[];
    function paint(finish) {
      const {color,metalness,roughness,opacity,pattern}=finish;
      const mat=new T.MeshStandardMaterial({color,metalness,roughness,side:T.DoubleSide,transparent:opacity<1,opacity,depthWrite:opacity===1});
      mat.forceSinglePass=true;
      toon.attach(mat,pattern);
      return mat;
    }
    const lineSets=[];
    const contacts=contactEdges(renderer,scene,camera);
    function technicalLine(coords,material){
      if(!coords.length)return null;
      const lines=new T.LineSegmentsGeometry();lines.setPositions(coords);
      const object=new T.LineSegments2(lines,material);
      object.frustumCulled=false;return object;
    }
    function lineMaterial(opacity,width){
      const mat=new T.LineMaterial({color:0x55595b,linewidth:width,transparent:true,opacity,depthWrite:false});
      mat.resolution.copy(vp);mat.polygonOffset=true;mat.polygonOffsetFactor=-1;mat.polygonOffsetUnits=-1;return mat;
    }
    const continuousExplosion=s.view.explosion?.version===2;
    const plannedExplosion=continuousExplosion||s.view.explosion?.version===1;
    const reveals=[];
    function revealShadow(){
      return new T.ShaderMaterial({side:T.DoubleSide,uniforms:{fadeAlpha:{value:1}},
        vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader:`
          #include <packing>
          uniform float fadeAlpha;
          void main(){
            if(fadeAlpha<=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715)))))discard;
            gl_FragColor=packDepthToRGBA(gl_FragCoord.z);
          }`});
    }
    for(const spec of s.parts) {
      const step=AssemblyExplosion.entry(s,spec);
      const group=new T.Group();group.userData.partId=spec.id;drawRoot.add(group);
      const item={spec,group,frame:rig.frames.get(spec.id),bodies:[],step,offset:new T.Vector3(),alpha:1,contactTag:null,shadowDepth:null};
      if(step.mode==='reveal')reveals.push(step);
      byId.set(spec.id,item);
      const palette=new Map();
      for(const p of spec.pieces) {
        const g=AssemblyGeometry.geometry(p);g.computeBoundingBox();
        const local=new T.Group();group.add(local);
        const update=AssemblyMotion.actuator(local,p,s.instruments,s.drives,s.tracks);if(update)pieceUpdates.push(update);
        const finish=AssemblyFinish.resolve(s,p),pattern=finish.pattern;
        const finishKey=JSON.stringify([p.mat,p.finish,p.color,finish.opacity]);
        if(!palette.has(finishKey)) {
          const mat=paint(finish);
          const ghost=mat.clone();
          toon.attach(ghost,pattern);
          ghost.transparent=true;ghost.depthWrite=false;ghost.opacity=.12;ghost.clippingPlanes=[ghostPlane];
          const crease=lineMaterial(.76,1.10),ghostCrease=lineMaterial(.22,.95);
          ghostCrease.clippingPlanes=[ghostPlane];
          const set={owner:item,materialKey:p.mat,tint:p.color,mat,ghost,crease,ghostCrease,base:mat.opacity,shell:spec.shell};
          paintMaterials.push(set);palette.set(finishKey,set);
        }
        const set=palette.get(finishKey),body=new T.Mesh(g,set.mat);
        body.renderOrder=set.base<1?3:1;
        if(p.shape==='dial'){
          body.material=new T.MeshBasicMaterial({map:AssemblyDial.texture(s.instruments[p.instrument]),side:T.DoubleSide,toneMapped:false});
          body.material.map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
        }
        body.userData.geometrySpec=p;
        body.castShadow=set.base>=1&&p.shape!=='dial';body.receiveShadow=p.shape!=='dial';
        body.userData.owner=item;clickables.push(body);item.bodies.push(body);local.add(body);
        if(set.base===1){
          item.contactTag??=contacts.partTag(byId.size-1);
          contacts.add(body,item.contactTag);
        }
        const coords=AssemblyGeometry.featureEdges(g,p);
        const edges=technicalLine(coords,set.crease),ghostEdges=spec.shell?technicalLine(coords,set.ghostCrease):null;
        if(edges){edges.renderOrder=3;local.add(edges);}
        if(ghostEdges){ghostEdges.renderOrder=7;ghostEdges.visible=false;local.add(ghostEdges);}
        const surfaces={ghostEdges,set,body};lineSets.push(surfaces);
        if(spec.shell) {
          const shade=new T.Mesh(g,set.ghost);
          shade.renderOrder=5;shade.visible=false;
          local.add(shade);surfaces.shade=shade;
        }
      }
    }
    const shadows=new T.Group();scene.add(shadows);
    const groundGeom=new T.BufferGeometry();
    groundGeom.setAttribute('position',new T.Float32BufferAttribute([-1,0,-1,1,0,-1,1,0,1,-1,0,1],3));groundGeom.setIndex([0,2,1,0,3,2]);
    const shadow=new T.Mesh(groundGeom,new T.ShaderMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,
      vertexShader:'varying vec2 pos;void main(){pos=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'varying vec2 pos;void main(){float b=max(0.,1.-dot(pos,pos));gl_FragColor=vec4(.24,.26,.19,b*b*.19);}' }));
    shadow.renderOrder=-5;shadows.add(shadow);
    let explode=0,cut=0,playing=false,speed=1,time=s.view.startPhase??0,prevTime=performance.now(),phaseIndex=-1,selection=null;
    function advanceClock(now){
      if(playing&&!inspectionHeld()&&!document.hidden)time+=Math.max(0,now-prevTime)*.001*speed/s.period;
      prevTime=Math.max(prevTime,now);
      if(s.playback==='once'&&time>=1&&playing){time=1;playing=false;changed();}
    }
    document.addEventListener('visibilitychange',()=>{prevTime=performance.now();},{signal:lifetime.signal});
    let focus=null,selectedInstrument=null,lastReading='';
    const initialDirection=new T.Vector3(),focusCenter=new T.Vector3();
    const tmp=new T.Vector3();
    let spreadTarget=null,spreadStamp=0;
    const inspectionHeld=()=>plannedExplosion&&(explode>0||spreadTarget>0);
    const displayedTime=()=>!continuousExplosion&&inspectionHeld()?0:time;
    const displayedPhase=()=>Math.min(s.stages.length-1,Math.floor((AssemblyMotion.sceneTime(s,displayedTime())%1)*s.stages.length));
    let lastAmount=-1;
    function pose(t,e) {
      t=AssemblyMotion.sceneTime(s,!continuousExplosion&&plannedExplosion&&(e>0||inspectionHeld())?0:t);rig.tick(t);
      let fadeChanged=false;
      for(const item of byId.values()){
        const {frame,group,offset,step}=item;
        if(lastAmount!==e){
          const alpha=AssemblyExplosion.visibility(step,e);
          if(item.alpha!==alpha){item.alpha=alpha;fadeChanged=true;}
          offset.fromArray(AssemblyExplosion.displacement(step,e));
        }
        frame.matrixWorld.decompose(group.position,group.quaternion,group.scale);
        group.visible=frame.visible&&item.alpha>0&&(!focus||focus.ids.has(item.spec.id));
        group.position.add(offset);
      }
      lastAmount=e;
      if(fadeChanged)appearance();
      for(const update of pieceUpdates)update(t);
      drawRoot.updateMatrixWorld(true);
    }
    // Operating motion sets the assembled envelope. A staged extraction can reach its
    // widest point at an intermediate waypoint. Fit each straight segment at both ends.
    const stops=plannedExplosion?[...new Set([0,1,...[...byId.values()].flatMap(item=>AssemblyExplosion.keys(item.step))])].sort((a,b)=>a-b):[0,1];
    const bounds=stops.map(()=>new T.Box3()),samples=stops.map(()=>[]);
    function includeBox(k,box){
      if(box.isEmpty())return;
      bounds[k].union(box);
      for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z])samples[k].push(new T.Vector3(x,y,z));
    }
    const operating=clickables.map(()=>new T.Box3()),restBoxes=new Map([...byId.values()].map(item=>[item,new T.Box3()]));
    for(let i=0;i<13;i++){
      pose(i/12,0);
      clickables.forEach((body,k)=>{
        const item=body.userData.owner;
        if(!body.parent.visible||!item.group.visible)return;
        const box=body.geometry.boundingBox.clone().applyMatrix4(body.matrixWorld);
        operating[k].union(box);if(continuousExplosion||i===0)restBoxes.get(item).union(box);
      });
    }
    for(const box of operating)includeBox(0,box);
    for(let k=1;k<stops.length;k++){
      if(plannedExplosion){
        for(const [item,box] of restBoxes)includeBox(k,box.clone().translate(tmp.fromArray(AssemblyExplosion.displacement(item.step,stops[k]))));
      }else{
        clickables.forEach((body,i)=>includeBox(k,operating[i].clone().translate(tmp.fromArray(body.userData.owner.step.offset))));
      }
    }
    pose(time,0);
    const maxSize=Math.max(...bounds.map(b=>b.getSize(new T.Vector3()).length()));
    function framingInterval(){
      if(continuousExplosion)return AssemblyExplosion.interval(stops,explode);
      let hi=1;while(hi<stops.length-1&&explode>stops[hi])hi++;
      return [hi-1,hi,(explode-stops[hi-1])/(stops[hi]-stops[hi-1])];
    }
    const lightTarget=bounds[0].getCenter(new T.Vector3());
    key.target.position.copy(lightTarget);scene.add(key.target);
    key.position.set(-.55,1,.68).multiplyScalar(maxSize).add(lightTarget);
    Object.assign(key.shadow.camera,{left:-maxSize*.65,right:maxSize*.65,top:maxSize*.65,bottom:-maxSize*.65,near:.1,far:maxSize*3});
    key.shadow.camera.updateProjectionMatrix();
    const centers=bounds.map(b=>b.getCenter(new T.Vector3())),sizes=bounds.map(b=>b.getSize(new T.Vector3()));
    const distances=stops.map(()=>1),lastFrameTarget=new T.Vector3();
    let lastFit=1,initialized=false;
    const fitDirection=defaultDir.clone();
    function updateDistance(direction=fitDirection) {
      fitDirection.copy(direction);
      const right=new T.Vector3().crossVectors(new T.Vector3(0,1,0),direction).normalize();
      const up=new T.Vector3().crossVectors(direction,right).normalize();
      const tan=Math.tan(T.MathUtils.degToRad(camera.fov*.5));
      for(let e=0;e<stops.length;e++){
        let best=0;for(const pt of samples[e]){
          const d=tmp.copy(pt).sub(centers[e]),z=d.dot(direction);
          best=Math.max(best,z+Math.abs(d.dot(up))/(tan*.82),z+Math.abs(d.dot(right))/(tan*camera.aspect*.85));
        }distances[e]=best*1.025;
      }
    }
    function frame(reset=false) {
      if(reset)updateDistance(defaultDir);
      const [lo,hi,f]=framingInterval(),d=T.MathUtils.lerp(distances[lo],distances[hi],f);
      const target=centers[lo].clone().lerp(centers[hi],f);
      const fitted=target.clone();
      if(reset||!initialized){camera.position.copy(defaultDir).multiplyScalar(d).add(target);initialized=true;}
      else {target.add(tmp.copy(controls.target).sub(lastFrameTarget));camera.position.sub(controls.target).multiplyScalar(d/lastFit).add(target);}
      lastFrameTarget.copy(fitted);
      controls.target.copy(target);
      controls.minDistance=d*.22;controls.maxDistance=d*3.8;camera.near=Math.max(.005,d/600);camera.far=d*24;
      camera.updateProjectionMatrix();controls.update();lastFit=d;
    }
    function ground() {
      const [lo,hi,f]=framingInterval(),size=sizes[lo].clone().lerp(sizes[hi],f);
      const center=centers[lo].clone().lerp(centers[hi],f);
      shadow.position.set(center.x,T.MathUtils.lerp(bounds[lo].min.y,bounds[hi].min.y,f)-.025,center.z);
      const footprint=Math.max(size.x*.66,size.y*.29,size.z*.65);
      shadow.scale.set(footprint*1.26,1,footprint*.95);
    }
    function clipping(){
      // Use actual shell bounds projected on the section normal. Endpoints fully restore or ghost all shells.
      let low=Infinity,high=-Infinity;
      for(const item of byId.values())if(item.spec.shell&&item.group.visible)for(const mesh of item.bodies){
        const b=mesh.geometry.boundingBox;
        for(const x of [b.min.x,b.max.x])for(const y of [b.min.y,b.max.y])for(const z of [b.min.z,b.max.z]){
          const dot=tmp.set(x,y,z).applyMatrix4(mesh.matrixWorld).dot(cutDir);low=Math.min(low,dot);high=Math.max(high,dot);
        }
      }
      if(!Number.isFinite(low))return;
      frontPlane.constant=T.MathUtils.lerp(high+.015,low-.015,cut);ghostPlane.constant=-frontPlane.constant;
    }
    function clipMaterial(mat,on){
      if(Boolean(mat.clippingPlanes?.length)===on)return;
      mat.clippingPlanes=on?[frontPlane]:null;mat.needsUpdate=true;
    }
    function opacity(mat,alpha){
      if(mat.transparent!==(alpha<1)){mat.transparent=alpha<1;mat.needsUpdate=true;}
      mat.opacity=alpha;mat.depthWrite=alpha===1;
    }
    function appearance(){
      const picked=emphasizeSelection&&labelsEnabled&&selection&&!focus?selection.item:null;
      contacts.show(!picked&&!focus);
      for(const item of byId.values())if(item.contactTag){
        item.contactTag.uniforms.fadeAlpha.value=item.alpha;clipMaterial(item.contactTag,Boolean(cut&&item.spec.shell));
      }
      for(const set of paintMaterials){
        const faded=Boolean(picked&&picked!==set.owner);
        const section=Boolean(cut&&set.shell&&picked!==set.owner);
        set.faded=faded;set.section=section;
        const alpha=set.owner.alpha;
        opacity(set.mat,alpha*(picked===set.owner?Math.max(set.base,.60):set.base*(faded?contextOpacity:1)));clipMaterial(set.mat,section);clipMaterial(set.crease,section);
        set.crease.opacity=alpha*(faded?contextOpacity*.46:.76);set.ghostCrease.opacity=alpha*(faded?contextOpacity*.19:.22);
        set.ghost.opacity=alpha*(.13-.067*cut)*(faded?contextOpacity:1);
        set.mat.emissive.set(picked===set.owner?pickHighlight:'#000000');
      }
      for(const {body,ghostEdges,set,shade} of lineSets){
        if(ghostEdges)ghostEdges.visible=set.section;
        if(shade)shade.visible=set.section;
        if(body.material!==set.mat){opacity(body.material,set.owner.alpha*(set.faded?contextOpacity:1));clipMaterial(body.material,set.section);}
        body.castShadow=set.base>=1&&body.userData.geometrySpec.shape!=='dial'&&!set.section&&!set.faded&&set.owner.alpha>0;
        if(body.castShadow&&set.owner.alpha<1){
          set.owner.shadowDepth??=revealShadow();set.owner.shadowDepth.uniforms.fadeAlpha.value=set.owner.alpha;
          body.customDepthMaterial=set.owner.shadowDepth;
        }else body.customDepthMaterial=undefined;
      }
    }
    function setCut(v) {
      cut=v;if(cut)clipping();appearance();
    }
    function setExplosion(value){
      if(initialized&&!focus){
        const direction=camera.position.clone().sub(controls.target).normalize();
        if(direction.dot(fitDirection)<.99999){
          const [lo,hi,u]=framingInterval();
          updateDistance(direction);
          lastFit=T.MathUtils.lerp(distances[lo],distances[hi],u);
        }
      }
      explode=value;pose(time,explode);ground();if(initialized)frame();if(cut)clipping();
    }
    function setExplosionTarget(value){
      if(!Number.isFinite(value)||value<0||value>1)throw RangeError('Use an exploded amount between zero and one');
      if(focus)leaveFocus();
      const now=performance.now();advanceClock(now);
      if(!continuousExplosion||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){spreadTarget=null;setExplosion(value);}
      else {if(spreadTarget===null)spreadStamp=now;spreadTarget=value;}
      changed();
    }
    function advanceSpread(now){
      if(spreadTarget===null)return;
      const dt=Math.max(0,Math.min(.04,(now-spreadStamp)*.001));spreadStamp=now;
      const difference=spreadTarget-explode;
      const change=Math.sign(difference)*Math.min(Math.abs(difference)*(1-Math.exp(-22*dt)),dt*1.65);
      if(Math.abs(difference)<.00005){const end=spreadTarget;spreadTarget=null;setExplosion(end);changed();}
      else setExplosion(explode+change);
    }
    function getState(){
      return {explode,explodeTarget:spreadTarget??explode,cutThrough:focus?focus.cut:cut,playing,speed,navigation,labels:labelsEnabled,emphasizeSelection,
        selected:selection?.item.spec.id||null,focused:Boolean(focus),phase:displayedPhase(),cycle:displayedTime(),
        inspectionHeld:inspectionHeld(),resumeCycle:time};
    }
    function changed(){emit('statechange',getState());}
    function labels(){
      const key=selection?.item.spec.instrument||selection?.body.userData.geometrySpec.instrument;
      selectedInstrument=labelsEnabled?(s.instruments||{})[key]:null;lastReading='';
      appearance();
    }
    function surfaceAnchor(item){
      const visible=item.bodies.filter(body=>body.parent.visible);
      const bodies=visible.length?visible:item.bodies;
      const box=new T.Box3(),delta=new T.Vector3();
      let body=bodies[0],largest=-1;
      for(const mesh of bodies){
        box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).getSize(delta);
        const area=delta.x*delta.y+delta.y*delta.z+delta.z*delta.x;
        if(area>largest){body=mesh;largest=area;}
      }
      const center=body.localToWorld(body.geometry.boundingBox.getCenter(new T.Vector3()));
      const probe=new T.Raycaster(camera.position,delta.copy(center).sub(camera.position).normalize());
      const hit=probe.intersectObject(body,false)[0];
      const point=hit?body.worldToLocal(hit.point):new T.Vector3().fromBufferAttribute(body.geometry.attributes.position,body.geometry.index?.getX(0)??0);
      return {item,body,point};
    }
    function choose(id,mesh,world){
      if(id && !byId.has(id))throw new RangeError('Unknown part '+id);
      const refocus=Boolean(focus);if(refocus)leaveFocus();
      if(!id)selection=null;
      else{
        const item=byId.get(id);
        selection=mesh&&world?{item,body:mesh,point:mesh.worldToLocal(world.clone())}:surfaceAnchor(item);
      }
      labels();if(refocus&&id)enterFocus();emit('selectionchange',selection?.item.spec||null);changed();
    }
    function focusBounds() {
      const bounds=new T.Box3();
      for(const mesh of focus.targets)if(mesh.parent.visible)bounds.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      if(bounds.isEmpty())for(const mesh of focus.targets)bounds.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      return bounds;
    }
    function enterFocus() {
      if(!selection||focus)return;
      spreadTarget=null;
      const item=selection.item,instrument=item.spec.instrument||selection.body.userData.geometrySpec.instrument;
      const companions=[...byId.values()].filter(o=>o===item||(instrument&&o.spec.instrument===instrument));
      const targets=companions.flatMap(o=>o.bodies);
      const face=targets.find(mesh=>mesh.userData.geometrySpec.shape==='dial');
      focus={ids:new Set(companions.map(o=>o.spec.id)),targets:face?[face]:targets,
             position:camera.position.clone(),target:controls.target.clone(),cut,near:camera.near,far:camera.far,
             min:controls.minDistance,max:controls.maxDistance};
      setCut(0);pose(time,0);shadow.visible=false;
      const bounds=focusBounds();bounds.getCenter(focusCenter);
      const direction=face?new T.Vector3(0,0,1).applyQuaternion(face.getWorldQuaternion(new T.Quaternion())):
        initialDirection.copy(camera.position).sub(controls.target).normalize();
      const size=bounds.getSize(new T.Vector3()),radius=Math.max(.01,size.length()*.5);
      let d=radius/(Math.sin(T.MathUtils.degToRad(camera.fov*.5))*Math.min(1,camera.aspect)) * 1.14;
      if(face)d=(Math.max(size.y,size.x/camera.aspect)*.70)/Math.tan(T.MathUtils.degToRad(camera.fov*.5));
      controls.target.copy(focusCenter);camera.position.copy(direction).multiplyScalar(d).add(focusCenter);
      controls.minDistance=d*.18;controls.maxDistance=d*7;camera.near=Math.max(.0005,d/500);camera.far=Math.max(25,d*30);
      camera.updateProjectionMatrix();controls.update();labels();changed();
    }
    function leaveFocus() {
      if(!focus)return;const old=focus;focus=null;
      controls.target.copy(old.target);camera.position.copy(old.position);controls.minDistance=old.min;controls.maxDistance=old.max;
      camera.near=old.near;camera.far=old.far;camera.updateProjectionMatrix();controls.update();
      pose(time,explode);setCut(old.cut);shadow.visible=true;labels();changed();
    }
    const ray=new T.Raycaster(),mouse=new T.Vector2();let down=null,dragged=false;
    listen('pointerdown',e=>{if(down){dragged=true;return;}down={x:e.clientX,y:e.clientY,id:e.pointerId};dragged=e.altKey||spaceHeld||e.ctrlKey||e.shiftKey||e.metaKey;});
    listen('pointermove',e=>{if(down&&Math.hypot(e.clientX-down.x,e.clientY-down.y)>5)dragged=true;});
    listen('pointercancel',()=>{down=null;dragged=true;});
    listen('pointerup',e=>{
      if(!down||e.pointerId!==down.id)return;down=null;
      if(dragged||!labelsEnabled||e.button!==0)return;
      const rect=canvas.getBoundingClientRect();mouse.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);
      ray.setFromCamera(mouse,camera);
      const hits=ray.intersectObjects(clickables,false).filter(h=>h.object.parent.visible&&h.object.userData.owner.group.visible);
      const intact=hits.filter(h=>!(h.object.material.clippingPlanes?.length&&frontPlane.distanceToPoint(h.point)<0));
      const hit=intact.find(h=>h.object.userData.owner===selection?.item)||intact[0]||hits[0];
      if(hit)choose(hit.object.userData.owner.spec.id,hit.object,hit.point);else choose('');
    });
    function anchor(){
      if(!selection||!labelsEnabled||focus)return;
      const p=selection.body.localToWorld(tmp.copy(selection.point)).project(camera);
      emit('anchor',{partId:selection.item.spec.id,x:(p.x+1)*vp.x/2,y:(1-p.y)*vp.y/2,width:vp.x,height:vp.y,
        visible:selection.body.parent.visible&&selection.item.group.visible&&p.z>=-1&&p.z<=1&&Math.abs(p.x)<=1&&Math.abs(p.y)<=1});
    }
    function reset(){
      advanceClock(performance.now());
      if(focus)leaveFocus();
      spreadTarget=null;controls.reset();setExplosion(0);setCut(0);choose(null);frame(true);changed();
    }
    function setLighting(settings={}){
      const params={exposure:[renderer,'toneMappingExposure'],environment:[scene,'environmentIntensity'],key:[key,'intensity'],fill:[fill,'intensity'],sky:[sky,'intensity']};
      for(const [name,v] of Object.entries(settings)){
        if(!params[name]||!Number.isFinite(v)||v<0)throw new RangeError('Invalid light setting '+name);
        const [obj,prop]=params[name];obj[prop]=v;
      }
    }
    function setTheme(theme={}){
      if('contextOpacity' in theme){
        const v=theme.contextOpacity;
        if(!Number.isFinite(v)||v<0||v>1)throw new RangeError('Context opacity must be 0 to 1.');
        contextOpacity=v;
      }
      for(const [key,color] of Object.entries(theme.palette||{})){
        if(!(key in colors))throw new RangeError('Unknown material '+key);
        hostColors[key]=color;
      }
      if(theme.highlight)pickHighlight=theme.highlight;
      if(theme.edges)contacts.inkColor.set(theme.edges);
      for(const m of paintMaterials){
        const shade=hostColors[m.materialKey]??m.tint??colors[m.materialKey];
        m.mat.color.set(shade);m.ghost.color.set(shade);
        if(theme.edges){m.crease.color.set(theme.edges);m.ghostCrease.color.set(theme.edges);}
      }
      if('background' in theme)renderer.setClearColor(theme.background||0x000000,theme.background==null?0:1);
      labels();
    }
    function setState(patch={}){
      if(!active)throw new Error('Viewer has been destroyed');
      for(const name of Object.keys(patch))if(!['explode','cutThrough','cycle','labels','playing','speed','navigation','emphasizeSelection'].includes(name))throw new RangeError('Unknown inspection setting '+name);
      for(const k of ['explode','cutThrough','cycle'])if(k in patch&&(!Number.isFinite(patch[k])||patch[k]<0||(k!=='cycle'&&patch[k]>1)))throw new RangeError(k+' is outside its range');
      for(const k of ['labels','playing','emphasizeSelection'])if(k in patch&&typeof patch[k]!=='boolean')throw new TypeError(k+' must be boolean');
      if('speed' in patch&&(!Number.isFinite(patch.speed)||patch.speed<.25||patch.speed>4))throw new RangeError('Speed must be 0.25 to 4.');
      if('navigation' in patch&&!['pan','orbit'].includes(patch.navigation))throw new RangeError('Choose pan or orbit.');
      if('cycle' in patch||'playing' in patch||'speed' in patch||'explode' in patch)advanceClock(performance.now());
      if(focus&&('explode' in patch||'cutThrough' in patch||patch.labels===false))leaveFocus();
      if('cycle' in patch){time=patch.cycle;pose(time,focus?0:explode);}
      if('explode' in patch){spreadTarget=null;setExplosion(patch.explode);}
      if('cutThrough' in patch)setCut(patch.cutThrough);
      if('labels' in patch)labelsEnabled=patch.labels;
      if('emphasizeSelection' in patch)emphasizeSelection=patch.emphasizeSelection;
      if('labels' in patch||'emphasizeSelection' in patch)labels();
      if('speed' in patch)speed=patch.speed;
      if('navigation' in patch){navigation=patch.navigation;navigationMode();}
      if('playing' in patch){
        if(patch.playing&&s.playback==='once'&&time>=1&&!('cycle' in patch))time=0;
        playing=patch.playing;
      }
      changed();
    }
    // Frame an assembly or a local landmark while keeping the surrounding parts visible.
    function frameRegion({direction,part,at=[0,0,0],radius}){
      if(!Array.isArray(direction)||direction.length!==3||!direction.every(Number.isFinite)||
         !Array.isArray(at)||at.length!==3||!at.every(Number.isFinite))throw TypeError('Expected a camera direction and local point');
      const dir=new T.Vector3(...direction);
      if(dir.lengthSq()<1e-8||Math.hypot(dir.x,dir.z)<1e-6)throw RangeError('Choose a nonvertical viewing direction');
      if(part&&!byId.has(part))throw RangeError('Unknown part '+part);
      if(radius!==undefined&&!(Number.isFinite(radius)&&radius>0))throw RangeError('Expected a positive framing radius');
      if(focus)leaveFocus();
      dir.normalize();
      const [lo,hi,f]=framingInterval();
      const target=part?byId.get(part).group.localToWorld(new T.Vector3(...at)):centers[lo].clone().lerp(centers[hi],f);
      const horizontal=new T.Vector3().crossVectors(new T.Vector3(0,1,0),dir).normalize();
      const vertical=new T.Vector3().crossVectors(dir,horizontal);
      const tan=Math.tan(T.MathUtils.degToRad(camera.fov*.5));
      const fit=e=>samples[e].reduce((d,p)=>{
        const delta=p.clone().sub(centers[e]);
        return Math.max(d,delta.dot(dir)+Math.max(Math.abs(delta.dot(vertical))/(.88*tan),Math.abs(delta.dot(horizontal))/(.91*tan*camera.aspect)));
      },0);
      const d=radius===undefined?T.MathUtils.lerp(fit(lo),fit(hi),f):radius/(tan*Math.min(1,camera.aspect));
      controls.target.copy(target);camera.position.copy(dir).multiplyScalar(d).add(target);
      controls.minDistance=Math.max(.001,d*.12);controls.maxDistance=Math.max(lastFit*4,d*4);
      camera.near=Math.max(.001,d/900);camera.far=Math.max(d*24,maxSize*8);camera.updateProjectionMatrix();controls.update();
    }
    function resize() {
      const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
      const wasFocused=Boolean(focus);if(wasFocused)leaveFocus();
      vp.set(w,h);camera.aspect=w/h;renderer.setSize(w,h,false);contacts.resize();updateDistance();frame();ground();
      if(wasFocused)enterFocus();
    }
    const observer=new ResizeObserver(resize);resize();controls.saveState();observer.observe(canvas);
    let lastStageLabel;
    function draw(now){
      advanceClock(now);
      advanceSpread(now);
      pose(time,focus?0:explode);if(cut)clipping();
      if(focus){
        const center=focusBounds().getCenter(new T.Vector3());tmp.copy(center).sub(focusCenter);camera.position.add(tmp);controls.target.add(tmp);focusCenter.copy(center);
      }
      if(selectedInstrument){
        const value=AssemblyMotion.reading(selectedInstrument,AssemblyMotion.sceneTime(s,displayedTime()));
        const formatted=AssemblyDial.formatReading(selectedInstrument,value);
        const mark=value.toFixed(Math.max(2,AssemblyDial.decimals(selectedInstrument)));
        if(mark!==lastReading){emit('readingchange',{value,formatted,unit:selectedInstrument.unit,instrument:selectedInstrument});lastReading=mark;}
      }
      const i=displayedPhase();
      const label=inspectionHeld()?(reveals.some(step=>explode>step.start&&explode<step.end)?'Inspection reveal':'Exploded view'):s.stages[i];
      if(i!==phaseIndex||label!==lastStageLabel){phaseIndex=i;lastStageLabel=label;emit('phasechange',{index:i,label});}
      controls.update();camera.updateMatrixWorld();anchor();contacts.update(displayedTime(),focus?0:explode);renderer.render(scene,camera);
      if(active)raf=requestAnimationFrame(draw);
    }
    function destroy(){
      if(!active)return;active=false;cancelAnimationFrame(raf);observer.disconnect();lifetime.abort();controls.dispose();
      if(!hadTabIndex)canvas.removeAttribute('tabindex');
      const geometries=new Set(),materials=new Set(),textures=new Set();
      scene.traverse(node=>{if(node.geometry)geometries.add(node.geometry);if(node.material)materials.add(node.material);});
      for(const item of byId.values())if(item.shadowDepth)materials.add(item.shadowDepth);
      for(const entry of paintMaterials)for(const value of Object.values(entry))if(value?.isMaterial)materials.add(value);
      for(const mat of materials){if(mat.map)textures.add(mat.map);mat.dispose();}
      for(const resource of [...geometries,...textures])resource.dispose();
      contacts.dispose();key.shadow.dispose();environment.dispose();renderer.dispose();emit('destroy',null);
    }
    function getReadings(){
      return Object.fromEntries(Object.entries(s.instruments||{}).map(([id,dial])=>{
        const value=AssemblyMotion.reading(dial,AssemblyMotion.sceneTime(s,displayedTime()));
        return [id,{value,formatted:AssemblyDial.formatReading(dial,value),unit:dial.unit}];
      }));
    }
    const controller={getState,getReadings,setState,setExplosionTarget,frameRegion,setTheme,setLighting,getStyle:toon.get,setStyle(preset){toon.set(preset);emit('stylechange',toon.get());},reset,destroy,selectPart:id=>choose(id),
      focusPart(id){if(id && id!==selection?.item.spec.id)choose(id);if(!selection)return;if(!labelsEnabled)setState({labels:true});enterFocus();},
      backToAssembly:leaveFocus,
      on(type,callback){const handler=e=>callback(e.detail);events.addEventListener(type,handler);return ()=>events.removeEventListener(type,handler);}
    };
    setLighting({exposure:.93,...s.view.lighting,...options.lighting});
    const {palette:scenePalette,...sceneTheme}=s.view.theme||{};
    setTheme(sceneTheme);setTheme(options.theme||{});
    setState({playing:true,...s.view.initialState,...options.initialState});
    raf=requestAnimationFrame(now=>{draw(now);emit('ready',getState());});
    return controller;
  }
  async function loadScene(element){
    const src=element.dataset.src;
    if(src&&/^https?:$/.test(location.protocol)){
      let response;
      try{response=await fetch(new URL(src,document.baseURI));}catch{/* An offline copy can use its snapshot. */}
      if(response?.ok){
        const data=await response.json();
        if(data.format!=='asset3d.scene'||data.version!==1)throw Error('Unsupported scene in '+src);
        return data;
      }
      if(response&&response.status!==404&&response.status!==410)throw Error('Could not load '+src+' (HTTP '+response.status+')');
    }
    return JSON.parse(element.textContent);
  }
  return Object.freeze({version:1,mount,loadScene,attachMarker:AssemblyMarker.attach,attachLeader:AssemblyMarker.attach,drawDial:AssemblyDial.draw,defaultStyle:AssemblyToon.defaults,styleControls:AssemblyToon.controls});
})();
globalThis.Asset3D=Asset3D;
