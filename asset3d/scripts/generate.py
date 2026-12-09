#!/usr/bin/env python3
"""Build a standalone assembly viewer and portable model pack with the current agent or a configured model."""
import argparse
import copy
import math
import hashlib
import io
import html
import json
import os
from pathlib import Path
import re
import sys
import subprocess
import tempfile
import unicodedata
import zipfile
from urllib import parse

sys.dont_write_bytecode = True
from interchange import exchange_files, file_lock
from providers import PROVIDERS, Author, HostReplyNeeded, choose_author, endpoint_url
import gauntlet
import author_geometry
from validate import FAMILIES, FINISHES, validate, validate_brief, physical_identity, validate_inventory

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SCRIPTS = ROOT / "scripts"


class GenerationError(RuntimeError):
    pass


def response_format(system_file):
    string = {"type":"string"}
    if system_file in ("rig_prompt.txt","labels.txt"):
        fields = {"id":string,"name":string,"why":string}
        if system_file=="rig_prompt.txt":
            fields["pieces"]={"type":"array","items":{"type":"object","additionalProperties":True}}
        item = {"type":"object", "properties":fields,
                "required":["id","name","why"],"additionalProperties":False}
        fields = {"summary":string,"parts":{"type":"array","items":item}}
    elif system_file=="review.txt":
        group={"type":"object","properties":{"first":{"type":"integer"},"last":{"type":"integer"},"basis":string},
               "required":["first","last","basis"],"additionalProperties":False}
        item={"type":"object","properties":{"id":string,"groups":{"type":"array","items":group}},
              "required":["id","groups"],"additionalProperties":False}
        fields = {"approved":{"type":"boolean"},"issue":string,"summary":string,"inventory":{"type":"array","items":item}}
    elif system_file=="brief.txt":
        fields={"family":{"type":"string","enum":sorted(FAMILIES)},"finish":{"type":"string","enum":sorted(FINISHES)}}
        for field,lo,hi in (("title",2,80),("summary",15,420),("design",12,1800)):
            fields[field]={"type":"string","minLength":lo,"maxLength":hi}
    else:
        return {"type":"json_object"}
    schema = {"type":"object","properties":fields,"required":list(fields),"additionalProperties":False}
    return {"type":"json_schema","json_schema":{"name":"asset3d_response","schema":schema}}


def design(author, system_file, task, check, budget):
    system_prompt = (SCRIPTS / system_file).read_text()
    messages = [{"role": "system", "content": system_prompt}, {"role": "user", "content": task}]
    key=gauntlet.digest([author.provider,author.base,author.model,messages,response_format(system_file)])
    memo=cache_dir()/"authoring"/(key+".json")
    if memo.is_file():
        value=json.loads(memo.read_text(encoding="utf-8"))
        try:
            check(value)
            return value
        except (ValueError,KeyError,TypeError,OverflowError):
            pass
    for attempt in range(3):
        content, truncated = author.complete(system_file, messages, response_format(system_file), budget)
        try:
            if truncated:
                raise ValueError("The JSON was truncated. Use concise fields and fewer secondary pieces.")
            raw = content.strip()
            fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw, re.I | re.S)
            obj = json.loads(fenced[1] if fenced else raw)
            if not isinstance(obj, dict):
                raise ValueError("Return a JSON object.")
            check(obj)
            gauntlet.write_json(memo,obj)
            return obj
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            if attempt == 2:
                raise GenerationError(f"The design failed validation after three attempts: {exc}") from exc
            print(f"Requesting a design correction ({exc})", file=sys.stderr)
            messages.extend([{"role": "assistant", "content": content[:30000]},
                             {"role": "user", "content": f"Fix this validation error and return the complete corrected JSON. {exc}"}])


def verify_assembly(scene):
    validate(scene)
    checker = subprocess.run(["node", str(ASSETS / "check.cjs")], input=json.dumps(scene), capture_output=True, text=True, timeout=45)
    if checker.returncode:
        raise ValueError(checker.stderr.strip()[:600])


