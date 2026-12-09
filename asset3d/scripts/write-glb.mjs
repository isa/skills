import {readFile,writeFile,open} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {withBrowser} from './browser.mjs';

const [source,destination]=process.argv.slice(2);
const assets=fileURLToPath(new URL('../assets/',import.meta.url));
const names=['vendor.js','motion.js','explosion.js','geometry.js','dials.js','finishes.js','export-vendor.js','export-scene.js'];
const scripts=await Promise.all(names.map(n=>readFile(path.join(assets,n),'utf8')));
const data=JSON.stringify(JSON.parse(await readFile(source,'utf8'))).replace(/</g,'\\u003c');
const page=path.join(path.dirname(destination),'export.html');
await writeFile(page,'<!doctype html><meta charset="utf-8"><script type="application/json" id="source">'+data+'</script>'+
  scripts.map(s=>'<script>'+s.replace(/<\/script/gi,'<\\/script')+'</script>').join(''));
await withBrowser(async({send,evaluate})=>{
  await send('Page.navigate',{url:pathToFileURL(page).href});
  // An evaluated promise waits for the local scripts and texture encoders.
  const size=await evaluate(`(async()=>{
    if(document.readyState!=='complete')await new Promise(r=>addEventListener('load',r,{once:true}));
    window.binary=await exportAssemblyGLB(JSON.parse(document.getElementById('source').textContent));
    return binary.byteLength;
  })()`);
  const file=await open(destination,'w');
  try{
    for(let at=0;at<size;at+=262144){
      const encoded=await evaluate(`new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(new Blob([binary.slice(${at},${at+262144})]));})`);
      await file.writeFile(Buffer.from(encoded,'base64'));
    }
  }finally{await file.close();}
});
