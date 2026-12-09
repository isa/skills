import path from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {withBrowser} from './browser.mjs';

const [sceneFile,runtime,destination]=process.argv.slice(2);
const scene=JSON.parse(await readFile(sceneFile,'utf8')), plan=scene.inspection;
await mkdir(destination,{recursive:true});
const data=JSON.stringify(scene).replace(/</g,'\\u003c');
const boot=(await readFile(runtime,'utf8')).replace(/<\/script/gi,'<\\/script');
const file=path.join(destination,'capture.html');
await writeFile(file,`<!doctype html><meta charset=utf-8><style>*{margin:0}body{background:#eeeade}canvas{width:100vw;height:calc(100vh - 47px);display:block}aside{height:47px;box-sizing:border-box;padding:4px 12px;background:#faf8f1;color:#252a28;font:15px/19px system-ui,sans-serif}</style><canvas id="v"></canvas><aside id="caption"></aside><script>${boot}</script><script>window.model=${data};window.view=Asset3D.mount(v,model,{initialState:{playing:false,labels:false,cycle:0,explode:0,cutThrough:0}});</script>`);
const heading=plan.direction||scene.view.cameraDirection||[.4,.22,1];
const angle=Math.atan2(heading[0],heading[2]), side=(a,y)=>[Math.sin(angle+a),y,Math.cos(angle+a)];
const built=[
  ['assembled',heading,0,0,0],['reverse',side(Math.PI+.25,.23),0,0,0],['end',side(Math.PI/2,.16),0,0,0],
  ['phase-a',heading,plan.phases[0],0,0],['phase-b',heading,plan.phases[1],0,0],
  ['section',heading,plan.phases[1],.72,0],['exploded-14',heading,plan.phases[1],0,.14],['exploded-25',heading,plan.phases[1],0,.25],
  ['exploded-mid',heading,plan.phases[1],0,.5],['exploded-69',heading,plan.phases[1],0,.69],['exploded',heading,plan.phases[1],0,1],
];
const shots=built.map(([id,direction,cycle,cutThrough,explode])=>({id,direction,cycle,cutThrough,explode}));
for(const d of plan.details||[])shots.push({...d,direction:d.direction||heading,cycle:d.phase||0,cutThrough:d.cut||0,explode:0});
await withBrowser(async({send,evaluate,errors,requests})=>{
  await send('Emulation.setDeviceMetricsOverride',{width:840,height:590,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:pathToFileURL(path.resolve(file)).href});
  try{
    await evaluate("new Promise((res,rej)=>{let n=0;function poll(){if(window.view)res();else if(++n>500)rej(Error('No review canvas'));else setTimeout(poll,50)}poll()})");
  }catch(error){throw Error([...errors,error.message].join('\n'));}
  const thumbs=[];
  for(const shot of shots){
    await evaluate(`(async()=>{const s=${JSON.stringify(shot)};view.setState({playing:false,cycle:s.cycle,cutThrough:s.cutThrough,explode:s.explode});view.frameRegion(s);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))));})()`);
    const readings=await evaluate(`(()=>{const st=view.getState();const stage=st.inspectionHeld?'Exploded view · '+Math.round(st.explode*100)+'%':model.stages[st.phase]||'';const readings=view.getReadings();const text=Object.entries(readings).map(([id,r])=>id+' '+r.formatted+' '+r.unit).join(' · ');document.getElementById('caption').innerText=stage+(text?'\\nViewer readout · '+text:'');return {stage,readings};})()`);
    Object.assign(shot,readings);
    const {data:encoded}=await send('Page.captureScreenshot',{format:'jpeg',quality:88,fromSurface:true});
    await writeFile(path.join(destination,shot.id+'.jpg'),Buffer.from(encoded,'base64'));
    thumbs.push({id:shot.id,src:'data:image/jpeg;base64,'+encoded});
  }
  const sheet=await evaluate(`(async()=>{const items=${JSON.stringify(thumbs)},w=430,h=302;const a=document.createElement('canvas');a.width=3*w;a.height=Math.ceil(items.length/3)*(h+26);const ctx=a.getContext('2d');ctx.fillStyle='#f8f6ed';ctx.fillRect(0,0,a.width,a.height);ctx.font='bold 16px sans-serif';for(const [i,p] of items.entries()){const im=new Image();im.src=p.src;await im.decode();const x=(i%3)*w,y=Math.floor(i/3)*(h+26);ctx.drawImage(im,x,y,w,h);ctx.fillStyle='#262a29';ctx.fillText(p.id,x+8,y+h+18);}view.destroy();return a.toDataURL('image/jpeg',.88).split(',')[1];})()`);
  if(errors.length||requests.length)throw Error([...errors,...requests].join('\n'));
  await writeFile(path.join(destination,'views.jpg'),Buffer.from(sheet,'base64'));
  await writeFile(path.join(destination,'views.json'),JSON.stringify(shots,null,2));
});
