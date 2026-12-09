import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from author_geometry import combine, compile_group, fingerprint, group_checkpoint, write_fitted_profiles
from providers import Author
from inspection import validate_plan, validate_verdict
from generate import review_part_inventory

SOURCES=[{'title':'Reference drawing','document':'Assembly A, sheet 3'}]
CUBE={'shape':'box','size':[1,1,1],'mat':'steel'}
FACES=[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]


def fixture():
    def span(part,axis):return {'part':part,'axis':axis}
    def ratio(key,role,a,b,w,h):
        return {'id':key,'role':role,'a':a,'b':b,'numerator':w,'denominator':h,'tolerance':.02,'source':0,'unit':'mm','locator':'Sheet 3, side and end elevation'}
    plan={'profile':'assembly','features':[{'id':'shaft-support','expect':'The mounted spindle turns in the housing.','source':0}],
          'proportions':[ratio('total-height','overall',{'assembly':True,'axis':'y'},span('housing','x'),2,1),
                         ratio('spindle-aspect','feature',span('spindle','z'),span('spindle','y'),1,1)],
          'supports':{'root':{'part':'housing','piece':0},'gapFraction':.001},
          'phases':[0,.5], 'tests':[{'id':'mating','feature':'shaft-support','kind':'clearance','a':{'part':'housing'},'b':{'part':'spindle'},'range':[0,.003],'phases':[0]},
                 {'id':'rotation','feature':'shaft-support','kind':'turns','part':'spindle','axis':'y','range':[.999,1.001]}]}
    return {'title':'Spindle','period':4,'parts':[{'id':'housing','at':[0,0,0],'pieces':[copy.deepcopy(CUBE)]},
            {'id':'spindle','at':[0,1,0],'pieces':[copy.deepcopy(CUBE)],'motion':{'kind':'spin','axis':'y','rate':1}}],'inspection':plan}


def measurements(scene):
    with tempfile.TemporaryDirectory() as folder:
        src=Path(folder)/'test.scene';src.write_text(json.dumps(scene))
        run=subprocess.run(['node',str(ROOT/'scripts/measure.cjs'),str(src)],capture_output=True,text=True)
        return {row['id']:row for row in json.loads(run.stdout)}


