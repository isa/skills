const fs=require('node:fs');
const path=require('node:path');
const evaluate=require('./evaluate-program.cjs');
const T=require('../assets/vendor.js'), M=require('../assets/motion.js'), G=require('../assets/geometry.js');

function mergeStatic(pieces){
  const output=[];
  const groups=new Map();
  for(const p of pieces){
    if(p.motion || p.shape==='dial' || p.shape==='batch')throw Error('Batch only static geometry of the same physical part');
    const finish={mat:p.mat,...(p.color?{color:p.color}:{}),...(p.finish?{finish:p.finish}:{}),
      ...(p.opacity!==undefined?{opacity:p.opacity}:{})};
    const key=JSON.stringify(finish);
    if(!groups.has(key))groups.set(key,{finish,vertices:[],faces:[]});
    const g=groups.get(key),geo=G.geometry(p),node=new T.Object3D();
    M.actuator(node,p);node.updateMatrix();
    const pos=geo.attributes.position,idx=geo.index;
    const indices=idx?idx.count:pos.count;
    if(g.vertices.length+pos.count>49000 || g.faces.length+indices/3>98000){
      if(g.faces.length)output.push({shape:'mesh',...g.finish,vertices:g.vertices,faces:g.faces});
      g.faces=[];g.vertices=[];
    }
    const base=g.vertices.length,v=new T.Vector3();
    for(let i=0;i<pos.count;i++)g.vertices.push(v.fromBufferAttribute(pos,i).applyMatrix4(node.matrix).toArray().map(n=>Number(n.toFixed(7))));
    for(let i=0;i<indices;i+=3)g.faces.push([0,1,2].map(j=>base+(idx?idx.getX(i+j):i+j)));
    geo.dispose();
  }
  for(const g of groups.values())if(g.faces.length)output.push({shape:'mesh',...g.finish,vertices:g.vertices,faces:g.faces});
  return output;
}
async function run(){
  const {layout,group,code,inspection,constructionVersion=2}=JSON.parse(fs.readFileSync(0,'utf8'));
  if(![1,2].includes(constructionVersion))throw Error('Unsupported construction API');
  if(typeof code!=='string'||code.length>120000)throw Error('Expected a bounded JavaScript geometry program');
  const api=fs.readFileSync(path.join(__dirname,'cad.js'),'utf8');
  const src='(function(){"use strict";\nconst layout='+JSON.stringify(layout)+';const group='+JSON.stringify(group)+';const constructionVersion='+constructionVersion+';\n'+api+'\n(function(){\n'+code+'\n})();\nreturn JSON.stringify(result);})()';
  const out=await evaluate(src,'geometry.js');
    for(const [id,pieces] of Object.entries(out.pieces))
      out.pieces[id]=pieces.flatMap(p=>p.shape==='batch'?(process.argv.includes('--inspect-features')?p.pieces:mergeStatic(p.pieces)):[p]);
    if(inspection){
      const registered=new Map(layout.parts.map(p=>[p.id,p]));
      const owned=ref=>{
        if(!ref)return true;
        if(ref.between)return ref.between.every(owned);
        if(ref.parts)return ref.parts.every(id=>owned({part:id}));
        if(!ref.part||ref.assembly||ref.instrument||ref.drive)return false;
        for(let p=registered.get(ref.part);p;p=registered.get(p.parent)){
          if(p.group!==group)return false;
          if(!p.parent)return true;
        }
        return false;
      };
      const kinds=['span','section-span','seat','clearance','distance'];
      const tests=(inspection.tests||[]).filter(t=>kinds.includes(t.kind)&&owned(t.a)&&owned(t.b));
      const proportions=(inspection.proportions||[]).filter(t=>owned(t.a)&&owned(t.b));
      if(tests.length||proportions.length){
        const parts=layout.parts.map(p=>({...p,at:p.parent?p.at.map((v,i)=>v-registered.get(p.parent).at[i]):p.at,
          pieces:out.pieces[p.id]||[],motion:out.motions[p.id]||p.motion}));
        const scene={...layout,parts,tracks:{...layout.tracks,...out.tracks}};
        const checks=require('./measure.cjs')(scene,{tests,proportions},{partial:true});
        const failed=checks.filter(t=>!t.pass);
        if(failed.length)throw Error('Source dimensions on actual '+group+' surfaces: '+JSON.stringify(failed).slice(0,1600));
      }
    }
    process.stdout.write(JSON.stringify(out));
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
