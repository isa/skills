/* One adjustable cel-lighting pass per viewer, after the underlying material response. */
const AssemblyToon = (() => {
  const fields=Object.entries(AssemblyToonSchema);
  function defaults(){
    return {format:'asset3d.toon',version:1,...Object.fromEntries(fields.map(([k,s])=>[k,s.default]))};
  }
  function read(input){
    if(input?.format!=='asset3d.toon'||input.version!==1)throw new TypeError('Choose an Asset3D toon preset, version 1.');
    const result=defaults();
    for(const k of Object.keys(input))if(!(Object.hasOwn(result,k)))throw new TypeError('Unknown preset field '+k);
    for(const [key,field] of fields){
      const v=input[key];
      if(!Number.isFinite(v)||v<field.min||v>field.max||(field.step===1&&!Number.isInteger(v)))
        throw new RangeError(field.label+' must be '+field.min+' to '+field.max+(field.step===1?' in whole steps.':'.'));
      result[key]=v;
    }
    return result;
  }
  function layer(initial){
    let settings=read(initial);
    const names={strength:'a3Mix',bands:'a3Bands',softness:'a3Soft',shadowLift:'a3Lift'};
    const uniforms=Object.fromEntries(fields.map(([key])=>[names[key],{value:settings[key]}]));
    function attach(mat,pattern){
      mat.customProgramCacheKey=()=>'atlas-cel-light-2-'+pattern;
      mat.onBeforeCompile=shader=>{
        Object.assign(shader.uniforms,uniforms);
        if(pattern!=='plain'){
          shader.vertexShader='varying vec3 a3Surface;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\na3Surface=position;');
          shader.fragmentShader='varying vec3 a3Surface;\n'+shader.fragmentShader;
          if(pattern==='wood'){
            shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\nfloat grain=sin(135.*a3Surface.x+7.*sin(11.*a3Surface.z+2.*a3Surface.y)); diffuseColor.rgb*=1.+.075*grain;');
          }else if(pattern==='brushed'){
            shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\nfloat brushPos=320.*a3Surface.y; float brush=sin(brushPos+1.2*sin(80.*a3Surface.y)); roughnessFactor=clamp(roughnessFactor+.04*brush*(1.-smoothstep(.4,2.6,fwidth(brushPos))),.05,1.);');
          }
        }
        shader.fragmentShader=shader.fragmentShader
          .replace('#include <lights_physical_pars_fragment>', `
            #include <lights_physical_pars_fragment>
            uniform float a3Mix, a3Bands, a3Soft, a3Lift;
            const vec3 atlasLuma=vec3(.2126,.7152,.0722);
            float atlasDirect;
            // Collect the same incident light used by the physical shader, after shadowing.
            void atlasDirectPhysical(const in IncidentLight light, const in vec3 pos, const in vec3 n,
                const in vec3 eye, const in vec3 coat, const in PhysicalMaterial surface, inout ReflectedLight result){
              atlasDirect+=dot(light.color,atlasLuma)*max(dot(n,light.direction),0.);
              RE_Direct_Physical(light,pos,n,eye,coat,surface,result);
            }
            #undef RE_Direct
            #define RE_Direct atlasDirectPhysical
            float atlasBand(float signal){
              float steps=a3Bands-1.;
              float scaled=clamp(signal,0.,1.)*steps;
              float feather=clamp(.5*fwidth(scaled)+.40*a3Soft*a3Soft,.003,.49);
              float discrete=(floor(scaled)+smoothstep(.5-feather,.5+feather,fract(scaled)))/steps;
              return mix(discrete,signal,.68*a3Soft);
            }
          `)
          .replace('#include <lights_fragment_begin>','atlasDirect=0.;\n#include <lights_fragment_begin>')
          .replace('#include <opaque_fragment>', `
            vec3 atlasStudio=vec3(0.);
            #if NUM_DIR_LIGHTS > 0
              for(int i=0;i<NUM_DIR_LIGHTS;i++){atlasStudio+=directionalLights[i].color;}
            #endif
            float keyPower=dot(atlasStudio,atlasLuma);
            float incidence=clamp(atlasDirect/max(.84*keyPower,.001),0.,1.);
            float wrapped=mix(incidence,sqrt(incidence),.72*a3Soft);
            float band=atlasBand(wrapped);
            float floorLight=mix(.018,.72,clamp(a3Lift/.4,0.,1.));
            float tone=mix(floorLight,1.22,pow(band,1.36));
            float indirect=dot(reflectedLight.indirectDiffuse,atlasLuma)/max(dot(material.diffuseContribution,atlasLuma),.0001);
            vec3 body=diffuseColor.rgb*(1.-.65*metalnessFactor)*(.52*atlasStudio+.40*indirect)*tone;
            // Shape actual reflections into highlight bands, retaining their hue and roughness pattern.
            float specularY=dot(totalSpecular,atlasLuma);
            float specReference=mix(.10,max(.075,dot(diffuseColor.rgb,atlasLuma)*.5),metalnessFactor);
            float highlight=atlasBand(specularY/(specularY+specReference));
            vec3 reflection=totalSpecular*mix(.12,1.30,highlight);
            outgoingLight=mix(outgoingLight,body+reflection+totalEmissiveRadiance,a3Mix);
            #include <opaque_fragment>
          `);
      };
    }
    return {attach,get:()=>({...settings}),set(next){
      settings=read(next);for(const [key] of fields)uniforms[names[key]].value=settings[key];
    }};
  }
  return {defaults,read,layer,controls:()=>fields.map(([key,s])=>({key,...s}))};
})();
