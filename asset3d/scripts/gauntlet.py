"""Run reference measurements, render evidence, and repair or stop before publication."""
from copy import deepcopy
from pathlib import Path
import hashlib
import json
import os
import sys
import subprocess
import tempfile

from inspection import validate_plan, validate_sources, validate_verdict
from interchange import file_lock
from providers import Author

SCRIPTS=Path(__file__).resolve().parent
GUIDE=(SCRIPTS.parent/'references'/'inspection.md').read_text(encoding='utf-8')


def write_json(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,mode='w',encoding='utf-8',delete=False) as f:
        json.dump(value,f,ensure_ascii=False,indent=2,allow_nan=False)
    os.replace(f.name,path)


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()).hexdigest()


def compact_meshes(value, summarize_samples=False):
    """Retain every piece and transform without sending triangulation tables to a text model."""
    if isinstance(value,list):return [compact_meshes(v,summarize_samples) for v in value]
    if not isinstance(value,dict):return value
    result={}
    for key,data in value.items():
        if key in ("vertices","faces","construction"):continue
        if summarize_samples and key in ("frames","points","path","samples") and isinstance(data,list) and len(data)>12 and all(isinstance(row,list) for row in data):
            result[key+"Evidence"]={"count":len(data),"examples":[data[round(i*(len(data)-1)/4)] for i in range(5)],
                                    "min":[min(column) for column in zip(*data)],"max":[max(column) for column in zip(*data)]}
        else:
            result[key]=compact_meshes(data,summarize_samples)
    if value.get("shape")=="mesh" and value.get("vertices"):
        xyz=list(zip(*value["vertices"]))
        result["meshEvidence"]={"vertices":len(value["vertices"]),"triangles":len(value["faces"]),
                                "localMin":[min(v) for v in xyz],"localMax":[max(v) for v in xyz]}
    return result


def obtain_reference(author, subject, existing=None, scene=None):
    host=Author("host","reference-research","",author.work)
    from author_geometry import questions
    survey,query_key=questions(author,subject)
    task={"subject":subject,"searchRequestedByAuthor":survey,"existing":{k:v for k,v in (existing or {}).items() if k!="rig"},"contract":GUIDE}
    if scene:
        task["partIndex"]=[{"id":p["id"],"pieces":[s.get("shape") for s in p.get("pieces",[])]} for p in scene["parts"]]
    directions=("Research the specified variant yourself. Open a manufacturer geometry table and orthographic illustration, "
                "lab manual and apparatus drawing, atlas or micrograph, or geologic map/section as appropriate. Use the supplied "
                "drawing if present. Recover two independently sourced proportion measurements, their units and locators, and "
                "the operating law or sequence. For a scaled figure record the two measured segments. Return a reference JSON object "
                "with verified facts, scope and sources (title and public URL or supplied document identifier). Include raw source observations, source data rows and figure locators. The selected author will build the inspection plan. "
                "For locally available comparison images, give an absolute file path under figures. Keep working sources in "
                "the authoring workspace. If evidence is unavailable, return {\"missing\":\"the specific unavailable datum\"}.")
    raw,_=host.complete("reference-research",[{"role":"system","content":directions},{"role":"user","content":json.dumps(task)}],{"type":"json_object"},6000)
    result=json.loads(raw)
    if result.get("missing"):raise ValueError("Reference evidence needed. "+str(result["missing"]))
    if not result.get("facts") or not result.get("scope") or not result.get("sources"):
        raise ValueError("The reference needs facts, scope and sources")
    if result.get("inspection"):validate_plan(result["inspection"],result["sources"])
    validate_sources(result["sources"])
    # Retain tables or figure observations using the names the researcher and model chose.
    excluded={"rig","authorship","construction","inspectionReview","resumeLayout","geometryAuthorship"}
    return {**(existing or {}),**{k:v for k,v in result.items() if k not in excluded}}


def reference_plan(reference):
    plan=reference["inspection"]
    validate_plan(plan,reference["sources"])
    return deepcopy(plan)


