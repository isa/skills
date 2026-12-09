#!/usr/bin/env node
import {access,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {withBrowser} from './browser.mjs';
const {positionals,values}=parseArgs({allowPositionals:true,options:{'explode-at':{type:'string'}}});
const [file,destination]=positionals;
if(positionals.length!==2){console.error('Usage: node check-view.mjs file.html scratch-capture-directory [--explode-at 30,40,42.5]');process.exit(2);}
const percentages=new Set([14,25,69,75]);
if(values['explode-at']!==undefined){
  for(const token of values['explode-at'].split(',')){
    const percent=Number(token);
    if(!token.trim() || !Number.isFinite(percent) || percent<0 || percent>100)throw Error('Use slider percentages from 0 to 100');
    percentages.add(percent);
  }
}
await access(file);await mkdir(destination,{recursive:true});
await withBrowser(async({send,evaluate,errors,requests})=>{
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(expression){
    const deadline=Date.now()+30000;
    while(!(await evaluate(expression))){if(errors.length || Date.now()>deadline)throw Error(errors[0]||'Timed out: '+expression);await sleep(90);}
  }
  const assert=(v,msg)=>{if(!v)throw Error(msg);};
  async function act(id,value,event){
    return evaluate('(()=>{const e=document.getElementById('+JSON.stringify(id)+');'+(value===undefined?'e.click();':'e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event('+JSON.stringify(event)+',{bubbles:true}));')+'})()');
  }
  async function capture(name){
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const shot=await send('Page.captureScreenshot',{format:'png',fromSurface:true});
    const bytes=Buffer.from(shot.data,'base64');await writeFile(path.join(destination,name+'.png'),bytes);return bytes;
  }
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    Object.defineProperty(window,'Asset3D',{configurable:true,set(api){
      Object.defineProperty(window,'Asset3D',{value:{...api,mount(...args){return window.__reviewViewer=api.mount(...args);}}});
    }});`});
  await send('Emulation.setDeviceMetricsOverride',{width:1320,height:840,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:pathToFileURL(path.resolve(file)).href});
  await until("document.querySelector('#view')?.dataset.ready==='true'");
  if(await evaluate("__reviewViewer.getState().playing"))await act('play');
  const assembled=await capture('assembled');
  assert(await evaluate("document.getElementById('play-label').textContent==='Play'"),'Pause did not update the visible control');
  await act('speed','0.5','change');await act('pan');
  assert(await evaluate("document.getElementById('speed').value==='0.5'&&document.getElementById('pan').getAttribute('aria-pressed')==='true'"),'Playback speed or pan control failed');
  await act('speed','1','change');await act('orbit');
  const crop=await evaluate("(()=>{const r=document.getElementById('view').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()");
  const modelPixels=async()=> (await send('Page.captureScreenshot',{format:'png',clip:crop})).data;
  const rest=await modelPixels();
  await act('cut','85','input');assert(!assembled.equals(await capture('section')),'Section did not change output');
  assert(rest!==await modelPixels(),'Section did not expose different model pixels');
  await act('cut','0','input');
  const planned=await evaluate("JSON.parse(document.getElementById('scene-data').textContent).view.explosion?.version||0");
  if(planned){
    await evaluate("__reviewViewer.setState({playing:false,cycle:.31})");
    await act('explode','50','input');
    await until("Math.abs(__reviewViewer.getState().explode-.5)<1e-6");
    assert(await evaluate(`__reviewViewer.getState().inspectionHeld && Math.abs(__reviewViewer.getState().cycle-${planned===2?.31:0})<1e-6`),'Opening changed the operating pose');
    await capture('exploded-mid');
  }
  for(const percent of [...percentages].sort((a,b)=>a-b)){
    await evaluate(`__reviewViewer.setState({playing:false,explode:${percent/100}})`);
    await capture('exploded-'+percent+'pct');
  }
  await act('explode','100','input');await until('__reviewViewer.getState().explode===1');await capture('exploded');
  await act('explode','0','input');await until('__reviewViewer.getState().explode===0 && !__reviewViewer.getState().inspectionHeld');
  if(planned)assert(await evaluate("Math.abs(__reviewViewer.getState().cycle-.31)<.000001"),'Returning to the assembly changed its parked operating time');
  const phases=await evaluate("JSON.parse(document.getElementById('scene-data').textContent).inspection?.phases||[0,.33]");
  const seek=async t=>{
    await evaluate(`__reviewViewer.setState({playing:false,cycle:${t}});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    return modelPixels();
  };
  let animated=false;
  for(const section of [0,82]){
    await act('cut',String(section),'input');
    const initial=await seek(phases[0]);
    for(const t of [phases[1],.125,.25,.375,.5,.625,.75,.875]){
      if(await seek(t)!==initial){animated=true;break;}
    }
    if(animated)break;
  }
  assert(animated,'No visible motion in the sampled assembled or sectioned poses');
  await seek(0);await act('play');await sleep(220);
  assert(await evaluate("__reviewViewer.getState().cycle>0"),'The playback clock did not advance');await act('play');
  await act('reset');
  const ids=await evaluate("Array.from(document.querySelectorAll('#parts option'),o=>o.value).filter(Boolean)");
  for(const id of ids){
    await act('parts',id,'change');
    assert(await evaluate("!document.querySelector('#focus-part').hidden && document.querySelector('#purpose').textContent.length>=12"),'Uninspectable part '+id);
  }
  const instrument=await evaluate("(()=>{const s=JSON.parse(document.getElementById('scene-data').textContent);const p=s.parts.find(p=>p.instrument&&p.pieces.some(g=>g.shape==='dial'));return p?{id:p.id,unit:s.instruments[p.instrument].unit}:null;})()");
  const selection=instrument?.id||ids[0];
  await act('parts',selection,'change');
  await until("!document.getElementById('leader').hasAttribute('hidden') && document.querySelector('#leader .selection-dot').hasAttribute('transform')");
  assert(await evaluate("(()=>{const n=document.getElementById('annotation'),c=document.getElementById('view').getBoundingClientRect(),r=n.getBoundingClientRect();return r.top>=c.bottom && getComputedStyle(n).transform==='none' && n.textContent.trim().length>12 && document.querySelectorAll('#leader .selection-dot circle').length===3 && !document.querySelector('#leader line,#leader polyline,#leader path');})()"),'The part label must be HTML text outside the canvas, with a contrast marker');
  await capture('selected');await act('focus-part');
  await until("document.querySelector('#focus-part').textContent==='Back to assembly'");
  await capture('focused');
  if(instrument){
    await until("document.querySelector('#instrument-value').textContent.includes("+JSON.stringify(instrument.unit)+")");
  }
  await act('focus-part');await act('labels');
  assert(await evaluate("document.getElementById('annotation').hidden && document.getElementById('parts').disabled"),'Labels toggle failed');
  await act('labels');await act('reset');
  const rect=await evaluate("(()=>{const r=document.getElementById('view').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()");
  for(const [x,y] of [[.50,.50],[.51,.42],[.4,.45],[.62,.58],[.48,.65],[.52,.32]]){
    const pos={x:rect.x+x*rect.w,y:rect.y+y*rect.h,button:'left',clickCount:1};
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...pos});await send('Input.dispatchMouseEvent',{type:'mouseReleased',...pos});
    if(await evaluate("Boolean(document.getElementById('parts').value)"))break;
  }
  assert(await evaluate("Boolean(document.getElementById('parts').value)"),'Could not pick a visible part');
  await act('reset');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await capture('mobile');
  await act('explode','45','input');
  assert(await evaluate("document.getElementById('explode-value').textContent==='45%'"),'Mobile inspection controls failed');
  await act('reset');
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'Mobile layout overflows');
  assert(!errors.length,errors.join('\n'));assert(!requests.length,'Unexpected network request: '+requests.join(', '));
  console.log(ids.length+' named parts, working animation, picking, focus, cut, explosion, labels and mobile layout passed offline browser checks.');
});