def fingerprint():
    digest = hashlib.sha256()
    for name in ("brief.txt", "scene_prompt.txt", "review.txt", "repair.txt", "rig_prompt.txt", "labels.txt", "assemblies.py", "validate.py", "generate.py", "providers.py", "inspection.py", "gauntlet.py", "visual_prompt.txt", "author_geometry.py", "layout-program.txt", "layout-cad.js", "compile-layout.cjs", "evaluate-program.cjs", "program.txt", "evidence-plan.txt", "plan-audit.txt", "reference_evidence.py", "author-vm.cjs", "cad.js", "compile-group.cjs"):
        digest.update((SCRIPTS / name).read_bytes())
    for path in (SCRIPTS / "references.json", SCRIPTS / "microscope.json", ASSETS / "motion.js", ASSETS / "geometry.js", ASSETS / "check.cjs", SCRIPTS.parent / "references" / "inspection.md"):
        digest.update(path.read_bytes())
    return digest.hexdigest()


def cache_dir():
    if os.environ.get("ASSET3D_CACHE"):
        return Path(os.environ["ASSET3D_CACHE"]).expanduser()
    root = Path.home() / "Library" / "Caches" if sys.platform == "darwin" else Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    return root / "asset3d"


def publish_new(path, data):
    """Publish complete bytes only; another generator can win the same destination."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp_path = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            tmp_path.unlink(missing_ok=True)
            raise
    try:
        os.link(tmp_path, path)
        return True
    except FileExistsError:
        return False
    finally:
        tmp_path.unlink(missing_ok=True)


def apply_edits(scene, report):
    draft = copy.deepcopy(scene)
    edits = report.get("edits")
    if not isinstance(edits, list) or not 1 <= len(edits) <= 35:
        raise ValueError("Return 1–35 localized edits.")
    for edit in edits:
        path, op = edit.get("path", ""), edit.get("op")
        if not path.startswith("/") or op not in ("add", "replace", "remove"):
            raise ValueError("Each edit needs a JSON Pointer path and a supported op.")
        keys = [k.replace("~1", "/").replace("~0", "~") for k in path[1:].split("/")]
        if keys[0] not in ("parts", "checks", "stages", "period","drives","tracks","instruments","finishes","palette","view","playback"):
            raise ValueError("Edits must target scene geometry, checks or operating stages.")
        target = draft
        for key in keys[:-1]:
            target = target[int(key)] if isinstance(target, list) else target[key]
        key = keys[-1]
        if isinstance(target, list):
            index = len(target) if key == "-" and op == "add" else int(key)
            if index < 0 or index > len(target) or (op != "add" and index == len(target)):
                raise ValueError("Edit index is out of bounds at " + path)
            if op == "add":
                target.insert(index, edit["value"])
            elif op == "remove":
                del target[index]
            else:
                target[index] = edit["value"]
        else:
            if op != "add" and key not in target:
                raise ValueError("Missing edit path " + path)
            if op == "remove":
                del target[key]
            else:
                target[key] = edit["value"]
    return draft


def review_part_inventory(author,prompt,reference,facts,part):
    pid=part["id"]
    task={"subject":prompt,"part":part,"inclusiveIndices":[0,len(part["pieces"])-1],"facts":facts.get("facts"),
          "referenceFeatures":reference.get("inspection",{}).get("features",[])}
    def accepted(reply):
        if type(reply.get("approved")) is not bool:raise ValueError("Give an approval decision")
        if reply["approved"]:validate_inventory(reply.get("inventory"),{pid:len(part["pieces"])})
        elif not reply.get("issue"):raise ValueError("Identify the unsupported physical mesh and index")
    try:
        response,_=author_geometry.ask(author,"physical-part-inventory",
            (SCRIPTS/"review.txt").read_text()+"\nReview just this assigned part. The array position is the mesh index. Return exactly one inventory entry for this part if approved. "
            "Group consecutive physical repeats, including chain links, spokes, threads and molded lugs. The supplied last index is inclusive.",
            task,2000,check=accepted,response_format=response_format("review.txt"))
    except (ValueError,KeyError,TypeError):
        groups=[]
        for start in range(0,len(part["pieces"]),10):
            window={"mesh"+str(i):part["pieces"][i] for i in range(start,min(start+10,len(part["pieces"])))}
            fields={"approved":{"type":"boolean"},"issue":{"type":"string"},**{k:{"type":"string"} for k in window}}
            form={"type":"json_schema","json_schema":{"name":"identified_meshes","schema":{
                "type":"object","properties":fields,"required":list(fields),"additionalProperties":False}}}
            def check_bases(value):
                if type(value.get("approved")) is not bool:raise ValueError("Give an approval decision")
                if not value["approved"]:
                    if not value.get("issue"):raise ValueError("Name the physically unsupported mesh")
                    return
                validate_inventory([{"id":pid,"groups":[{"first":i,"last":i,"basis":value[key]}
                    for i,key in enumerate(window)]}],{pid:len(window)})
            bases,_=author_geometry.ask(author,"identify-indexed-meshes",
                "Inspect each supplied mesh and its reference. Explain the physical feature and function under its exact key. "
                "If any is extraneous or lacks a real counterpart, set approved to false and name it in issue. "
                "For an approved sheet, provide a specific physical basis for every key and leave issue empty.",
                {"subject":prompt,"part":pid,"purpose":part.get("why"),"meshes":window,"facts":facts.get("facts")},
                1600,check=check_bases,response_format=form)
            if not bases["approved"]:raise ValueError("Physical review: "+bases["issue"][:1400])
            for i,mesh_id in enumerate(window,start):
                if groups and groups[-1]["basis"]==bases[mesh_id]:groups[-1]["last"]=i
                else:groups.append({"first":i,"last":i,"basis":bases[mesh_id]})
        records=[{"id":pid,"groups":groups}]
        validate_inventory(records,{pid:len(part["pieces"])})
        return records
    if not response["approved"]:raise ValueError("Physical review: "+response["issue"][:1400])
    return response["inventory"]


def review_assembly(author,prompt,reference,candidate):
    verify_assembly(candidate)
    expected={p["id"]:len(p["pieces"]) for p in candidate["parts"]}
    ranges={k:[0,n-1] for k,n in expected.items()}
    compact=gauntlet.compact_meshes(candidate,summarize_samples=True)
    measured=subprocess.run(["node",str(SCRIPTS/"measure.cjs"),"--world-bounds"],
                            input=json.dumps(candidate),text=True,capture_output=True,check=True,timeout=90)
    bounds=json.loads(measured.stdout)
    for part in compact["parts"]:
        extents=bounds[part["id"]]
        if len(extents)!=len(part["pieces"]):
            raise ValueError("Measured world bounds must cover every mesh in "+part["id"])
        for piece,extent in zip(part["pieces"],extents):
            piece["assembledWorldMinMax"]=extent
    facts={k:v for k,v in author_geometry.source_data(reference).items() if k not in ("sourceExcerpts","researchReceipts")}
    evidence={"request":prompt,"reference":facts,"scene":compact,"inclusivePieceRanges":ranges}
    def check(report):
        if type(report.get("approved")) is not bool:
            raise ValueError("Return an approval decision.")
        if not report["approved"]:
            if not report.get("issue"):raise ValueError("Identify the piece and the physical correction it needs.")
            return
        if len(report.get("summary","").strip())<15:
            raise ValueError("Explain the actual working mechanism.")
        validate_inventory(report.get("inventory"),expected)
    def review_parts():
        physical=[]
        for part in compact["parts"]:
            physical.extend(review_part_inventory(author,prompt,reference,facts,part))
        overview={**compact,"parts":[{k:v for k,v in p.items() if k!="pieces"} for p in compact["parts"]]}
        def decision(reply):
            if type(reply.get("approved")) is not bool:raise ValueError("Give an approval decision")
            if reply["approved"] and len(reply.get("summary","").strip())<15:raise ValueError("Explain the working mechanism")
            if not reply["approved"] and not reply.get("issue"):raise ValueError("Name the physical assembly defect")
        audit,_=author_geometry.ask(author,"physical-assembly-review",
            "Review the assembly as a system using its checked piece-by-piece inventory, actual frames and constraints, and the cited facts. "
            "Reject physical or causal errors and identify the affected part. Return {approved:boolean,issue:string,summary:string}. "
            "On approval write the viewer's two-sentence introduction, up to 55 words. Name the physical input, what it directly drives, "
            "and the visible result. Distinguish transmitted power from motion imposed independently by another contact or experimental condition. "
            "Use ordinary part names, physical units and the source's proposed summary. Leave internal rates, part IDs and inspection results in the technical record.",
            {"request":prompt,"source":facts,"scene":overview,"inventory":physical},800,check=decision)
        # The source plan already contains the authored introduction. Retain its physical
        # explanation when the inventory reviewer returns a long technical assessment.
        if audit["approved"] and len(audit["summary"].split())>55 and reference.get("summary"):
            audit={**audit,"summary":reference["summary"]}
        return {**audit,"inventory":physical}
    if sum(expected.values())>120:
        report=review_parts()
    else:
        try:report=design(author,"review.txt",json.dumps(evidence,ensure_ascii=False),check,6400)
        except GenerationError:report=review_parts()
    if not report["approved"]:raise ValueError("Physical review: "+report["issue"][:1400])
    candidate["summary"]=report["summary"]
    candidate["physicalInventory"]=report["inventory"]


def reference_rig(author, subject, ref):
    # Exact CAD/profile pieces and reference-derived joints remain authoritative.
    rig = copy.deepcopy(ref["rig"])
    specs = rig["parts"]
    for part in specs:
        physical_identity(part)
    request_parts = []
    for spec in specs:
        compact = {k:v for k,v in spec.items() if k!="pieces"}
        if "pieces" in spec:
            compact["fixedGeometry"] = True
            compact["pieceCount"] = len(spec["pieces"])
        request_parts.append(compact)
    labels_only = all("pieces" in spec for spec in specs)
    assignment = {"subject":subject, "facts":ref["facts"], "parts":request_parts,
                  "stages":rig["stages"], "inspection":ref.get("inspection")}
    if not labels_only:
        assignment.update(finishes=rig.get("finishes",{}), geometryGrammar=(SCRIPTS/"scene_prompt.txt").read_text().split("Piece fields:",1)[1].split("Motion:",1)[0])
    task = json.dumps(assignment)
    def assemble(response):
        if not ref.get("summary") and (not isinstance(response.get("summary"),str) or len(response["summary"].strip())<15):
            raise ValueError("Explain the operating mechanism in two short sentences.")
        replies = {p["id"]:p for p in response["parts"]}
        if set(replies)!={p["id"] for p in specs} or len(replies)!=len(response["parts"]):
            raise ValueError("Supply one record per source part id.")
        scene = {k:copy.deepcopy(rig[k]) for k in ("period","stages","checks","drives","tracks","instruments","finishes","palette","playback") if k in rig}
        scene["parts"] = []
        for part in specs:
            reply = replies[part["id"]]
            result = {k:copy.deepcopy(v) for k,v in part.items() if k!="form"}
            result.setdefault("name",reply.get("name"))
            result.setdefault("why",reply.get("why"))
            result.setdefault("pieces",reply.get("pieces"))
            scene["parts"].append(result)
        scene["summary"] = ref.get("summary") or response["summary"]
        verify_assembly(scene)
        return scene
    reply = design(author,"labels.txt" if labels_only else "rig_prompt.txt",task,assemble,10000)
    return assemble(reply)


def make_scene(prompt, author, reference, reference_dir=None):
    brief_task = json.dumps({"request":prompt,"scope":reference.get("scope"),"sourceFacts":reference.get("facts")},ensure_ascii=False) if reference else prompt
    brief = design(author, "brief.txt", brief_task, validate_brief, 1200)
    directory=reference_dir or Path.cwd()
    if not reference:
        seed=json.loads((SCRIPTS/"references.json").read_text()).get(brief["family"],{})
        reference=gauntlet.obtain_reference(author,prompt,seed)
    reference=dict(reference)
    if "rig" not in reference:
        questions,query_key=author_geometry.questions(author,prompt)
        excerpts,source_key=author_geometry.read_sources(author,prompt,reference)
        reference.update(sourceQuestions=questions,sourceExcerpts=excerpts,researchReceipts=[q for q in (query_key,source_key) if q])

    if not reference.get("inspection"):
        evidence,receipt=author_geometry.plan(author,prompt,reference,directory)
        reference.update(evidence)
        reference["planReceipt"]=receipt
    reference["inspection"]=gauntlet.reference_plan(reference)
    if "rig" in reference:
        assembly=reference_rig(author,prompt,reference)
        assembly["authorship"]={"mode":"supplied-rig","model":author.model,"provider":author.provider,
                                "fixedParts":[p["id"] for p in reference["rig"]["parts"] if "pieces" in p]}
    else:
        assembly=author_geometry.construct(author,prompt,reference,directory,verify_assembly)
    for attempt in range(4):
        try:
            review_assembly(author,prompt,reference,assembly)
            break
        except ValueError as error:
            if "rig" in reference or attempt==3:raise
            assembly=author_geometry.repair(author,assembly,[{"physicalInventory":str(error)}],verify_assembly)
    assembly["inspection"]=reference["inspection"]
    assembly["title"]=brief["title"]
    assembly.update({k:reference[k] for k in ("sources","scope")})
    gauntlet.reference_figures(reference,directory,assembly,author.work)
    assembly.update({k: brief[k] for k in ("finish", "family")})
    assembly["model"] = author.model
    assembly["format"] = "asset3d.scene"
    assembly["version"] = 1
    assembly["view"] = {
        "cameraDirection": {"espresso":[.60,.31,1], "engine":[.54,.26,1], "planetary":[.30,.20,1], "heart":[.22,.13,1]}.get(brief["family"], [.64,.36,1]),
        "startPhase": .45 if brief["family"]=="espresso" else .025,
        "initialState": {"explode":0,"cutThrough":0,"playing":True,"labels":True,"speed":1,"navigation":"orbit"},
        "lighting": {"exposure":.93,"environment":.43,"key":1.55,"fill":.40,"sky":.85},
        "theme": {"edges":"#55595b","background":None}
    }
    finishes = {"sage":"#79a890","cream":"#e9cf92","cobalt":"#477dbe","brick":"#bb674e","plum":"#946184","ochre":"#cca04d","graphite":"#616968"}
    assembly["view"]["theme"]["palette"] = {"enamel":finishes[assembly["finish"]],"light":"#cbd9cc",
        "cream":"#f2e5ce","ink":"#28342f","graphite":"#47514c","steel":"#9aa6a8","silver":"#dae1e3","aluminum":"#bdc2c5","aluminium":"#bdc2c5",
        "copper":"#c58057","brass":"#dfad5f","wood":"#855337","rubber":"#343937","glass":"#d4e9dc",
        "water":"#55aeb1","coffee":"#563321","red":"#bb524d","coral":"#e88974","blue":"#5788a4",
        "teal":"#4a9589","amber":"#e9b460"}
    authored=assembly.pop("palette",{})
    actual_palette=assembly["view"]["theme"]["palette"]
    for key,color in {**authored,**((reference or {}).get("palette",{}))}.items():
        if key not in actual_palette or not isinstance(color,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",color):
            raise GenerationError(f"Invalid reference finish {key}. Use a semantic material and a #RRGGBB color.")
        actual_palette[key]=color
    if "inspection" in assembly and "direction" in assembly["inspection"]:
        assembly["view"]["cameraDirection"]=assembly["inspection"]["direction"]
    verify_assembly(assembly)
    return assembly


def runtime_text():
    schema = "const AssemblyToonSchema=" + (ASSETS/"toon-schema.json").read_text() + ";"
    runtime = schema + "\n" + "\n".join((ASSETS / name).read_text() for name in ("vendor.js", "motion.js", "explosion.js", "geometry.js", "dials.js", "finishes.js", "toon.js", "leader.js", "viewer.js"))
    licenses = (ASSETS / "licenses.txt").read_text().replace("*/", "* /")
    return "/*\n" + licenses + "\n*/\n(function(){\n" + runtime + "\n})();"


def render(scene, filename="viewer.html", scene_file=None, shared_runtime=False):
    template = (ASSETS / filename).read_text()
    data = json.dumps(scene, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    data = data.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    replacements = {"@@TITLE@@": html.escape(scene["title"]), "@@SCENE@@": data}
    replacements["@@SCENE_SOURCE@@"] = ' data-src="'+html.escape(parse.quote(scene_file,safe=''),quote=True)+'"' if scene_file else ""
    if shared_runtime:
        template=template.replace('<script id="asset3d-runtime">@@RUNTIME@@</script>','<script id="asset3d-runtime" src="asset3d.js"></script>')
    if filename == "viewer.html":
        replacements["@@RUNTIME@@"] = re.sub(r"</script", lambda _: "<\\/script", runtime_text(), flags=re.I)
        replacements["@@DEMO@@"] = (ASSETS / "demo.js").read_text()
    return re.sub(r"@@(?:TITLE|RUNTIME|DEMO|SCENE|SCENE_SOURCE)@@", lambda m: replacements[m.group()], template).encode()


def scene_bytes(scene):
    return json.dumps(scene,ensure_ascii=False,indent=2,allow_nan=False).encode()


def embed_kit(scene, stem="model", exports=None):
    source=scene_bytes(scene)
    binaries=exchange_files(source,cache_dir()) if exports is None else exports
    name=stem+".scene"
    files = {
        name:source,"scene.json":source,**{stem+"."+ext:body for ext,body in binaries.items()},
        "viewer.html":render(scene,scene_file=name,shared_runtime=True),
        "asset3d.js":runtime_text().encode(),
        "toon-style.json":json.dumps(scene["view"].get("style",factory_style()),indent=2).encode(),
        "embed.html":render(scene,"embed.html",scene_file=name),"EMBEDDING.md":(ASSETS/"embedding.md").read_bytes()
    }
    if scene.get("construction"):
        files["geometry-author.json"]=json.dumps({"authorship":scene["authorship"],**scene["construction"]},ensure_ascii=False,indent=2).encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer,"w") as archive:
        for name, body in files.items():
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o100644 << 16
            archive.writestr(info,body,compress_type=zipfile.ZIP_DEFLATED,compresslevel=8)
    return buffer.getvalue()


def install_file(path, data, exact=False):
    if publish_new(path,data) or path.read_bytes()==data:
        return path
    if exact:
        raise GenerationError(f"A different file already exists at {path}. Choose a new output name.")
    alternate = path.with_name(path.stem+"-"+hashlib.sha256(data).hexdigest()[:10]+path.suffix)
    if not publish_new(alternate,data) and alternate.read_bytes()!=data:
        raise GenerationError(f"Output conflict at {alternate}. Choose an explicit --out path.")
    return alternate


def factory_style():
    schema = json.loads((ASSETS/"toon-schema.json").read_text())
    return {"format":"asset3d.toon","version":1,**{k:v["default"] for k,v in schema.items()}}


def read_style(value):
    schema = json.loads((ASSETS/"toon-schema.json").read_text())
    if not isinstance(value,dict) or set(value)!=set(factory_style()) or value["format"]!="asset3d.toon" or type(value["version"]) is not int or value["version"]!=1:
        raise GenerationError("Expected a complete Asset3D toon preset, version 1.")
    for key, field in schema.items():
        x = value[key]
        if type(x) not in (int,float) or not math.isfinite(x) or not field["min"]<=x<=field["max"] or field["step"]==1 and x!=int(x):
            raise GenerationError(f"Invalid {field['label']}. Accepted range is {field['min']} to {field['max']}.")
    return dict(value)


def config_directory():
    if os.environ.get("ASSET3D_CONFIG_DIR"):
        return Path(os.environ["ASSET3D_CONFIG_DIR"]).expanduser()
    root = Path.home()/"Library"/"Application Support" if sys.platform=="darwin" else Path(os.environ.get("XDG_CONFIG_HOME",Path.home()/".config"))
    return root/"asset3d"


def default_style_path():
    return config_directory()/"toon.json"


def save_json(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,mode="w",delete=False) as f:
        temp=Path(f.name)
        try:
            json.dump(value,f,indent=2,allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
            os.replace(temp,path)
        finally:
            temp.unlink(missing_ok=True)


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("subject", nargs="?", help="Object and optional variant")
    parser.add_argument("--out", type=Path, help="Exact HTML path. An existing different file is preserved.")
    parser.add_argument("--reference", type=Path, help="JSON reference notes and optional dimensional rig for a custom subject")
    parser.add_argument("--html-only", action="store_true", help="Create only the standalone HTML viewer")
    parser.add_argument("--style", type=Path, help="Apply an exported toon preset to this model")
    parser.add_argument("--set-default-style", type=Path, metavar="PRESET", help="Save a toon preset for future generations")
    parser.add_argument("--scene", type=Path, help="Repackage an exported .scene or legacy scene.json with the current viewer")
    parser.add_argument("--provider", choices=PROVIDERS, help="Authoring provider for this run. A fresh install uses the active agent.")
    parser.add_argument("--model", help="Model ID for the selected provider")
    parser.add_argument("--base-url", help="API base URL for the selected provider")
    parser.add_argument("--set-default-provider", choices=PROVIDERS, help="Save a personal provider preference outside the skill")
    args = parser.parse_args()
    if args.set_default_provider:
        if any((args.subject, args.scene, args.reference, args.out, args.style, args.html_only, args.set_default_style, args.provider)):
            parser.error("--set-default-provider accepts only --model and --base-url")
        profile = {"provider": args.set_default_provider}
        if args.model:
            profile["model"] = args.model
        if args.base_url:
            if args.set_default_provider == "host":
                parser.error("The host model comes from the active agent.")
            profile["base_url"] = endpoint_url(args.base_url, args.set_default_provider)
        path = config_directory() / "provider.json"
        save_json(path, profile)
        print(path)
        return
    if args.set_default_style:
        if any((args.subject, args.style, args.scene, args.reference, args.out, args.html_only, args.provider, args.model, args.base_url)):
            parser.error("--set-default-style takes a preset as a standalone command")
        preset=read_style(json.loads(args.set_default_style.read_text()))
        save_json(default_style_path(),preset)
        print(default_style_path())
        return
    if args.scene and args.subject or not args.scene and not args.subject:
        parser.error("Supply an object description or --scene scene.json")
    if args.scene:
        scene=json.loads(args.scene.read_text(encoding="utf-8"))
        if scene.get("format")!="asset3d.scene" or scene.get("version")!=1:
            raise GenerationError("Expected an Asset3D scene, version 1.")
    else:
        scene=generate_subject(args)
    verify_assembly(scene)
    if args.style:
        preset=json.loads(args.style.read_text())
    elif args.scene and "style" in scene["view"]:
        preset=scene["view"]["style"]
    elif default_style_path().is_file():
        preset=json.loads(default_style_path().read_text())
    else:
        preset=factory_style()
    scene["view"]["style"]=read_style(preset)
    reference=json.loads(args.reference.read_text(encoding="utf-8")) if args.reference else {}
    if args.scene and reference.get("inspection"):
        scene["inspection"]=reference["inspection"]
        scene["sources"]=reference.get("sources",scene.get("sources",[]))
        if "scope" in reference:scene["scope"]=reference["scope"]
    # A reviewed native file can be reopened offline, even on a different provider.
    author=(Author("host","host","",cache_dir()) if args.scene and scene.get("inspectionReview") and not args.provider
            else selected_author(args))
    if not scene.get("inspection"):
        evidence=gauntlet.obtain_reference(author,args.subject or scene["title"],reference or {
            "facts":scene.get("summary",""),"scope":scene.get("scope",""),"sources":scene.get("sources",[])}, scene)
        if not evidence.get("inspection"):
            planned,_=author_geometry.plan(author,args.subject or scene["title"],evidence,args.reference.resolve().parent if args.reference else Path.cwd())
            evidence.update(planned)
        scene["inspection"]=gauntlet.reference_plan(evidence)
        scene["sources"]=evidence["sources"]
        scene["scope"]=evidence["scope"]
        reference=evidence
    def recheck(draft):
        review_assembly(author,scene["title"],reference or {"scope":scene["scope"],"sources":scene["sources"]},draft)
    if not scene.get("physicalInventory"):
        recheck(scene)
    fixed={p["id"]:p["pieces"] for p in reference.get("rig",{}).get("parts",[]) if "pieces" in p}
    figures=gauntlet.reference_figures(reference,args.reference.resolve().parent if args.reference else Path.cwd(),scene,author.work)
    inspected=gauntlet.review(scene,author,runtime_text(),design,apply_edits,verify_assembly,recheck,fixed,figures)
    deliver(inspected,args)


def selected_author(args):
    profile=config_directory()/"provider.json"
    settings=json.loads(profile.read_text(encoding="utf-8")) if profile.is_file() else {}
    return choose_author(args.provider,args.model,args.base_url,settings,cache_dir())


def generate_subject(args):
    reference = None
    if args.reference:
        reference = json.loads(args.reference.read_text())
        if not (isinstance(reference.get("facts"), str) and len(reference["facts"]) >= 30 and isinstance(reference.get("scope"), str) and reference["scope"].strip() and reference.get("sources")):
            raise GenerationError("Reference notes need facts, scope and cited documents.")
        gauntlet.validate_sources(reference["sources"])
    prompt = unicodedata.normalize("NFC", " ".join(args.subject.split()))
    if not 1 <= len(prompt) <= 3000:
        raise GenerationError("Supply an object description of 1–3000 characters.")
    author=selected_author(args)
    request_key = hashlib.sha256(json.dumps([author.provider, author.model, author.base, prompt, fingerprint()]).encode()).hexdigest()
    default = cache_dir() / "drafts" / (request_key + ".json")
    ref_key = hashlib.sha256(json.dumps([request_key,reference],sort_keys=True).encode()).hexdigest()
    saved = cache_dir() / "drafts" / (ref_key + ".json") if reference else default
    if not saved.exists():
        print(f"Designing with {author.provider} ({author.model})", file=sys.stderr)
        scene = make_scene(prompt, author, reference, args.reference.resolve().parent if args.reference else Path.cwd())
        publish_new(saved, json.dumps(scene, allow_nan=False).encode())
    scene = json.loads(saved.read_text())
    verify_assembly(scene)
    if reference:
        publish_new(default,saved.read_bytes())
    return scene


def deliver(scene,args):
    if scene.get("authorship",{}).get("mode")=="model-programs":
        from runpy import run_path
        run_path(str(SCRIPTS/"check-authorship.py"))["replay"](scene)
    slug = re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD",scene["title"]).encode("ascii","ignore").decode().lower()).strip("-")[:80] or "assembly"
    requested=args.out or Path("outputs")/(slug+".html")
    if requested.suffix.lower()!=".html":raise GenerationError("The output path must end in .html.")
    if args.html_only:
        print(install_file(requested,render(scene),exact=bool(args.out)).resolve())
        return
    source=scene_bytes(scene)
    exports=exchange_files(source,cache_dir())
    lock_id=hashlib.sha256(os.fsencode(requested.parent.resolve())).hexdigest()
    with file_lock(cache_dir()/"publication"/(lock_id+".lock")):
        path=requested
        for attempt in range(2):
            sidecar=path.with_suffix(".scene")
            pack=path.with_name(path.stem+"-embed.zip")
            files={sidecar:source,pack:embed_kit(scene,path.stem,exports),path:render(scene,scene_file=sidecar.name)}
            conflicts=[p for p,body in files.items() if p.exists() and p.read_bytes()!=body]
            if not conflicts:break
            if args.out or attempt:raise GenerationError(f"A different file exists at {conflicts[0]}. Choose another output name.")
            suffix=hashlib.sha256(b"".join(hashlib.sha256(x).digest() for x in files.values())).hexdigest()[:10]
            path=requested.with_name(requested.stem+"-"+suffix+".html")
        created=[]
        try:
            for dest,body in files.items():
                if publish_new(dest,body):created.append(dest)
                elif dest.read_bytes()!=body:raise GenerationError(f"Output changed at {dest}.")
        except BaseException:
            for dest in created:dest.unlink(missing_ok=True)
            raise
    for dest in (path,sidecar,pack):print(dest.resolve())



if __name__ == "__main__":
    try:
        run()
    except HostReplyNeeded as exc:
        print("asset3d: " + str(exc), file=sys.stderr)
        sys.exit(3)
    except (GenerationError, OSError, ValueError, LookupError) as exc:
        sys.exit("asset3d: " + str(exc))