def upstream_correction(author, scene, folder, failures, verify):
    host=Author("host","source-repair","",author.work)
    target=folder/"corrected.scene"
    task={"draft":str(folder/"draft.scene"),"write":str(target),"findings":failures,"evidence":str(folder)}
    instruction=("Use the source-linked proportions and reference notes to correct the failed geometry or physical model. "
                 "Inspect the private draft and any rendered views. Write a new native scene at the given destination. "
                 "Keep the frozen inspection plan, source evidence and original operating constraints. Adjust the actual mesh, "
                 "placement, rig or physical representation. Return {\"correction\":\"specific change and its source\"} as a JSON "
                 "object with one correction string, or {\"missing\":\"specific additional evidence needed\"}.")
    raw,_=host.complete("geometry-repair",[{"role":"system","content":instruction},{"role":"user","content":json.dumps(task)}],{"type":"json_object"},800)
    report=json.loads(raw)
    if report.get("missing"):raise ValueError("Reference evidence needed. "+str(report["missing"]))
    if not report.get("correction") or not target.is_file():raise ValueError("Complete the source-based correction at "+str(target))
    draft=json.loads(target.read_text(encoding="utf-8"))
    if any(draft.get(k)!=scene.get(k) for k in ("inspection","sources","comparisonFigures","scope")):
        raise ValueError("The geometric repair must preserve the frozen reference baseline")
    if not all(c in draft.get("checks",[]) for c in scene.get("checks",[])):raise ValueError("Keep the source-based operating checks")
    draft.pop("inspectionReview",None)
    draft.pop("physicalInventory",None)
    verify(draft)
    return draft


def reference_figures(reference, directory, scene, cache):
    files=[]
    info=[]
    for row in reference.get("figures",[]):
        idx=row.get("source")
        if type(idx) is not int or not 0<=idx<len(scene.get("sources",[])) or not row.get("locator"):
            raise ValueError("Name a source and figure locator for each visual comparison")
        file=(directory/row["file"]).resolve()
        body=file.read_bytes()
        if len(body)>12*1024*1024 or not body.startswith((b"\xff\xd8",b"\x89PNG\r\n\x1a\n")):
            raise ValueError("Use a local comparison figure in JPEG or PNG format, up to 12 MB")
        sha=hashlib.sha256(body).hexdigest()
        library=cache/'reference-figures'
        library.mkdir(parents=True,exist_ok=True)
        target=library/sha
        if not target.is_file():
            with tempfile.NamedTemporaryFile(dir=library,delete=False) as copy:
                copy.write(body)
            os.replace(copy.name,target)
        files.append(target)
        info.append({"source":idx,"locator":row["locator"],"sha256":sha})
    if info:scene["comparisonFigures"]=info
    elif scene.get("comparisonFigures"):
        for figure in scene["comparisonFigures"]:
            sha=figure["sha256"]
            if not isinstance(sha,str) or len(sha)!=64 or any(c not in '0123456789abcdef' for c in sha):
                raise ValueError("Invalid reference figure fingerprint")
            target=cache/'reference-figures'/sha
            if not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest()!=sha:return []
            files.append(target)
    return files


def measure(scene_file):
    result=subprocess.run(['node',str(SCRIPTS/'measure.cjs'),str(scene_file)],capture_output=True,text=True,timeout=1800)
    if result.returncode not in (0,1) or not result.stdout.strip():
        raise ValueError('Could not measure the model. '+result.stderr[-1000:])
    return json.loads(result.stdout)


