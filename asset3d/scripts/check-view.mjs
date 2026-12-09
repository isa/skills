#!/usr/bin/env node
/* Smoke-test the delivered file through Chrome's normal input and rendering APIs. */
import {spawn} from 'node:child_process';
import {access, mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
const [file,destination]=process.argv.slice(2);
if(!file || !destination){console.error('Usage: node check-view.mjs file.html scratch-capture-directory');process.exit(2);}
let executable;
for(const candidate of [process.env.ASSET3D_CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser']){
  if(!candidate)continue;try{await access(candidate);executable=candidate;break;}catch{}
}
if(!executable)throw Error('Set ASSET3D_CHROME to a Chrome or Chromium executable.');
await access(file);await mkdir(destination,{recursive:true});
const profile=await mkdtemp(path.join(tmpdir(),'asset3d-review-'));
const chrome=spawn(executable,['--headless=new','--remote-debugging-pipe','--no-first-run','--no-default-browser-check','--disable-background-networking','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
const closed=once(chrome,'exit');
let serial=0,buffer=Buffer.alloc(0),session;
const waiting=new Map(),errors=[],requests=[];
chrome.stdio[4].on('data',data=>{
  buffer=Buffer.concat([buffer,data]);let end;
  while((end=buffer.indexOf(0))!==-1){
    const msg=JSON.parse(buffer.subarray(0,end));buffer=buffer.subarray(end+1);
    if(msg.id && waiting.has(msg.id)){const job=waiting.get(msg.id);waiting.delete(msg.id);clearTimeout(job.timer);if(msg.error)job.reject(Error(msg.error.message));else job.resolve(msg.result);}
    if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);
    if(msg.method==='Runtime.consoleAPICalled'&&msg.params.type==='error')errors.push(msg.params.args.map(a=>a.value||a.description).join(' '));
    if(msg.method==='Network.requestWillBeSent'&&/^https?:/i.test(msg.params.request.url))requests.push(msg.params.request.url);
  }
});
function send(method,params={},sid=session){
  const id=++serial;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{waiting.delete(id);reject(Error('Browser timeout at '+method));},25000);
    waiting.set(id,{resolve,reject,timer});
    chrome.stdio[3].write(JSON.stringify({id,method,params,...(sid?{sessionId:sid}:{})})+'\0');
  });
}
async function evaluate(expression){
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
  return r.result.value;
}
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
try{
  const {targetId}=await send('Target.createTarget',{url:'about:blank'});
  session=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
  await Promise.all([send('Page.enable'),send('Runtime.enable'),send('Network.enable')]);
  await send('Emulation.setDeviceMetricsOverride',{width:1320,height:840,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:pathToFileURL(path.resolve(file)).href});
  await until("document.querySelector('#view')?.dataset.ready==='true'");
  await act('play');const assembled=await capture('assembled');
  assert(await evaluate("document.getElementById('play-label').textContent==='Play'"),'Pause did not update the visible control');
  await act('speed','0.5','change');await act('pan');
  assert(await evaluate("document.getElementById('speed').value==='0.5'&&document.getElementById('pan').getAttribute('aria-pressed')==='true'"),'Playback speed or pan control failed');
  await act('speed','1','change');await act('orbit');
  const crop=await evaluate("(()=>{const r=document.getElementById('view').getBoundingClientRect();return {x:r.x+.18*r.width,y:r.y+.18*r.height,width:.64*r.width,height:.60*r.height,scale:1};})()");
  const modelPixels=async()=> (await send('Page.captureScreenshot',{format:'png',clip:crop})).data;
  const rest=await modelPixels();
  await act('cut','85','input');assert(!assembled.equals(await capture('section')),'Section did not change output');
  assert(rest!==await modelPixels(),'Section did not expose different model pixels');
  await act('explode','100','input');await capture('exploded');
  await act('play');const initialMotion=await modelPixels();let animated=false;
  for(let i=0;i<5&&!animated;i++){await sleep(370);animated=await modelPixels()!==initialMotion;}
  assert(animated,'The running mechanism did not move');await act('play');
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
}finally{
  try{await send('Browser.close',{},null);}catch{}
  const stop=setTimeout(()=>chrome.kill('SIGTERM'),2000);await closed;clearTimeout(stop);
  await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:150});
}
