"""Blender background entry point. Convert the checked glTF meshes and animation to editable assets."""
import json
import math
import sys
from array import array
from pathlib import Path
import bpy
from mathutils import Vector

directory=Path(sys.argv[sys.argv.index('--')+1]).resolve()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.render.fps=60
bpy.ops.import_scene.gltf(filepath=str(directory/'model.glb'),merge_vertices=False)
root=next(o for o in scene.objects if 'asset3d_source' in o)
source=json.loads(root['asset3d_source'])
native=bpy.data.texts.new('model.scene')
native.write(root['asset3d_source'])
native.use_fake_user=True
operate=bpy.data.actions['Operating cycle']
explode=bpy.data.actions['Exploded view']
start=0
# FBX samples integer frames. Hold a fractional final pose until the next one.
oper_end=math.ceil(source['period']*root['asset3d_operating_periods']*scene.render.fps-1e-6)
exp_start=oper_end+1
exp_end=exp_start+round(explode.frame_range[1]-explode.frame_range[0])

# Both Blender and FBX play a whole assembly at once, with the exploded inspection
# immediately after its operating cycle. Blender keeps the two editable multi-slot actions.
scene.frame_set(start)
for ob in scene.objects:
    if ob.type=='EMPTY':ob.empty_display_size=.045
    anim=ob.animation_data
    if not anim:continue
    rest=(ob.location.copy(),ob.rotation_quaternion.copy(),ob.scale.copy())
    bindings=[(strip.action,strip.action_slot) for track in anim.nla_tracks for strip in track.strips]
    anim.action=None
    for track in list(anim.nla_tracks):anim.nla_tracks.remove(track)
    ob.location,ob.rotation_quaternion,ob.scale=rest
    track=anim.nla_tracks.new()
    track.name='Assembly motion'
    for action,slot in sorted(bindings,key=lambda b:b[0]!=operate):
        strip=track.strips.new(action.name,start if action==operate else exp_start,action)
        strip.action_slot=slot
        strip.extrapolation='HOLD_FORWARD'
        strip.blend_type='REPLACE'

ranges={'fps':60,'Operating cycle':[start,oper_end],'Exploded view':[exp_start,exp_end]}
root['asset3d_frame_ranges']=json.dumps(ranges,separators=(',',':'))
scene.frame_start=start;scene.frame_end=exp_end
for label,frame in [('Operating cycle',start),('Exploded view',exp_start),('Fully exploded',exp_end)]:
    scene.timeline_markers.new(label,frame=frame)
scene.frame_set(start)
coords=[ob.matrix_world@Vector(pt) for ob in scene.objects if ob.type=='MESH' for pt in ob.bound_box]
if coords:
    lo=Vector([min(p[i] for p in coords) for i in range(3)])
    hi=Vector([max(p[i] for p in coords) for i in range(3)])
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                space=area.spaces.active
                space.region_3d.view_location=(hi+lo)*.5
                space.region_3d.view_distance=max(.1,(hi-lo).length*1.45)
                space.shading.color_type='MATERIAL'
bpy.ops.object.select_all(action='DESELECT')
bpy.context.view_layer.objects.active=root
for im in bpy.data.images:
    if im.has_data and not im.packed_file:im.pack()
bpy.ops.wm.save_as_mainfile(filepath=str(directory/'model.blend'),compress=True,relative_remap=False)

# Translate packed glTF metal/rough channels into the single-input textures FBX readers use.
textures=directory/'textures'
textures.mkdir(exist_ok=True)
for index,im in enumerate(bpy.data.images):
    if im.packed_file:
        path=textures/f'image-{index:03d}.png'
        path.write_bytes(im.packed_file.data)
        im.filepath='//textures/'+path.name
for m in bpy.data.materials:
    if not m.use_nodes or 'asset3d_finish' not in m:continue
    finish=json.loads(m['asset3d_finish'])
    nodes=m.node_tree.nodes
    tex=next((n for n in nodes if n.type=='TEX_IMAGE' and n.image),None)
    if tex is None:continue
    image=tex.image
    bsdf=next((n for n in nodes if n.type=='BSDF_PRINCIPLED'),None)
    if bsdf is None:
        bsdf=nodes.new('ShaderNodeBsdfPrincipled')
        out=next(n for n in nodes if n.type=='OUTPUT_MATERIAL')
        m.node_tree.links.new(bsdf.outputs['BSDF'],out.inputs['Surface'])
    if finish['pattern']=='brushed':
        raw=array('f',[0])*len(image.pixels);image.pixels.foreach_get(raw)
        for i in range(0,len(raw),4):
            raw[i]=raw[i+2]=raw[i+1];raw[i+3]=1
        gray=bpy.data.images.new('Brush roughness '+m.name,width=image.size[0],height=image.size[1])
        gray.colorspace_settings.name='Non-Color';gray.pixels.foreach_set(raw)
        path=textures/('roughness-'+str(len(bpy.data.images))+'.png')
        gray.filepath_raw=str(path);gray.file_format='PNG';gray.save();gray.pack()
        gray.filepath='//textures/'+path.name
        tex=nodes.new('ShaderNodeTexImage');tex.image=gray
        m.node_tree.links.new(tex.outputs['Color'],bsdf.inputs['Roughness'])
        metal=bsdf.inputs['Metallic']
        for link in list(metal.links):m.node_tree.links.remove(link)
        metal.default_value=finish['metalness']
    else:
        m.node_tree.links.new(tex.outputs['Color'],bsdf.inputs['Base Color'])
        if m.get('asset3d_instrument'):
            bsdf.inputs['Metallic'].default_value=0
            bsdf.inputs['Roughness'].default_value=.65
bpy.ops.export_scene.fbx(filepath=str(directory/'model.fbx'),use_selection=False,
    object_types={'EMPTY','MESH'},use_mesh_modifiers=False,use_triangles=True,
    use_custom_props=True,add_leaf_bones=False,path_mode='COPY',embed_textures=True,
    bake_anim=True,bake_anim_use_all_actions=False,bake_anim_use_nla_strips=False,
    bake_anim_force_startend_keying=False,bake_anim_simplify_factor=.0001,
    axis_forward='-Z',axis_up='Y')