def prepare_explosion(scene, author=None, findings=()):
    view=scene["view"]
    plan=scene.get("inspection",{})
    geometry=digest([view.get("cameraDirection"),{k:scene.get(k) for k in
        ("parts","tracks","instruments","drives","period","playback")}])
    existing=view.get("explosion") or {}
    explicit=plan.get("explodedLayout")
    def use(layout):
        if layout.get("version")!=2:
            raise ValueError("A new exploded layout needs full-size continuous paths (version 2)")
        view["explosion"]={**layout,"geometryFingerprint":geometry}
    if not findings:
        if explicit:
            use(explicit)
            return
        if existing.get("version")==2 and existing.get("geometryFingerprint",geometry)==geometry:
            use(existing)
            return
        result=subprocess.run(["node",str(SCRIPTS/"measure.cjs"),"--fit-explosion"],
                              input=json.dumps(scene),text=True,capture_output=True,timeout=300)
        if result.returncode==0:
            use(json.loads(result.stdout))
            return
        findings=[{"fit":result.stderr[:1600]}]
    if author is None:
        raise ValueError("An authored withdrawal path is needed. "+str(findings)[:1200])
    # The selected author chooses physical interfaces. The host retrieves sources and
    # runs geometry probes using the original scene, just as it does for source research.
    folder=author.work/"withdrawal"/digest([geometry,findings,explicit,existing.get("parts")])
    file=folder/"draft.scene"
    write_json(file,scene)
    index={p["id"]:[g.get("featureName",g.get("shape")) for g in p["pieces"]] for p in scene["parts"]}
    instructions=("Plan real disassembly or a geological/biological section from these sources, surface names and failures. "
        "Return a JSON object with probes (moving part IDs, against if needed, signed unit direction, travel in scene units), "
        "an order of withdrawal, and any smallest necessary compounds with their physical reason. Specify opening, "
        "unthreading, pressure release or articulation when necessary. Identify impossible source geometry to repair. "
        "All other parts stay continuously present at full size. Never authorize pass-through for an invalid starting assembly.")
    task={"title":scene["title"],"scope":scene["scope"],"sources":scene["sources"],"pieces":index,"findings":findings}
    memo=folder/"author-plan.json"
    if not memo.exists():
        raw,cut=author.complete("withdrawal-plan",[{"role":"system","content":instructions},{"role":"user","content":json.dumps(task)}],{"type":"json_object"},3200)
        if cut:raise ValueError("The withdrawal plan was incomplete. "+str(file))
        write_json(memo,json.loads(raw))
    proposal=json.loads(memo.read_text(encoding="utf-8"))
    outputs=[]
    for i,probe in enumerate(proposal.get("probes",[])[:24]):
        if not isinstance(probe,dict):continue
        query=folder/f"probe-{i}.json"
        write_json(query,probe)
        run=subprocess.run(["node",str(SCRIPTS/"measure.cjs"),"--probe-withdrawal",str(file),str(query)],capture_output=True,text=True,timeout=180)
        outputs.append(json.loads(run.stdout) if run.returncode==0 else {"error":run.stderr[:700]})
    facts=folder/"probes.json"
    write_json(facts,outputs)
    target=folder/"withdrawal.json"
    request={"draft":str(file.resolve()),"authorPlan":str(memo.resolve()),"measurements":str(facts.resolve()),"write":str(target.resolve()),
             "findings":findings,"inspector":str((SCRIPTS/"measure.cjs").resolve())}
    host=Author("host","withdrawal-tools","",author.work)
    raw,_=host.complete("withdrawal-evidence",[{"role":"system","content":
        "Run the reported probes and any necessary additional ones. Open the reference. Verify each initial fit and the geometry of its signed release. Use the selected author's physical service instructions. "
        "Write the complete version 2 layout (stops, paths, clearance and documented seats/compounds) in the requested file. "
        'Run --check-explosion on a private copy with that layout, repair and repeat. Return {"ready":true}'
        " when the file passes, or a JSON object with geometryRepair describing the specific impossible mesh, its part ID, and source correction. A separated group must remain independently inspectable."},
        {"role":"user","content":json.dumps(request)}],{"type":"json_object"},1000)
    result=json.loads(raw)
    if result.get("geometryRepair"):
        return {"id":"physical-withdrawal","pass":False,"correction":result["geometryRepair"]}
    if result.get("ready") is not True or not target.exists():raise ValueError("Incomplete withdrawal evidence at "+str(folder))
    use(json.loads(target.read_text(encoding="utf-8")))
    if explicit:plan["explodedLayout"]=deepcopy(view["explosion"])


