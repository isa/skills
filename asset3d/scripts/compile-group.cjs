const fs=require('node:fs');
const path=require('node:path');
const evaluate=require('./evaluate-program.cjs');
const T=require('../assets/vendor.js'), M=require('../assets/motion.js'), G=require('../assets/geometry.js');

function mergeStatic(pieces){
  const output=[];
  const groups=new Map();
  for(const p of pieces){
    if(p.motion || p.shape==='dial' || p.shape==='batch')throw Error('Batch only static geometry of the same physical part');
    const finish={mat:p.mat,...(p.color?{color:p.color}:{}),...(p.finish?{finish:p.finish}:{})};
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
  const {layout,group,code}=JSON.parse(fs.readFileSync(0,'utf8'));
  if(typeof code!=='string'||code.length>120000)throw Error('Expected a bounded JavaScript geometry program');
  const api=fs.readFileSync(path.join(__dirname,'cad.js'),'utf8');
  const src='(function(){"use strict";\nconst layout='+JSON.stringify(layout)+';const group='+JSON.stringify(group)+';\n'+api+'\n(function(){\n'+code+'\n})();\nreturn JSON.stringify(result);})()';
  const out=await evaluate(src,'geometry.js');
    for(const [id,pieces] of Object.entries(out.pieces))
      out.pieces[id]=pieces.flatMap(p=>p.shape==='batch'?mergeStatic(p.pieces):[p]);
    process.stdout.write(JSON.stringify(out));
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
