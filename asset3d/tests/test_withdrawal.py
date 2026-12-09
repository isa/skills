import copy
import json
from pathlib import Path
import subprocess
import unittest

from test_inspection import CUBE, FACES, ROOT, fixture

SCRIPTS = ROOT / "scripts"


def measure(scene, *flags):
    result = subprocess.run(["node", str(SCRIPTS / "measure.cjs"), *flags],
                            input=json.dumps(scene), text=True, capture_output=True)
    if result.returncode not in (0, 1) or not result.stdout.strip():
        raise AssertionError(result.stderr)
    return json.loads(result.stdout)


def path(scene, rows):
    scene["view"] = {"cameraDirection": [0, 0, 1], "explosion": {
        "version": 2, "clearance": .05, "stops": [0, 1],
        "parts": {k: {"path": [[0, 0, 0], v], "offset": v} for k, v in rows.items()}}}
    return scene["view"]["explosion"]


class WithdrawalTests(unittest.TestCase):
    def test_full_size_at_every_sample_and_same_path_on_return(self):
        source = """
          const assert=require('node:assert/strict'), E=require('./assets/explosion.js');
          const s={view:{explosion:{version:2,stops:[0,.4,1],parts:{
            wheel:{path:[[0,0,0],[1,0,0],[1,2,0]],offset:[1,2,0]}}}}};
          const p=E.entry(s,{id:'wheel'}), n=500;
          const values=Array.from({length:n+1},(_,i)=>E.displacement(p,i/n));
          for(let i=n;i>=0;i--){
            assert.equal(E.visibility(p,i/n),1);
            assert.deepEqual(E.displacement(p,i/n),values[i]);
            if(i)assert(Math.hypot(...values[i].map((v,k)=>v-values[i-1][k]))<.014);
          }
          const before=E.displacement(p,.4-.00001), after=E.displacement(p,.4+.00001);
          assert(Math.hypot(...after.map((v,k)=>v-before[k]))<1e-10);
        """
        subprocess.run(["node", "-e", source], cwd=ROOT, check=True)

    def test_live_operating_phase_can_block_a_clear_reference_route(self):
        scene = fixture()
        a, b = scene["parts"]
        a.update(at=[-3, 0, 0], pieces=[{**CUBE, "size": [.02, .13, .2]}])
        b.update(at=[0, 1, 0], pieces=copy.deepcopy(a["pieces"]),
                 motion={"kind":"slide","axis":"y","amplitude":1,"rate":1})
        path(scene, {"housing":[6, 0, 0], "spindle":[0, 0, 0]})
        endpoint, route = measure(scene, "--check-explosion")
        self.assertTrue(endpoint["pass"])
        self.assertFalse(route["pass"])
        self.assertIn(.75, [f["phase"] for f in route["failures"]])
        self.assertNotIn(0, [f["phase"] for f in route["failures"]])

    def test_shortcuts_through_a_tiny_slider_window_fail(self):
        scene=fixture()
        scene["parts"][1].update(at=[-3,0,0])
        layout=path(scene,{"housing":[2,0,0],"spindle":[0,0,0]})
        layout["stops"]=[0,.9999,1]
        for step in layout["parts"].values():
            step["path"].insert(1,[0,0,0])
        endpoint,route=measure(scene,"--check-explosion")
        self.assertTrue(endpoint["pass"])
        self.assertFalse(route["pass"])
        self.assertIn("enough slider travel",route["failures"][0]["reason"])
        layout["stops"][1]=.5
        self.assertTrue(measure(scene,"--check-explosion")[1]["pass"])

    def test_immersed_tip_can_leave_only_its_original_volume(self):
        scene = fixture()
        tip, bath = scene["parts"]
        tip.update(at=[0,0,0], pieces=[{**CUBE, "size":[.1,.1,.1]}])
        bath.pop("motion")
        bath["at"] = [0,0,0]
        # Two distinct, closed volumes in the same physical mesh.
        cube = [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,.5,-.5],[-.5,.5,-.5],
                [-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]]
        vertices = cube + [[x+2,y,z] for x,y,z in cube]
        bath["pieces"] = [{"shape":"mesh","mat":"steel","vertices":vertices,
                           "faces":FACES+[[i+8 for i in face] for face in FACES]}]
        layout = path(scene, {"housing":[4,0,0],"spindle":[0,0,0]})
        seat = {"a":{"part":"housing","piece":0},"b":{"part":"spindle","piece":0},
                "direction":[1,0,0],"maxTravel":4,"reason":"Withdraw the initially immersed probe through the surface."}
        layout["seats"] = [seat]
        route = measure(scene, "--check-explosion")[1]
        self.assertFalse(route["pass"])
        self.assertGreater(min(f["along"][0] for f in route["failures"]), .35)
        bath["pieces"][0].update(vertices=cube,faces=FACES)
        self.assertTrue(measure(scene, "--check-explosion")[1]["pass"])
        seat["direction"] = [-1,0,0]
        self.assertFalse(measure(scene, "--check-explosion")[1]["pass"])

    def test_signed_datum_checks_both_sides_of_a_rotated_mesh(self):
        scene = fixture()
        scene["parts"][0].update(at=[2,3,0],rot=[0,0,90])
        scene["parts"][1].update(parent="housing",at=[2,0,0])
        scene["parts"][1].pop("motion")
        test={"id":"layer","kind":"side-of-plane","feature":"shaft-support","a":{"part":"spindle"},
              "plane":{"part":"housing","at":[.5,0,0],"normal":[1,0,0]},"phases":[.25],"range":[.99,2.01]}
        scene["inspection"]["tests"].append(test)
        self.assertTrue(next(r for r in measure(scene) if r["id"]=="layer")["pass"])
        test["range"]=[1.02,2.01]
        self.assertFalse(next(r for r in measure(scene) if r["id"]=="layer")["pass"])