class InspectionTests(unittest.TestCase):
    def test_exploded_gate_catches_between_frame_crossing_and_hidden_silhouettes(self):
        s=fixture()
        a,b=s["parts"]
        a.update(at=[-5,0,0],explode=[10,0,0])
        b.update(at=[.43,0,0],explode=[0,0,0])
        a["pieces"][0]["size"]=b["pieces"][0]["size"]=[.015,.8,.6]
        s["view"]={"cameraDirection":[0,0,1]}
        measure=["node",str(ROOT/"scripts/measure.cjs")]
        def run(option):
            cmd=subprocess.run(measure+[option],input=json.dumps(s),capture_output=True,text=True)
            return json.loads(cmd.stdout)
        final,travel=run("--check-explosion")
        self.assertTrue(final["pass"])
        self.assertFalse(travel["pass"])
        start,end=travel["failures"][0]["slider"]
        self.assertLess(start,.543)
        self.assertGreater(end,.543)
        self.assertLess(end-start,.01)
        a["explode"]=[5.43,0,5]
        final,_=run("--check-explosion")
        self.assertGreater(final["minimumGap"],final["clearance"])
        self.assertFalse(final["pass"])
        self.assertLess(final["minimumPixels"],4)
        s["view"]["explosion"]=run("--fit-explosion")
        self.assertTrue(all(row["pass"] for row in run("--check-explosion")))

    def test_exploded_gate_checks_both_legs_of_withdrawal_and_containment(self):
        s=fixture()
        s["view"]={"cameraDirection":[0,0,1]}
        a,b=s["parts"]
        a["at"]=[-3,0,0]
        b["at"]=[0,0,0]
        movements={"housing":{"offset":[3,4,0],"via":[3,0,0],"mode":"slide","start":.2,"end":.8},
                   "spindle":{"offset":[0,0,0],"mode":"slide","start":0,"end":1}}
        s["view"]["explosion"]={"parts":movements,"version":1,"clearance":.1}
        def check():
            result=subprocess.run(["node",str(ROOT/"scripts/measure.cjs"),"--check-explosion"],
                                   input=json.dumps(s),capture_output=True,text=True)
            return json.loads(result.stdout)
        final,route=check()
        self.assertTrue(final["pass"])
        self.assertFalse(route["pass"])
        movements["housing"]["via"]=[0,4,0]
        self.assertTrue(all(row["pass"] for row in check()))
        movements["housing"].update(offset=[3,0,0],mode="reveal")
        del movements["housing"]["via"]
        a["pieces"][0]["size"]=[.1,.1,.1]
        self.assertFalse(check()[0]["pass"])

    def test_inventory_bounds_use_actual_vertices_in_the_assembled_frame(self):
        model=fixture()
        parent,child=model["parts"]
        parent.update(at=[6,0,0],rot=[0,0,45])
        child.update(parent="housing",at=[0,2,0],pieces=[{
            "shape":"mesh","mat":"steel","at":[1,0,0],
            "vertices":[[0,0,0],[2,0,0],[0,1,0]],"faces":[[0,1,2]]
        }])
        run=subprocess.run(["node",str(ROOT/"scripts/measure.cjs"),"--world-bounds"],
                           input=json.dumps(model),capture_output=True,text=True,check=True)
        lo,hi=json.loads(run.stdout)["spindle"][0]
        self.assertAlmostEqual(lo[0],6-2**.5,places=5)
        self.assertAlmostEqual(hi[1],5/2**.5,places=5)

    def test_indexed_inventory_preserves_a_physical_rejection(self):
        part={"id":"bracket","why":"Supports the axle and its bearings.","pieces":[CUBE]*11}
        def reviewer(author,stage,instructions,task,budget,check,response_format):
            if stage=="physical-part-inventory":
                raise ValueError("Missing one inventory index")
            meshes=task["meshes"]
            if "mesh10" in meshes:
                reply={"approved":False,"issue":"Mesh 10 is a floating light marker."}
            else:
                self.assertEqual(list(meshes),["mesh"+str(i) for i in range(10)])
                reply={"approved":True,"issue":"",**{key:"Physical mounting bolt" for key in meshes}}
            check(reply)
            return reply,"test"
        with patch("generate.author_geometry.ask",side_effect=reviewer):
            with self.assertRaisesRegex(ValueError,"floating light marker"):
                review_part_inventory(None,"a bracket",{},{"facts":"Ten bolts secure the axle."},part)

    def test_source_ratio_measured_against_actual_mesh(self):
        model=fixture()
        validate_plan(model['inspection'],SOURCES)
        self.assertTrue(all(r['pass'] for r in measurements(model).values()))
        model['parts'][0]['pieces'][0]['size']=[2,1,1]
        self.assertFalse(measurements(model)['total-height']['pass'])

    def test_float_hidden_in_a_single_mesh(self):
        s=fixture()
        unit=[[x,y,z] for x,y,z in [(-.5,-.5,-.5),(.5,-.5,-.5),(.5,.5,-.5),(-.5,.5,-.5),(-.5,-.5,.5),(.5,-.5,.5),(.5,.5,.5),(-.5,.5,.5)]]
        vertices=unit+[[x+3,y,z] for x,y,z in unit]
        s['parts'][0]['pieces']=[{'shape':'mesh','mat':'steel','vertices':vertices,'faces':FACES+[[i+8 for i in f] for f in FACES]}]
        r=measurements(s)['support-network']
        self.assertFalse(r['pass']);self.assertIn('surface 1',str(r['islands']))

    def test_remote_landmark_rejected(self):
        s=fixture()
        s['inspection']['proportions'][0]['a']={'between':[{'part':'housing','at':[0,5,0]},{'part':'spindle'}]}
        self.assertIn('outside',measurements(s)['total-height']['error'])

    def test_one_way_deltas_and_hold(self):
        s=fixture();s['playback']='once';s['inspection']['phases']=[0,1]
        validate_plan(s['inspection'],SOURCES,'once')
        with self.assertRaises(ValueError):validate_plan(s['inspection'],SOURCES,'loop')
        s['drives']={'wheel':{'samples':[[0,100],[1,104]]},'damper':{'samples':[[0,30],[1,32]]}}
        s['inspection']['tests'].append({'kind':'excursion-ratio','id':'stroke','a':{'drive':'damper'},'b':{'drive':'wheel'},'range':[.499,.501]})
        self.assertTrue(measurements(s)['stroke']['pass'])
        s['drives']['wheel']['samples'][-1][-1]=100
        self.assertFalse(measurements(s)['stroke']['pass'])

    def test_visual_review_must_observe_something(self):
        plan=fixture()['inspection'];f=plan['features'][0]
        report={'draft':'draft','verdict':'pass','observations':[{'feature':f['id'],'result':'pass','views':['assembled','reverse','phase-a','phase-b'],'evidence':f['expect']}]}
        with self.assertRaisesRegex(ValueError,'repeats'):validate_verdict(report,plan,'draft')

    def test_geometry_programs_replay_without_a_model(self):
        layout={'parts':[{'id':'shaft','group':'mechanism','at':[0,0,0]}],'groups':[{'id':'mechanism'}],'unitScale':{'sceneUnitsPerSourceUnit':.01}}
        code="rod('shaft',[0,0,0],[1,1,1],0.2,'steel');animate('shaft',t=>({at:[0,t,0]}),8);"
        group=compile_group(layout,'mechanism',code)
        model=combine(layout,{'mechanism':group})
        test_path=ROOT/'scripts/check-authorship.py'
        spec=importlib.util.spec_from_file_location('asset3d_replay',test_path);replay=importlib.util.module_from_spec(spec);spec.loader.exec_module(replay)
        record={'mode':'model-programs','provider':'fixture','model':'fixture','groups':{'mechanism':'r'},
                'geometrySHA256':fingerprint({k:model.get(k) for k in replay.FIELDS})}
        model.update(authorship=record,construction={'version':1,'layout':layout,'programs':{'mechanism':{'receipt':'r','code':code}}})
        self.assertEqual(replay.replay(model)['parts'],1)
        model['parts'][0]['pieces'][0]['size'][0]=2
        with self.assertRaisesRegex(ValueError,'differs'):replay.replay(model)
        with self.assertRaises(ValueError):compile_group(layout,'mechanism',"require('node:fs')")

    def test_layout_math_and_frozen_phase_zero(self):
        api=ROOT/'scripts/compile-layout.cjs'
        code="""
        group('g','Machine');
        landmark('socket',[0,0,0]);
        part('base','Base','Holds the assembly.',landmark('socket'),'g','fixed socket',{shell:true});
        const t=solve1D(x=>x*x-4,1,3);
        const q=quatBetween([1,0,0],[0,1,0]);
        const d=quatRotate(q,[t,0,0]);
        const rot=quatEulerXYZ(quatMul(q,quatAxis([1,0,0],0)));
        dim('zAngle',rot[2]);
        part('pin','Pin','Slides in the socket.',d,'g','shaft',{motion:{kind:'slide',axis:'x',amplitude:1,phase:.25}});
        out.stages=['Rest','Stroke'];
        """
        tests=[{'id':'first-position','kind':'reading','a':{'part':'pin','axis':'x'},'phases':[0],'range':[.999,1.001]},
               {'id':'socket-spacing','kind':'span','a':{'between':[{'part':'pin'},{'part':'base'}]},'range':[2.235,2.237]}]
        def run(program,checks):
            payload={'inputs':{'unitScale':{'sceneUnitsPerSourceUnit':1},'source':{},'inspection':{'tests':checks}},'code':program}
            return subprocess.run(['node',str(api)],input=json.dumps(payload),capture_output=True,text=True)
        good=run(code,tests)
        self.assertEqual(good.returncode,0,good.stderr)
        self.assertAlmostEqual(json.loads(good.stdout)['dimensions']['zAngle'],90)
        guided=code+"out.steps=[{title:'Fit the pin',description:'Slide the pin into its socket.',phase:0,cutThrough:.4,focus:'pin'}];"
        self.assertEqual(run(guided,tests).returncode,0)
        self.assertIn('cutThrough must be a number',run(guided.replace('cutThrough:.4',"cutThrough:'pin'"),tests).stderr)
        tests[1]['range']=[1.999,2.001]
        bad=run(code,tests)
        self.assertNotEqual(bad.returncode,0)
        self.assertIn('socket-spacing',bad.stderr)

    def test_unknown_geometry_owner_has_actionable_error(self):
        layout={'parts':[{'id':'mounted','group':'structure','at':[0,0,0]},{'id':'base','group':'structure','at':[0,0,0]}],'groups':[{'id':'structure'}],'unitScale':{'sceneUnitsPerSourceUnit':1}}
        with self.assertRaisesRegex(ValueError,'Unknown physical part bolt.+mounted'):
            compile_group(layout,'structure',"body('bolt','box',[0,0,0],[1,1,1],'steel');")

    def test_coplanar_roller_chain_rejects_intersecting_strands(self):
        drawing={'unitScale':{'sceneUnitsPerSourceUnit':1},'parts':[{'id':'belt','group':'drive','at':[0,0,0]}]}
        program="rollerCircuit('belt','path',[{at:[0,0,0],teeth:20,winding:1},{at:[3,0,0],teeth:20,winding:SIGN}],.1,.03,.04,20);"
        valid=compile_group(drawing,'drive',program.replace('SIGN','1'))
        self.assertEqual(valid['tracks']['path']['segments'],80)
        with self.assertRaisesRegex(ValueError,'crosses itself'):
            compile_group(drawing,'drive',program.replace('SIGN','-1'))
        offset=program.replace('SIGN','1').replace('[3,0,0]','[3,0,.1]')
        with self.assertRaisesRegex(ValueError,'must share a plane'):
            compile_group(drawing,'drive',offset)
        def limit(degrees):return offset.replace(',20);',',20,{maxLateralAngle:'+str(degrees)+'});')
        fitted=compile_group(drawing,'drive',limit(2))['tracks']['path']
        self.assertEqual({round(p[2],6) for p in fitted['points']},{0,.1})
        with self.assertRaisesRegex(ValueError,'lateral angle'):
            compile_group(drawing,'drive',limit(1))

    def test_world_grid_preserves_open_hole_and_closes_cut_faces(self):
        drawing={'unitScale':{'sceneUnitsPerSourceUnit':.1},'parts':[{'id':'slab','group':'structure','at':[4,0,2]}]}
        program="""surfaceGrid('slab',3,3,(u,v)=>offsetUnits([4,0,2],[30*u,0,30*v]),'steel',
            {thickness:fromUnits(2),omit:(u,v)=>u>1/3&&u<2/3&&v>1/3&&v<2/3});"""
        piece=compile_group(drawing,'structure',program)['pieces']['slab'][0]
        vertices,faces=piece['vertices'],piece['faces']
        self.assertEqual(min(v[1] for v in vertices),-.2)
        self.assertEqual(max(v[0] for v in vertices),3)
        edges={}
        for face in faces:
            for a,b in zip(face,face[1:]+face[:1]):
                edges[(a,b)]=edges.get((a,b),0)+1
            points=[vertices[i] for i in face]
            if all(p[1]==0 for p in points):
                center=[sum(p[k] for p in points)/3 for k in (0,2)]
                self.assertFalse(all(1<x<2 for x in center))
        self.assertTrue(all(n==1 and edges.get((b,a))==1 for (a,b),n in edges.items()))
        slope="surfaceGrid('slab',2,2,(u,v)=>[4+u,3+u,2+v],'steel',{bottomY:2});"
        raised={**drawing,'parts':[{**drawing['parts'][0],'at':[4,2,2]}]}
        vertices=compile_group(raised,'structure',slope)['pieces']['slab'][0]['vertices']
        self.assertEqual([v[1] for v in vertices[9:]],[0]*9)
        with self.assertRaisesRegex(ValueError,'below every sampled'):
            compile_group(raised,'structure',slope.replace('bottomY:2','bottomY:3.1'))

    def test_unit_drawing_uses_named_world_anchors_once(self):
        drawing={'unitScale':{'sceneUnitsPerSourceUnit':.005},'landmarks':{'fixture':[2,3,0]},
                 'parts':[{'id':'beam','group':'structure','at':[2,3,0]}]}
        code="""drawForms('beam',[{id:'rib',shape:'rod',a:[0,0,-50],b:[0,0,50],diameter:9},
              {id:'seat',shape:'sweep',axis:'x',stations:[[-10,3,4],[10,3,4]]}],{origin:'fixture',mat:'steel'});"""
        parts=compile_group(drawing,'structure',code)['pieces']['beam']
        self.assertEqual(parts[0]['size'],[.045,.5,.045])
        self.assertEqual(parts[0]['at'],[0,0,0])
        self.assertEqual(parts[1]['featureName'],'seat')

    def test_fitted_members_share_the_source_datum_and_replay(self):
        task={'subject':'A supported rail','group':'rails','sourceUnit':'mm','source':{'sources':SOURCES},
              'localLandmarks':{'socket':[0,0,0],'end':[30,0,0]}}
        drawing={'unitScale':{'sceneUnitsPerSourceUnit':.01},'parts':[{'id':'bar','at':[4,0,0],'group':'rails'}]}
        def reply(author,stage,instructions,context,budget,check,**options):
            if stage=='register-profile-members':
                value={'joints':[{'id':'splice','at':[15,0,0]}], 'members':[
                    {'id':a,'start':b,'end':c,'material':'steel','color':'#787878','side':[0,0,1]}
                    for a,b,c in [('first','socket','splice'),('second','splice','end')]]}
            else:value={'startRadii':[3,2],'interior':[],'endRadii':[3,2]}
            check(value)
            return value,fingerprint([stage,context])
        def compile_reply(reply):return compile_group(drawing,'rails',reply['code'])
        with tempfile.TemporaryDirectory() as folder,patch('author_geometry.ask',side_effect=reply):
            author=Author('host','test-author','',Path(folder))
            program,key=write_fitted_profiles(author,'bar',task,'Check the splice',compile_reply)
            parts=compile_reply(program)['pieces']['bar']
            self.assertAlmostEqual(max(v[0] for v in parts[0]['vertices']),.15)
            self.assertAlmostEqual(min(v[0] for v in parts[1]['vertices']),.15)
            self.assertEqual(group_checkpoint(author,task['source'],'rails',key,['bar'])['code'],program['code'])
            with self.assertRaisesRegex(ValueError,'different physical parts'):
                group_checkpoint(author,task['source'],'rails',key,['housing'])

    def test_small_flat_boxes_keep_physical_size_and_opacity_after_batching(self):
        drawing={'unitScale':{'sceneUnitsPerSourceUnit':1},'parts':[{'id':'sample','at':[0,0,0],'group':'lab'}]}
        code="batch('sample',()=>{for(const alpha of [.3,.9])body('layer','box',[0,0,0],[.04,.02,.03],'water',[0,0,0],{opacity:alpha,bevelSegments:0});});"
        pieces=compile_group(drawing,'lab',code)['pieces']['sample']
        self.assertEqual([p['opacity'] for p in pieces],[.3,.9])
        for p in pieces:
            self.assertEqual(len(p['faces']),12)
            for i,span in enumerate([.04,.02,.03]):
                self.assertAlmostEqual(max(v[i] for v in p['vertices'])-min(v[i] for v in p['vertices']),span)

    def test_instrument_precision_preserves_distinct_states(self):
        script=(ROOT/'assets/dials.js').read_text()+"""
          const meter={min:0,max:2,samples:[[0,1.0913],[1,1.130]]};
          const precise={...meter,decimals:3};
          console.log(JSON.stringify([meter,precise].map(m=>m.samples.map(([,v])=>AssemblyDial.formatReading(m,v)))));"""
        result=subprocess.run(['node'],input=script,capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(result.stdout),[['1.09','1.13'],['1.091','1.130']])

    def test_compiled_motion_rejects_a_reversed_transmission(self):
        code="""group('s','drive');part('a','Rotor','Carries the wheel.',[0,0,0],'s','rim',{motion:{kind:'spin',axis:'z',rate:-1}});
        part('b','Axle','Supports the shaft.',[0,0,0],'s','axle',{shell:true});
        joint('a','b',[0,0,0]);out.stages=['Drive'];out.motionSolved=true;"""
        test={'id':'forward-turns','kind':'turns','part':'a','axis':'z','range':[.99,1.01]}
        data={'code':code,'inputs':{'source':{},'unitScale':{'sceneUnitsPerSourceUnit':1},'inspection':{'tests':[test]}}}
        def run():
            return subprocess.run(['node',str(ROOT/'scripts/compile-layout.cjs')],input=json.dumps(data),text=True,capture_output=True)
        wrong=run()
        self.assertNotEqual(wrong.returncode,0)
        self.assertIn('forward-turns',wrong.stderr)
        test['range']=[-1.01,-.99]
        right=run()
        self.assertEqual(right.returncode,0,right.stderr)

    def test_local_profile_measures_only_the_fitted_member(self):
        layout={'unitScale':{'sceneUnitsPerSourceUnit':1},'parts':[{'id':'beam','at':[0,0,0],'group':'rails'}]}
        profile={'id':'rail-thickness','kind':'section-span','a':{'part':'beam'},'at':[0,0,0],
                 'normal':[1,0,0],'direction':[0,1,0],'radius':.5,'phases':[0],'range':[.29,.31]}
        spec={'tests':[profile],'proportions':[]}
        code="body('beam','box',[0,0,0],[3,.3,.2],'steel');body('beam','box',[0,2,0],[3,1,1],'steel');"
        compile_group(layout,'rails',code,spec)
        with self.assertRaisesRegex(ValueError,'rail-thickness'):
            compile_group(layout,'rails',code.replace('3,.3,.2','3,.03,.2'),spec)