def visuals(author, folder, scene_file, runtime):
    if not (folder/'views.json').is_file():
        page=folder/'runtime.js'
        page.write_text(runtime,encoding='utf-8')
        result=subprocess.run(['node',str(SCRIPTS/'review-views.mjs'),str(scene_file),str(page),str(folder)],
                              capture_output=True,text=True,timeout=600)
        if result.returncode:raise ValueError('Could not render review views. '+result.stderr[-1200:])
        (folder/'capture.html').unlink(missing_ok=True)
        page.unlink(missing_ok=True)
    views=json.loads((folder/'views.json').read_text())
    images=[folder/'views.jpg']+[folder/(v['id']+'.jpg') for v in views if v['id'] in ('assembled','phase-b') or 'radius' in v]
    if not all(f.is_file() and f.stat().st_size>500 for f in images):raise ValueError('Incomplete review captures in '+str(folder))
    return views,images


def review_images(author, folder, scene, witness, measures, views, images):
    task={'draft':witness,'subject':scene['title'],'scope':scene['scope'],'sources':scene['sources'],
          'expectations':scene['inspection']['features'],'measurements':measures,'referenceFigures':scene.get('comparisonFigures',[]),
          'imageOrder':[p.name for p in images],
          'views':[{'id':v['id'],'phase':v['cycle'],'stage':v.get('stage'),'readings':v.get('readings',{})} for v in views]}
    messages=[{'role':'system','content':(SCRIPTS/'visual_prompt.txt').read_text()},
              {'role':'user','content':json.dumps(task,ensure_ascii=False)}]
    chosen=author
    host=Author('host','host','',author.work)
    if (folder/'use-host-vision').exists():chosen=host
    for attempt in range(4):
        try:
            raw,cut=chosen.complete('visual-review',messages,{'type':'json_object'},4200,images)
        except ValueError as exc:
            detail=str(exc).lower()
            incompatible=any(w in detail for w in ('image','vision','multimodal','mmproj','content must be a string'))
            if chosen.provider=='host' or not incompatible:raise
            (folder/'use-host-vision').touch()
            chosen=host
            raw,cut=chosen.complete('visual-review',messages,{'type':'json_object'},4200,images)
        try:
            if cut:raise ValueError('Return concise observations for the complete scene')
            text=raw.strip()
            if text.startswith('```') and text.endswith('```'):text=text.split('\n',1)[1][:-3].strip()
            verdict=json.loads(text)
            validate_verdict(verdict,scene['inspection'],witness)
            verdict['reviewer']={'provider':chosen.provider,'model':chosen.model}
            return verdict
        except (ValueError,KeyError,TypeError) as error:
            if attempt==3:raise ValueError('Visual review response is incomplete. '+str(error)) from error
            messages.extend([{'role':'assistant','content':raw[:14000]},{'role':'user','content':str(error)+'. Reinspect the images and return the complete review.'}])
            if attempt==2 and chosen.provider!='host':
                chosen=host
                (folder/'use-host-vision').touch()


