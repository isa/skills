const {createEngine}=require('./author-vm.cjs');

// Evaluate a pure geometry program in QuickJS with no host bindings, filesystem or network.
module.exports=async function evaluate(program,filename){
  const engine=await createEngine(),runtime=engine.newRuntime();
  runtime.setMemoryLimit(128*1024*1024);runtime.setMaxStackSize(1024*1024);
  const deadline=Date.now()+10000;runtime.setInterruptHandler(()=>Date.now()>deadline);
  const ctx=runtime.newContext();
  try{
    const res=ctx.evalCode(program,filename);
    if(res.error){
      const e=ctx.dump(res.error);res.error.dispose();
      const stack=String(e.stack||''),marker=program.includes('\nconst returned=(function(){\n')?'\nconst returned=(function(){\n':'\n(function(){\n',start=program.indexOf(marker);
      const sourceLines=program.split('\n');
      const first=start<0?Infinity:program.slice(0,start+marker.length).split('\n').length;
      let detail='';
      for(const match of stack.matchAll(/(?:geometry|layout)\.js:(\d+):\d+/g)){
        const line=Number(match[1]);
        if(line>=first&&line<sourceLines.length){
          detail=' at authored line '+(line-first+1)+': '+sourceLines[line-1].trim().slice(0,230);break;
        }
      }
      throw Error((e.message||String(e))+detail+(stack?'\n'+stack.split('\n').slice(0,5).join('\n'):''));
    }
    const json=ctx.getString(res.value);res.value.dispose();
    if(json.length>40*1024*1024)throw Error('Reduce the geometry output below 40 MiB per group');
    return JSON.parse(json);
  }finally{ctx.dispose();runtime.dispose();}
};
