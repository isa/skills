"""Reopen all three exports in Blender and compare them to independent browser-rig poses."""
import bpy
import json
import sys
from mathutils import Vector
from pathlib import Path

folder=Path(sys.argv[sys.argv.index('--')+1]).resolve()
source=json.loads((folder/'model.scene').read_text())
expected=json.loads((folder/'poses.json').read_text())
expected_ids={p['id']:p for p in source['parts']}

def activate(label):
    for ob in bpy.context.scene.objects:
        anim=ob.animation_data
        if not anim:continue
        strip=next((st for tr in anim.nla_tracks for st in tr.strips if st.action.name==label),None)
        for tr in anim.nla_tracks:tr.mute=True
        anim.action=strip.action if strip else None
        if strip:anim.action_slot=strip.action_slot

def inspect(ext):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps=60
    f=str(folder/('model.'+ext))
    if ext=='blend':bpy.ops.wm.open_mainfile(filepath=f,load_ui=False,use_scripts=False)
    elif ext=='glb':bpy.ops.import_scene.gltf(filepath=f,merge_vertices=False)
    else:bpy.ops.import_scene.fbx(filepath=f,use_custom_normals=True,use_custom_props=True,use_image_search=False,anim_offset=0)
    scene=bpy.context.scene
    roots=[o for o in scene.objects if 'asset3d_source' in o]
    if len(roots)!=1 or json.loads(roots[0]['asset3d_source'])!=source:raise ValueError(ext+' lost the original scene')
    parts={o['asset3d_id']:o for o in scene.objects if 'asset3d_id' in o}
    if set(parts)!=set(expected_ids):raise ValueError(ext+' lost part IDs')
    for key,ob in parts.items():
        spec=expected_ids[key]
        if ob['asset3d_label']!=spec['name'] or ob['asset3d_why']!=spec['why'] or json.loads(ob['asset3d_explode'])!=spec['explode']:
            raise ValueError(ext+' lost inspection attributes for '+key)
        if ob.parent.get('asset3d_id')!=spec.get('parent'):raise ValueError(ext+' changed the parent of '+key)
    layout=source.get('view',{}).get('explosion',{})
    plan=layout.get('parts',{})
    smooth=layout.get('version')==2
    if smooth and json.loads(roots[0].get('asset3d_explosion_plan','null'))!=layout:
        raise ValueError(ext+' lost inspection paths or compound membership')
    gates={ob['asset3d_reveal']:ob for ob in scene.objects if 'asset3d_reveal' in ob}
    if set(gates)!={pid for pid,step in plan.items() if step.get('mode')=='reveal'}:raise ValueError(ext+' changed inspection visibility gates')
    for pid,step in plan.items():
        if json.loads(parts[pid].get('asset3d_inspection','null'))!=step:raise ValueError(ext+' lost the inspection transition for '+pid)
    meshes={o['asset3d_part']+':'+str(o['asset3d_piece']):o for o in scene.objects if 'asset3d_piece' in o}
    if set(meshes)!=set(expected['meshes']):raise ValueError(ext+' lost mesh identities')
    for key,ob in meshes.items():
        m=ob.data;m.calc_loop_triangles()
        ref=expected['meshes'][key]
        if len(m.loop_triangles)!=ref['triangles'] or ref['uv'] and not m.uv_layers:raise ValueError(ext+' changed topology or UVs for '+key)
        mat=ob.material_slots[0].material
        finish=json.loads(mat['asset3d_finish'])
        if finish['pattern']!='plain' or ob.get('asset3d_shape')=='dial':
            images=[n.image for n in mat.node_tree.nodes if n.type=='TEX_IMAGE' and n.image]
            if not any(im.packed_file and im.size[0]>0 for im in images):raise ValueError(ext+' lost its packed texture on '+key)
    if ext=='blend' and json.loads(bpy.data.texts['model.scene'].as_string())!=source:raise ValueError('Missing editable scene source')
    ranges=None if ext=='glb' else json.loads(roots[0]['asset3d_frame_ranges'])
    clip=None
    canonical_mesh_axes={}
    for pose in expected['poses']:
        if pose['clip']!=clip:
            clip=pose['clip']
            if ext=='glb':activate(clip)
        frame=pose['frame']+(ranges[clip][0] if ranges else 0)
        scene.frame_set(int(frame),subframe=frame-int(frame))
        if smooth and clip=='Operating cycle' and pose['frame']==0:
            canonical_mesh_axes={k:ob.matrix_world.to_3x3() for k,ob in meshes.items()}
        for pid,position in pose.get('origins',{}).items():
            if (parts[pid].matrix_world.translation-Vector(position)).length>.003+.0001*max(map(abs,position)):
                raise ValueError(f'{ext} / {clip} / frame {pose["frame"]} / {pid}: physical origin moved')
        for pid,axes in pose.get('basis',{}).items():
            linear=parts[pid].matrix_world.to_3x3()
            for index,axis in enumerate(axes):
                if (linear.col[index]-Vector(axis)).length>.001+.0001*Vector(axis).length:
                    raise ValueError(f'{ext} / {clip} / frame {pose["frame"]} / {pid}: physical axes changed')
        for pid,alpha in pose.get('scaleGates',{}).items():
            if max(abs(float(v)-alpha) for v in gates[pid].scale)>.002:
                raise ValueError(f'{ext} / {clip} / frame {pose["frame"]} / {pid}: inspection visibility differs')
        for key,target in pose['bounds'].items():
            ob=meshes[key]
            if smooth and clip=='Exploded view' and target is not None:
                # Each visible physical mesh keeps exactly its orientation and full
                # size from the canonical operating pose, even within a moving parent.
                reference=canonical_mesh_axes[key]
                current=ob.matrix_world.to_3x3()
                error=max((current.col[i]-reference.col[i]).length for i in range(3))
                original_volume=reference.determinant()
                lost_volume=original_volume!=0 and current.determinant()*original_volume<=0
                if ob.hide_render or ob.hide_viewport or lost_volume or error>.001:
                    raise ValueError(f'{ext} / {clip} / frame {pose["frame"]} / {key}: mesh visibility or full-size basis changed')
            pts=[ob.matrix_world@Vector(pt) for pt in ob.bound_box]
            actual=[min(p[i] for p in pts) for i in range(3)]+[max(p[i] for p in pts) for i in range(3)]
            if target is None:
                error=max(actual[i+3]-actual[i] for i in range(3))
            else:error=max(abs(a-b) for a,b in zip(actual,target))
            tolerance=.003+.0001*max((abs(v) for v in (target or [])),default=0)
            if error>tolerance:raise ValueError(f'{ext} / {clip} / frame {pose["frame"]} / {key}: world bounds differ by {error:.5g}')
    print('Verified',ext,len(parts),'parts,',len(meshes),'meshes, packed maps, hierarchy and both motions.')
for ext in ('glb','blend','fbx'):inspect(ext)
