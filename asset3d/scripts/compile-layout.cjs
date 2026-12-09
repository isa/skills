const fs=require('node:fs');
const path=require('node:path');
const evaluate=require('./evaluate-program.cjs');
const T=require('../assets/vendor.js');
const M=require('../assets/motion.js');

function inspectRest(layout, inspection){
  const failures=[];
  const parts=new Map(layout.parts.map(part=>[part.id,part]));
  const vector=value=>Array.isArray(value)&&value.length===3&&value.every(Number.isFinite);
  const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
  for(const part of parts.values()){
    if(!vector(part.at)||part.at.some(v=>Math.abs(v)>24))
      failures.push(part.id+' world pivot '+JSON.stringify(part.at)+' is outside the supported scene. Convert each source length once, including inclined spans.');
  }
  const point=ref=>{
    const part=parts.get(ref?.part);
    if(!part||!vector(part.at))return;
    const d=ref.at||[0,0,0];
    if(vector(d))return part.at.map((x,i)=>x+d[i]);
  };
  // A driven object may already have an offset or rotation at phase zero.
  // Replicate the native parent-local transforms before checking source readings.
  let posePoint=point;
  if(layout.parts.some(p=>p.motion||p.parent)){
    const verified=new Set();
    function visit(p,trail=new Set()){
      if(verified.has(p.id))return;
      if(trail.has(p.id))throw Error('Cyclic layout parent at '+p.id);
      trail.add(p.id);
      if(p.parent){
        if(!parts.has(p.parent))throw Error('Unknown parent '+p.parent);
        visit(parts.get(p.parent),trail);
      }
      verified.add(p.id);
    }
    for(const p of layout.parts)visit(p);
    for(const p of layout.parts){
      const move=p.motion;
      if(move?.kind==='drive'&&!layout.drives?.[move.channel]?.samples)
        throw Error(p.id+' refers to missing drive samples for '+move.channel+'. Register the channel in the shared out.drives.');
      if(move?.kind==='dialNeedle'&&!layout.instruments?.[move.instrument]?.samples)
        throw Error(p.id+' refers to missing instrument samples for '+move.instrument);
    }
    const specs=layout.parts.map(p=>({...p,at:p.parent?p.at.map((v,i)=>v-parts.get(p.parent).at[i]):p.at}));
    const rig=M.rig({...layout,parts:specs});
    rig.tick(0);
    posePoint=ref=>{
      const frame=rig.frames.get(ref?.part);
      if(frame)return frame.localToWorld(new T.Vector3(...(ref.at||[0,0,0]))).toArray();
    };
  }
  const scalar=ref=>{
    if(ref?.between){
      const [a,b]=ref.between.map(posePoint);
      if(a&&b)return dist(a,b);
    }
    if(!ref)return;
    const value=posePoint(ref);
    if(value&&['x','y','z'].includes(ref.axis))return value['xyz'.indexOf(ref.axis)];
    const channel=ref.instrument?layout.instruments?.[ref.instrument]:layout.drives?.[ref.drive];
    if(channel?.samples?.[0]?.[0]===0)return channel.samples[0][1];
  };
  if(!Number.isFinite(layout.period)||layout.period<1||layout.period>30)failures.push('Choose a 1–30 second display cycle');
  if(!['once','loop'].includes(layout.playback))failures.push('Choose once or loop for playback');
  if(!Array.isArray(layout.stages)||layout.stages.length<1||layout.stages.length>6||layout.stages.some(s=>typeof s!=='string'||s.length<2||s.length>65))
    failures.push('Use 1–6 readable stage names, each 2–65 characters');
  if(layout.steps!==undefined){
    const fraction=n=>Number.isFinite(n)&&n>=0&&n<=1;
    const readable=(s,min,max)=>typeof s==='string'&&s.trim().length>=min&&s.trim().length<=max;
    if(!Array.isArray(layout.steps)||layout.steps.length<1||layout.steps.length>12)failures.push('Use 1–12 guided steps');
    else for(const [i,step] of layout.steps.entries()){
      const name='Guided step '+(i+1);
      if(!readable(step?.title,2,100)||!readable(step?.description,12,600))
        failures.push(name+' requires a title of 2–100 characters and a description of 12–600 characters');
      if(!fraction(step?.phase))failures.push(name+' phase must be a number from 0 to 1');
      if(step?.cutThrough!==undefined&&!fraction(step.cutThrough))failures.push(name+' cutThrough must be a number from 0 to 1; use focus for a part ID');
      if(step?.focus!=null&&step.focus!==''&&!parts.has(step.focus))failures.push(name+' focus must be a registered part ID');
    }
  }
  const nativeKinds=['joint','slider','gearMesh','path','valveTiming','bore','axialGap'];
  for(const c of layout.checks){
    if(!nativeKinds.includes(c.kind))failures.push('Unsupported native check '+c.kind+'. Source spans and readings belong to the separate inspection plan.');
    if(c.kind!=='joint')continue;
    const pa=point({part:c.a,at:c.pa}),pb=point({part:c.b,at:c.pb});
    if(!pa||!pb){failures.push('Joint needs two registered parts and finite local coordinates: '+c.a+' / '+c.b);continue;}
    const gap=dist(pa,pb);
    if(gap>.035)failures.push('Joint '+c.a+' ↔ '+c.b+' has a rest gap '+gap.toFixed(4)+'. Use joint(a,b,worldContact) after registering both parts.');
  }
  for(const t of inspection?.tests||[]){
    if(t.phases&&!t.phases.includes(0))continue;
    for(const ref of [t.a,t.b].filter(Boolean)){
      if(ref.instrument&&!layout.instruments?.[ref.instrument])failures.push(t.id+' reads missing instrument '+ref.instrument);
      if(ref.drive&&!layout.drives?.[ref.drive])failures.push(t.id+' reads missing drive '+ref.drive);
    }
    const a=scalar(t.a),b=scalar(t.b);
    let value;
    if(t.kind==='span'&&t.a?.between&&(!t.b||t.b.between)&&a!==undefined)value=a/(t.b?b:1);
    if(t.kind==='distance'){
      const pa=posePoint(t.a),pb=posePoint(t.b);
      if(pa&&pb)value=dist(pa,pb);
    }
    if(t.kind==='reading')value=a;
    if(t.kind==='relation'&&a!==undefined&&b!==undefined){
      if(t.op==='difference')value=a-b;
      if(t.op==='product')value=a*b;
      if(t.op==='ratio')value=a/b;
    }
    if(value!==undefined&&(!Number.isFinite(value)||value<t.range[0]-1e-6||value>t.range[1]+1e-6)){
      const ends=[t.a,t.b].filter(Boolean).flatMap(ref=>ref.between||[ref]);
      const frames=ends.map(ref=>parts.get(ref.part)).filter(Boolean).map(p=>({
        id:p.id,at:p.at,parent:p.parent,initial:p.motion?.kind==='keyframes'?p.motion.frames[0]:p.motion
      }));
      failures.push(t.id+' at the rest datum measures '+value+'; the frozen range is '+t.range.join(' to ')+'. Registered parts: '+JSON.stringify(frames));
    }
  }
  const badFinishes=Object.entries(layout.finishes||{}).filter(([,v])=>!v||Object.keys(v).some(k=>!['roughness','metalness','pattern'].includes(k))||
    ['roughness','metalness'].some(k=>k in v&&(!Number.isFinite(v[k])||v[k]<0||v[k]>1))||
    ('pattern' in v&&!['plain','wood','brushed'].includes(v.pattern)));
  if(badFinishes.length)failures.push('out.finishes accepts roughness and metalness from 0 to 1, and pattern plain, wood or brushed. Model physical tread as geometry. Put color on a mesh or in the semantic palette. Invalid finishes: '+badFinishes.map(([k])=>k).join(', '));
  if(layout.tracks&&(typeof layout.tracks!=='object'||Array.isArray(layout.tracks)))failures.push('out.tracks requires a map keyed by track ID. The group helper rollerCircuit creates a fully occupied chain including links and wrap arcs.');
  const explicit=id=>{
    for(let p=parts.get(id);p;p=parts.get(p.parent))if(p.motion)return true;
    return false;
  };
  const complete=ref=>ref&&(ref.instrument?!!layout.instruments?.[ref.instrument]:ref.drive?!!layout.drives?.[ref.drive]:ref.between?ref.between.every(complete):explicit(ref.part));
  const witnessed=(inspection?.tests||[]).filter(t=>t.kind==='turns'?explicit(t.part):complete(t.a)&&(!t.b||complete(t.b)));
  if((layout.motionSolved===true||witnessed.length)&&!failures.length){
    const specs=layout.parts.map(p=>({...p,pieces:[],at:p.parent?p.at.map((v,i)=>v-parts.get(p.parent).at[i]):p.at}));
    const scene={...layout,parts:specs};
    const tests=require('./measure.cjs')(scene,layout.motionSolved===true?inspection:{tests:witnessed},{kinematicsOnly:true});
    for(const t of tests)if(!t.pass)failures.push(t.id+' failed over the operating cycle: '+JSON.stringify(t.firstFailure||t.error));
    const constraints=scene.checks.filter(c=>['joint','slider','axialGap'].includes(c.kind));
    if(layout.motionSolved===true&&constraints.length)try{
      require('../assets/check.cjs').verify({...scene,checks:constraints});
    }catch(e){failures.push(e.message);}
  }
  if(failures.length)throw Error(failures.slice(0,12).join(' | '));
}
async function run(){
  const {inputs,code}=JSON.parse(fs.readFileSync(0,'utf8'));
  if(typeof code!=='string'||code.length>120000)throw Error('Expected a bounded JavaScript layout program');
  const api=fs.readFileSync(path.join(__dirname,'layout-cad.js'),'utf8');
  // Record only the top-level evidence fields actually used by the author's calculations.
  const preamble=`const raw=${JSON.stringify(inputs)},used={source:new Set(),inspection:new Set()};
    function watch(name){const original=raw[name]||{};return new Proxy(original,{
      get(t,k){if(typeof k==='string')used[name].add(k);return t[k];},
      has(t,k){if(typeof k==='string')used[name].add(k);return k in t;},
      ownKeys(t){for(const k of Object.keys(t))used[name].add(k);return Reflect.ownKeys(t);}
    });}
    const inputs={unitScale:raw.unitScale,source:watch('source'),inspection:watch('inspection')};`;
  const merge=`if(returned!==undefined&&returned!==out){
    if(!returned||typeof returned!=='object'||Array.isArray(returned))throw Error('A returned layout must be a record of layout fields');
    for(const [k,v] of Object.entries(returned)){
      if(!['unitScale','parts','groups','landmarks','dimensions','checks','tracks','drives','instruments','stages','steps','period','playback','finishes','palette','motionSolved'].includes(k))
        throw Error('Unknown returned layout field '+k);
      if(k==='checks'&&Array.isArray(v)&&out.checks.length){
        for(const c of v)if(!out.checks.some(original=>JSON.stringify(original)===JSON.stringify(c)))out.checks.push(c);
        continue;
      }
      if(['parts','groups','landmarks','dimensions'].includes(k)&&Object.keys(out[k]||{}).length){
        if(!Object.keys(v||{}).length)continue;
        if(JSON.stringify(out[k])!==JSON.stringify(v))throw Error('The returned '+k+' conflicts with the registered '+k+'. Choose one specification.');
      }
      out[k]=v;
    }
  }`;
  const src='(function(){"use strict";'+preamble+'\n'+api+'\nconst returned=(function(){\n'+code+'\n})();'+merge+'return JSON.stringify({layout:out,source:[...used.source],inspection:[...used.inspection]});})()';
  const evaluated=await evaluate(src,'layout.js'),layout=evaluated.layout;
  for(const p of layout.parts)for(const k of ['motion','parent','instrument'])if(p[k]===null)delete p[k];
  if(!process.argv.includes('--inspect-draft'))inspectRest(layout,inputs.inspection);
  if(process.argv.includes('--capture-inputs')){
    const retained={unitScale:inputs.unitScale};
    for(const key of ['source','inspection'])
      retained[key]=Object.fromEntries(evaluated[key].filter(k=>Object.hasOwn(inputs[key]||{},k)).map(k=>[k,inputs[key][k]]));
    process.stdout.write(JSON.stringify(retained));
  }else process.stdout.write(JSON.stringify(layout));
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
