/* Shared transforms for the renderer and the sampled mechanism checks. */
const AssemblyMotion = (() => {
  const T = typeof A3D !== 'undefined' ? A3D : require('./vendor.js');
  const tau = Math.PI * 2;
  const radians = Math.PI / 180;
  const fraction = n => n - Math.floor(n);
  const axes = {x:new T.Vector3(1,0,0), y:new T.Vector3(0,1,0), z:new T.Vector3(0,0,1)};
  const offset = new T.Vector3();
  const axis = new T.Vector3();
  const zero = [0,0,0];
  function curve(points) {
    return new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)), false, 'centripetal');
  }
  const clamp01=x=>Math.max(0,Math.min(1,x));
  const smooth=x=>{x=clamp01(x);return x*x*(3-2*x);};
  function reading(dial,t){
    const p=fraction(t),samples=dial.samples;
    for(let i=1;i<samples.length;i++)if(p<=samples[i][0]){
      const [t0,v0]=samples[i-1],[t1,v1]=samples[i];
      return v0+(v1-v0)*smooth((p-t0)/(t1-t0));
    }
    return samples[samples.length-1][1];
  }
  function actuator(node, spec, instruments={}, drives={}) {
    const origin = new T.Vector3(...(spec.at || zero));
    const rotation = new T.Euler(...(spec.rot || zero).map(a => a*radians));
    const rest = new T.Quaternion().setFromEuler(rotation);
    const move = spec.motion;
    const path = move && move.kind === 'flow' ? curve(move.path) : null;
    node.position.copy(origin);
    node.quaternion.copy(rest);
    if (!move) return null;
    const rate = move.rate ?? 1, phase = move.phase ?? 0, amp = move.amplitude ?? 0;
    const win = move.window || [0,1];
    return t => {
      node.position.copy(origin);
      node.quaternion.copy(rest);
      node.scale.setScalar(1);
      const p = fraction(t), unit = fraction(t*rate + phase), angle = tau*unit;
      const inside = p >= win[0] && p <= win[1];
      const w = (p-win[0])/(win[1]-win[0]);
      switch (move.kind) {
        case 'spin': node.rotateOnAxis(axes[move.axis], angle); break;
        case 'rock': node.rotateOnAxis(axes[move.axis], amp*radians*Math.sin(angle)); break;
        case 'slide': node.position.addScaledVector(axes[move.axis], amp*Math.sin(angle)); break;
        case 'drive': {
          const v=reading(drives[move.channel],t)*move.gain;
          if(move.action==='rotate')node.rotateOnAxis(axes[move.axis],v*radians);
          else node.position.addScaledVector(axes[move.axis],v);
          break;
        }
        case 'pulse': node.scale.setScalar(1+amp*Math.sin(angle)); break;
        case 'flow':
          node.visible = inside;
          path.getPointAt(fraction((move.window ? w : t)*rate+phase),offset);
          if (move.cupFill) offset.y += .275*Math.min(1,Math.max(0,(p-.34)/.54))*fraction(w*rate+phase);
          node.position.add(offset.applyQuaternion(rest));
          break;
        case 'piston':
        case 'rod': {
          const pinX = -move.r*Math.sin(angle), pinY = move.r*Math.cos(angle);
          const y = Math.sqrt(move.length*move.length-pinX*pinX);
          if (move.kind === 'rod') {
            node.position.add(offset.set(pinX,pinY,0).applyQuaternion(rest));
            node.rotateZ(Math.asin(pinX/move.length));
          } else node.position.add(offset.set(0,pinY+y,0).applyQuaternion(rest));
          break;
        }
        case 'valve': node.position.y += inside ? amp*Math.sin(Math.PI*w)**2 : 0; break;
        case 'heartBeat': {
          // Volume falls during ejection and rises after the inlet valves open.
          let contraction;
          if(phase){
            contraction=p<.24 ? .32 : p<.46 ? .32+.68*smooth((p-.24)/.22) : 1-smooth((p-.46)/.48);
          } else {
            contraction=p<.22 ? .36*(1-smooth(p/.22)) : p<.48 ? 0 : p<.75 ? smooth((p-.48)/.27) : p<.84 ? 1 : 1-.64*smooth((p-.84)/.16);
          }
          node.scale.set(1-.105*contraction,1-.075*contraction,1-.12*contraction);break;
        }
        case 'heartValve': {
          const openness=move.inlet ? (p<.46 ? 1-smooth((p-.43)/.03) : smooth((p-.84)/.03))
              : smooth((p-.48)/.03)*(1-smooth((p-.73)/.03));
          const a=move.azimuth||0,angle=openness*(move.inlet?-1.12:1.12);
          axis.set(Math.cos(a),0,-Math.sin(a));
          const q=offset.copy(origin).multiplyScalar(-1).applyAxisAngle(axis,angle);
          node.position.copy(origin).multiplyScalar(2).add(q);
          node.rotateOnWorldAxis(axis,angle);break;
        }
        case 'brewStream': {
          const level=.548+.275*clamp01((p-.34)/.54);
          const wet=smooth((p-.34)/.016)*(1-smooth((p-.867)/.013));
          const length=Math.max(.001,(origin.y-level)*wet);
          node.visible=wet>.015;
          node.scale.set(.96+.04*Math.sin(12*angle),length,.98);
          node.position.y=origin.y-length/2;break;
        }
        case 'dialNeedle': {
          const d=instruments[move.instrument],v=reading(d,t);
          node.rotateZ((125-250*(v-d.min)/(d.max-d.min))*radians);break;
        }
        case 'brewFill': {
          const f=Math.min(1,Math.max(0,(p-.34)/.54));
          node.position.y += .275*f;node.scale.set(1+.28*f,1,1+.28*f);break;
        }

      }
    };
  }
  function rig(scene) {
    const root = new T.Group(), frames = new Map(), updates = [];
    for (const spec of scene.parts) {
      const node = new T.Group(), update = actuator(node,spec,scene.instruments,scene.drives);
      if (update) updates.push(update);
      frames.set(spec.id,node);
    }
    for (const spec of scene.parts) (frames.get(spec.parent) || root).add(frames.get(spec.id));
    return {root, frames, tick(t) { for (const update of updates) update(t); root.updateMatrixWorld(true); }};
  }
  return {actuator, rig, curve, axes, reading};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = AssemblyMotion;