def review(scene, author, runtime, design, apply_edits, verify, physical_review=None, fixed=None, figures=()):
    scene=deepcopy(scene)
    previous=scene.pop('inspectionReview',None)
    rules=hashlib.sha256(runtime.encode())
    for filename in ('gauntlet.py','inspection.py','measure.cjs','mesh-distance.cjs','mesh-islands.cjs','section-span.cjs','explosion-inspection.cjs','withdrawal.cjs','swept-mesh.cjs','review-views.mjs','visual_prompt.txt'):
        rules.update((SCRIPTS/filename).read_bytes())
    plan=scene['inspection']
    validate_plan(plan,scene['sources'],scene.get('playback','loop'))
    seen=set();escalated=False
    pending_withdrawal=[]
    for attempt in range(5):
        issue=prepare_explosion(scene,author,pending_withdrawal)
        pending_withdrawal=[]
        if issue:
            if scene.get("authorship",{}).get("mode")!="model-programs":raise ValueError(str(issue))
            import author_geometry
            scene=author_geometry.repair(author,scene,[issue],verify,[])
            if physical_review:physical_review(scene)
            previous=None
            continue
        witness=digest([rules.hexdigest(),scene])
        folder=author.work/'inspection'/witness
        folder.mkdir(parents=True,exist_ok=True)
        file=folder/'draft.scene'
        write_json(file,scene)
        repeated=witness in seen
        seen.add(witness)
        correction_images=[]
        with file_lock(folder/'review.lock'):
            measures=measure(file)
            write_json(folder/'measurements.json',measures)
            failures=[m for m in measures if not m['pass']]
            verdict=None
            receipt=folder/'verdict.json'
            if not failures:
                if isinstance(previous,dict) and previous.get('draft')==witness:verdict=previous
                elif receipt.exists():verdict=json.loads(receipt.read_text())
                else:
                    views,images=visuals(author,folder,file,runtime)
                    if scene.get("comparisonFigures") and not figures:
                        raise ValueError("This revised model needs its source figure for visual comparison. Supply its original reference JSON with --reference.")
                    verdict=review_images(author,folder,scene,witness,measures,views,[*images,*figures])
                    write_json(receipt,verdict)
                validate_verdict(verdict,plan,witness)
                if verdict['verdict']=='pass':
                    scene['inspectionReview']=verdict
                    return scene
                failures=[r for r in verdict['observations'] if r['result']=='revise']
            if failures and scene.get('authorship',{}).get('mode')=='model-programs':
                try:
                    _,photos=visuals(author,folder,file,runtime)
                    correction_images=[*photos[:3],*figures]
                except ValueError as capture_error:
                    failures.append({'renderEvidence':str(capture_error)})
        findings=json.dumps(failures,ensure_ascii=False)
        print('Review requires revision. '+findings[:800]+'  '+str(folder),file=sys.stderr)
        if any(row.get("id") in ("exploded-positions","exploded-travel") for row in failures) and not repeated:
            pending_withdrawal=failures
            previous=None
            continue
        if attempt==4 or (escalated and repeated):
            raise ValueError('A corrected draft still fails independent review. Unresolved findings: '+findings[:1500]+'  '+str(folder))
        if scene.get('authorship',{}).get('mode')=='model-programs':
            if repeated:raise ValueError('The selected author reproduced the same failing geometry. '+str(folder))
            import author_geometry
            scene=author_geometry.repair(author,scene,failures,verify,correction_images)
            if physical_review:physical_review(scene)
            previous=None
            continue
        if repeated or attempt==3:
            scene=upstream_correction(author,scene,folder,failures,verify)
            if physical_review:physical_review(scene)
            previous=None;escalated=True;continue
        edits_file=folder/'repair.json'
        def corrected(report):
            draft=apply_edits(scene,report)
            if draft.get('checks')!=scene.get('checks'):raise ValueError('Retain the existing independent operating checks')
            if fixed:
                for p in draft['parts']:
                    if p['id'] in fixed and p['pieces']!=fixed[p['id']]:
                        raise ValueError('Reference geometry is fixed for '+p['id']+'. Correct the source rig and rerun.')
            draft.pop('physicalInventory',None)
            verify(draft)
            if draft['parts']==scene['parts'] and all(draft.get(k)==scene.get(k) for k in ('period','drives','tracks','instruments','finishes','view','stages')):
                raise ValueError('The repair did not change the model')
            return draft
        if edits_file.exists():
            patch=json.loads(edits_file.read_text())
        else:
            context={'findings':failures,'editable_scene':compact_meshes(scene),'evidence_directory':str(folder)}
            try:
                patch=design(author,'repair.txt',json.dumps(context,ensure_ascii=False),corrected,6500)
            except (ValueError,RuntimeError) as exc:
                if escalated:raise
                scene=upstream_correction(author,scene,folder,[*failures,{"repairError":str(exc)}],verify)
                if physical_review:physical_review(scene)
                previous=None;escalated=True;continue
            write_json(edits_file,patch)
        scene=corrected(patch)
        if physical_review:physical_review(scene)
        previous=None

    raise ValueError("The selected author could not resolve the physical withdrawal after five revisions")
