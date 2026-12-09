import {spawn} from 'node:child_process';
import {access,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';

export async function withBrowser(run){
  let executable;
  const windows=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(root=>path.join(root,'Google','Chrome','Application','chrome.exe'));
  for(const candidate of [process.env.ASSET3D_CHROME,...windows,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser']){
    if(!candidate)continue;try{await access(candidate);executable=candidate;break;}catch{}
  }
  if(!executable)throw Error('Set ASSET3D_CHROME to a Chrome or Chromium executable.');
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
      const timer=setTimeout(()=>{waiting.delete(id);reject(Error('Browser timeout at '+method));},120000);
      waiting.set(id,{resolve,reject,timer});
      chrome.stdio[3].write(JSON.stringify({id,method,params,...(sid?{sessionId:sid}:{})})+'\0');
    });
  }
  async function evaluate(expression){
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  try{
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});
    session=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
    await Promise.all([send('Page.enable'),send('Runtime.enable'),send('Network.enable')]);
    await run({send,evaluate,errors,requests});
  }finally{
    try{await send('Browser.close',{},null);}catch{}
    const stop=setTimeout(()=>chrome.kill('SIGTERM'),2000);await closed;clearTimeout(stop);
    await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }
}
