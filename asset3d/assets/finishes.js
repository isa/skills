/* Physical finish values shared by the live renderer and material exports. */
const AssemblyFinish=(()=>{
  const values={steel:[.79,.39],aluminum:[.82,.39],aluminium:[.82,.39],silver:[.83,.37],copper:[.72,.41],brass:[.73,.47],graphite:[.53,.40],enamel:[.26,.31],cream:[.025,.27],wood:[0,.49],rubber:[0,.81],glass:[.05,.16],water:[0,.20],coffee:[0,.25]};
  function resolve(scene,piece){
    const key=piece.mat,finish=scene.finishes?.[piece.finish??key]??{};
    const [metalness,roughness]=values[key]||[.06,.53];
    return {color:piece.color||scene.view.theme.palette[key],metalness:finish.metalness??metalness,
      roughness:finish.roughness??roughness,opacity:piece.opacity??(key==='glass'?.23:key==='water'?.76:1),
      pattern:finish.pattern??(key==='wood'?'wood':'plain')};
  }
  return {resolve};
})();
