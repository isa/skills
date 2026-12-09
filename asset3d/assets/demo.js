async function mountAssemblyViewer(){
  const $=id=>document.getElementById(id);
  let s;
  try{s=await Asset3D.loadScene($('scene-data'));}catch(error){$('problem').hidden=false;$('problem').textContent=error.message;return;}
  $('title').textContent=s.title;document.title=s.title+' · Assembly atlas';
  $('summary').textContent=s.summary;$('count').textContent=s.parts.length+' components';$('scope').textContent=s.scope;
  for(const src of s.sources||[]){
    const li=document.createElement('li'),a=document.createElement('a');a.href=src.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=src.title;li.append(a);$('sources').append(li);
  }
  const parts=new Map(s.parts.map(p=>[p.id,p]));
  for(const p of s.parts)$('parts').add(new Option(p.name,p.id));
  for(const phase of s.stages)$('phases').append(document.createElement('i'));
  let view;
  try{view=Asset3D.mount($('view'),s);}catch(err){console.error(err);$('problem').hidden=false;$('problem').textContent='The 3D view could not open. '+err.message;return;}
  const value=(id,n)=>{const v=Math.round(n*100),input=$(id);input.value=v;input.style.setProperty('--progress',v+'%');$(id+'-value').textContent=v+'%';};
  function sync(st){
    const p=parts.get(st.selected),sel=st.labels?p:null;
    value('explode',st.explode);value('cut',st.cutThrough);
    $('explode').disabled=$('cut').disabled=st.focused;$('labels').checked=st.labels;
    $('parts').disabled=!st.labels;$('parts').value=st.selected||'';
    $('idle').hidden=Boolean(sel);$('annotation').hidden=!sel;$('clear-part').hidden=!sel;
    $('count').textContent=st.labels?s.parts.length+' components · Select one to inspect it.':'Part labels are off.';
    if(sel&&$('aname').textContent!==sel.name){$('aname').textContent=sel.name;$('purpose').textContent=sel.why;}
    const instrument=sel&&(s.instruments||{})[sel.instrument];
    $('instrument-detail').hidden=!instrument;
    $('focus-part').hidden=!sel;$('focus-part').textContent=st.focused?'Back to assembly':'Enlarge part';
    $('focus-part').setAttribute('aria-label',st.focused?'Back to assembly':sel?'Enlarge '+sel.name:'Enlarge part');
    const playText=st.playing?'Pause animation':'Play animation';$('play').setAttribute('aria-label',playText);$('play').title=playText;
    $('play-label').textContent=st.playing?'Pause':'Play';$('speed').value=String(st.speed);
    for(const mode of ['orbit','pan'])$(mode).setAttribute('aria-pressed',String(st.navigation===mode));
    $('play-icon').setAttribute('d',st.playing?'M4 3h3v12H4zM11 3h3v12h-3z':'M4 2l11 7-11 7z');
  }
  for(const [id,key] of [['explode','explode'],['cut','cutThrough']])$(id).addEventListener('input',e=>view.setState({[key]:Number(e.target.value)/100}));
  $('labels').addEventListener('change',e=>view.setState({labels:e.target.checked}));
  $('clear-part').onclick=()=>view.selectPart(null);
  $('parts').addEventListener('change',e=>view.selectPart(e.target.value||null));
  $('focus-part').addEventListener('click',()=>view.getState().focused?view.backToAssembly():view.focusPart());
  $('reset').addEventListener('click',()=>view.reset());
  $('play').addEventListener('click',()=>view.setState({playing:!view.getState().playing}));
  $('speed').addEventListener('change',e=>view.setState({speed:Number(e.target.value)}));
  for(const mode of ['orbit','pan'])$(mode).addEventListener('click',()=>view.setState({navigation:mode}));
  view.on('statechange',sync);
  view.on('phasechange',({index,label})=>{
    $('phase').textContent=label;[...$('phases').children].forEach((node,i)=>node.classList.toggle('on',index===i));
  });
  view.on('readingchange',({value,unit,instrument})=>{
    $('instrument-value').textContent=value.toFixed(1)+' '+unit;
    Asset3D.drawDial($('detail-face'),instrument,value,true);
  });
  Asset3D.attachMarker(view,{canvas:$('view'),svg:$('leader'),avoid:document.querySelector('.playbar')});
  view.on('ready',()=>{$('view').dataset.ready='true';});
  sync(view.getState());
  return view;
}
