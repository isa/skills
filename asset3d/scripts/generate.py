#!/usr/bin/env python3
"""Build a standalone assembly viewer using the local Qwen4 llama.cpp endpoint."""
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
from urllib import error, parse, request

sys.dont_write_bytecode = True
from assemblies import build_assembly
from validate import validate, validate_brief, physical_identity, validate_inventory

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SCRIPTS = ROOT / "scripts"
DIRECT = request.build_opener(request.ProxyHandler({}))


class GenerationError(Exception):
    pass


def api(base, route, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = request.Request(base + route, data=data, headers={"Content-Type": "application/json"})
    try:
        with DIRECT.open(req, timeout=600 if data else 8) as response:
            return json.load(response)
    except error.HTTPError as exc:
        detail = exc.read(900).decode(errors="replace")
        raise GenerationError(f"llama.cpp returned HTTP {exc.code}: {detail}") from exc
    except (OSError, ValueError) as exc:
        raise GenerationError(f"Could not use llama.cpp at {base}: {exc}") from exc


def endpoint():
    base = os.environ.get("ASSET3D_BASE_URL", "http://127.0.0.1:9931/v1").rstrip("/")
    u = parse.urlsplit(base)
    if u.scheme not in ("http", "https") or u.hostname not in ("localhost", "127.0.0.1", "::1") or u.username or u.password or u.fragment or u.query:
        raise GenerationError("ASSET3D_BASE_URL must be a local llama.cpp URL ending in /v1.")
    return base


def model_id(base):
    models = [m["id"] for m in api(base, "/models").get("data", [])]
    requested = os.environ.get("ASSET3D_MODEL")
    matches = [m for m in models if re.search(r"qwen[\s._-]*4", m, re.I) and re.search(r"35[\s._-]*b", m, re.I)]
    if requested in matches:
        return requested
    if not requested and len(matches) == 1:
        return matches[0]
    raise GenerationError("Choose a served Qwen4 35B model with ASSET3D_MODEL. Available: " + ", ".join(models))


def response_format(system_file):
    string = {"type":"string"}
    if system_file=="rig_prompt.txt":
        item = {"type":"object", "properties":{"id":string,"name":string,"why":string,
                "pieces":{"type":"array","items":{"type":"object","additionalProperties":True}}},
                "required":["id","name","why"],"additionalProperties":False}
        fields = {"summary":string,"parts":{"type":"array","items":item}}
    elif system_file=="review.txt":
        group={"type":"object","properties":{"first":{"type":"integer"},"last":{"type":"integer"},"basis":string},
               "required":["first","last","basis"],"additionalProperties":False}
        item={"type":"object","properties":{"id":string,"groups":{"type":"array","items":group}},
              "required":["id","groups"],"additionalProperties":False}
        fields = {"approved":{"type":"boolean"},"issue":string,"summary":string,"inventory":{"type":"array","items":item}}
    elif system_file=="brief.txt":
        fields = {k:string for k in ("family","title","summary","finish","design")}
    else:
        return {"type":"json_object"}
    schema = {"type":"object","properties":fields,"required":list(fields),"additionalProperties":False}
    return {"type":"json_schema","json_schema":{"name":"asset3d_response","schema":schema}}


def design(base, model, system_file, task, check, budget):
    system_prompt = (SCRIPTS / system_file).read_text()
    messages = [{"role": "system", "content": system_prompt}, {"role": "user", "content": task}]
    for attempt in range(3):
        reply = api(base, "/chat/completions", {
            "model": model, "temperature": 0, "seed": 4133, "max_tokens": budget,
            "chat_template_kwargs": {"enable_thinking": False},
            "response_format": response_format(system_file), "messages": messages,
        })
        choice = reply.get("choices", [{}])[0]
        content = choice.get("message", {}).get("content") or ""
        try:
            if choice.get("finish_reason") == "length":
                raise ValueError("The JSON was truncated. Use concise fields and fewer secondary pieces.")
            obj = json.loads(content)
            check(obj)
            return obj
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            if attempt == 2:
                raise GenerationError(f"Qwen's design failed validation after three attempts: {exc}") from exc
            print(f"Requesting a correction from Qwen ({exc})", file=sys.stderr)
            messages.extend([{"role": "assistant", "content": content[:30000]},
                             {"role": "user", "content": f"Fix this validation error and return the complete corrected JSON. {exc}"}])


def verify_assembly(scene):
    validate(scene)
    checker = subprocess.run(["node", str(ASSETS / "check.cjs")], input=json.dumps(scene), capture_output=True, text=True, timeout=45)
    if checker.returncode:
        raise ValueError(checker.stderr.strip()[:600])


def fingerprint():
    digest = hashlib.sha256()
    for name in ("brief.txt", "scene_prompt.txt", "review.txt", "repair.txt", "rig_prompt.txt", "assemblies.py", "validate.py", "generate.py"):
        digest.update((SCRIPTS / name).read_bytes())
    for path in (SCRIPTS / "references.json", SCRIPTS / "microscope.json", ASSETS / "motion.js", ASSETS / "geometry.js", ASSETS / "check.cjs"):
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
        if keys[0] not in ("parts", "checks", "stages", "period","drives","finishes","palette"):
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


def disassembly_lanes(candidate):
    # Exploded distances are display-only. Keep authored valid lanes and assign
    # any coincident or anchored parts a reproducible separate lane.
    used = set()
    for i, part in enumerate(candidate.get("parts", [])):
        v = part.get("explode")
        if not (isinstance(v, list) and len(v) == 3 and all(type(n) in (int,float) for n in v)):
            continue
        if tuple(v) in used or sum(x*x for x in v) <= .01:
            a = i*2.3999632297
            v = [round(1.45*math.cos(a), 3), round(.21*(i%7-3), 3), round(1.45*math.sin(a), 3)]
            while tuple(v) in used:
                v[1] += .12
            part["explode"] = v
        used.add(tuple(v))


def custom_scene(base, model, task, inspect):
    candidate = design(base, model, "scene_prompt.txt", task, validate_container, 12000)
    for attempt in range(6):
        disassembly_lanes(candidate)
        try:
            validate(candidate)
            seated = subprocess.run(["node",str(ASSETS/"check.cjs"),"--seat"], input=json.dumps(candidate),text=True,capture_output=True,timeout=45)
            if seated.returncode:
                raise ValueError(seated.stderr.strip()[:600])
            candidate = json.loads(seated.stdout)
            inspect(candidate)
            return candidate
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            issue = str(exc)
            if attempt == 5:
                raise GenerationError("Custom scene could not pass its physical review: " + issue) from exc
            print("Correcting the scene with Qwen: " + issue, file=sys.stderr)
        request_data = json.dumps({"design": json.loads(task), "error": issue, "scene": candidate}, ensure_ascii=False)
        def test_edits(report):
            try:
                apply_edits(candidate, report)
            except (KeyError, TypeError, IndexError) as exc:
                raise ValueError("Invalid edit path: " + str(exc)) from exc
        patch = design(base, model, "repair.txt", request_data, test_edits, 4800)
        candidate = apply_edits(candidate, patch)


def validate_container(value):
    if not isinstance(value, dict) or not isinstance(value.get("parts"), list):
        raise ValueError("Return a complete scene with a parts list.")


def review_assembly(base,model,prompt,reference,candidate):
    verify_assembly(candidate)
    evidence=json.dumps({"request":prompt,"reference":{k:v for k,v in reference.items() if k!="rig"},
                         "scene":candidate},ensure_ascii=False)
    expected={p["id"]:len(p["pieces"]) for p in candidate["parts"]}
    def check(report):
        if type(report.get("approved")) is not bool:
            raise ValueError("Return an approval decision.")
        if not report["approved"]:
            if not report.get("issue"):raise ValueError("Identify the piece and the physical correction it needs.")
            return
        if len(report.get("summary","").strip())<15:
            raise ValueError("Explain the actual working mechanism.")
        validate_inventory(report.get("inventory"),expected)
    report=design(base,model,"review.txt",evidence,check,6400)
    if not report["approved"]:raise ValueError("Physical review: "+report["issue"][:1400])
    candidate["summary"]=report["summary"]
    candidate["physicalInventory"]=report["inventory"]


def reference_rig(base, model, subject, ref):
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
        request_parts.append(compact)
    task = json.dumps({"subject":subject, "facts":ref["facts"], "parts":request_parts,
                       "stages":rig["stages"], "finishes":rig.get("finishes",{}), "geometryGrammar":(SCRIPTS/"scene_prompt.txt").read_text().split("Piece fields:",1)[1].split("Motion:",1)[0]})
    def assemble(response):
        if not ref.get("summary") and (not isinstance(response.get("summary"),str) or len(response["summary"].strip())<15):
            raise ValueError("Explain the operating mechanism in two short sentences.")
        replies = {p["id"]:p for p in response["parts"]}
        if set(replies)!={p["id"] for p in specs} or len(replies)!=len(response["parts"]):
            raise ValueError("Supply one record per source part id.")
        scene = {k:copy.deepcopy(v) for k,v in rig.items() if k!="parts"}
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
    reply = design(base,model,"rig_prompt.txt",task,assemble,10000)
    return assemble(reply)


def make_scene(prompt, base, model, reference):
    brief = design(base, model, "brief.txt", prompt, validate_brief, 1200)
    if reference:
        brief["family"] = "custom"
    if brief["family"] == "custom":
        if not reference:
            raise GenerationError("This subject needs a reference. Supply --reference with the geometry, operating facts, scope and source links for this object.")
        task = json.dumps({"request": prompt, "design": brief["design"], "finish": brief["finish"], "reference": reference}, ensure_ascii=False)
        def review_candidate(candidate):
            review_assembly(base,model,prompt,reference,candidate)
        if "rig" in reference:
            assembly = reference_rig(base,model,prompt,reference)
            review_candidate(assembly)
        else:
            assembly = custom_scene(base, model, task, review_candidate)
        assembly["title"] = brief["title"]
        assembly.update({k: reference[k] for k in ("sources", "scope")})
    else:
        assembly = build_assembly(brief["family"])
        assembly.update(json.loads((SCRIPTS / "references.json").read_text())[brief["family"]])
    assembly.update({k: brief[k] for k in ("finish", "family")})
    assembly["model"] = model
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
        "cream":"#f2e5ce","ink":"#28342f","graphite":"#47514c","steel":"#9aa6a8","silver":"#dae1e3",
        "copper":"#c58057","brass":"#dfad5f","wood":"#855337","rubber":"#343937","glass":"#d4e9dc",
        "water":"#55aeb1","coffee":"#563321","red":"#bb524d","coral":"#e88974","blue":"#5788a4",
        "teal":"#4a9589","amber":"#e9b460"}
    authored=assembly.pop("palette",{})
    actual_palette=assembly["view"]["theme"]["palette"]
    for key,color in {**authored,**((reference or {}).get("palette",{}))}.items():
        if key not in actual_palette or not isinstance(color,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",color):
            raise GenerationError(f"Invalid reference finish {key}. Use a semantic material and a #RRGGBB color.")
        actual_palette[key]=color
    verify_assembly(assembly)
    return assembly


def runtime_text():
    schema = "const AssemblyToonSchema=" + (ASSETS/"toon-schema.json").read_text() + ";"
    runtime = schema + "\n" + "\n".join((ASSETS / name).read_text() for name in ("vendor.js", "motion.js", "geometry.js", "dials.js", "toon.js", "leader.js", "viewer.js"))
    licenses = (ASSETS / "licenses.txt").read_text().replace("*/", "* /")
    return "/*\n" + licenses + "\n*/\n(function(){\n" + runtime + "\n})();"


def render(scene, filename="viewer.html"):
    template = (ASSETS / filename).read_text()
    data = json.dumps(scene, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    data = data.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    replacements = {"@@TITLE@@": html.escape(scene["title"]), "@@SCENE@@": data}
    if filename == "viewer.html":
        replacements["@@RUNTIME@@"] = re.sub(r"</script", lambda _: "<\\/script", runtime_text(), flags=re.I)
        replacements["@@DEMO@@"] = (ASSETS / "demo.js").read_text()
    return re.sub(r"@@(?:TITLE|RUNTIME|DEMO|SCENE)@@", lambda m: replacements[m.group()], template).encode()


def embed_kit(scene):
    files = {
        "asset3d.js": runtime_text().encode(), "scene.json": json.dumps(scene,ensure_ascii=False,indent=2,allow_nan=False).encode(),
        "toon-style.json": json.dumps(scene["view"].get("style", factory_style()),indent=2).encode(),
        "embed.html": render(scene,"embed.html"), "EMBEDDING.md": (ASSETS / "embedding.md").read_bytes()
    }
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


def default_style_path():
    root = Path.home()/"Library"/"Application Support" if sys.platform=="darwin" else Path(os.environ.get("XDG_CONFIG_HOME",Path.home()/".config"))
    return root/"asset3d"/"toon.json"


def save_style(path, preset):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,mode="w",delete=False) as f:
        temp=Path(f.name)
        try:
            json.dump(preset,f,indent=2,allow_nan=False)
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
    parser.add_argument("--scene", type=Path, help="Repackage a previously exported scene.json with the current viewer")
    args = parser.parse_args()
    if args.set_default_style:
        if args.subject or args.style or args.scene or args.reference or args.out or args.html_only:
            parser.error("--set-default-style takes a preset as a standalone command")
        preset=read_style(json.loads(args.set_default_style.read_text()))
        save_style(default_style_path(),preset)
        print(default_style_path())
        return
    if args.scene and (args.subject or args.reference) or not args.scene and not args.subject:
        parser.error("Supply an object description or --scene scene.json")
    if args.scene:
        scene=json.loads(args.scene.read_text())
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
    deliver(scene,args)


def generate_subject(args):
    reference = None
    if args.reference:
        reference = json.loads(args.reference.read_text())
        if not (isinstance(reference.get("facts"), str) and len(reference["facts"]) >= 30 and isinstance(reference.get("scope"), str) and reference["scope"].strip() and reference.get("sources")):
            raise GenerationError("Reference notes need facts, scope, and a sources list with title and URL.")
        for src in reference["sources"]:
            u = parse.urlsplit(src["url"])
            if not src["title"].strip() or u.scheme not in ("https", "http") or not u.hostname:
                raise GenerationError("Each reference must have a title and an http(s) source URL.")
    prompt = unicodedata.normalize("NFC", " ".join(args.subject.split()))
    if not 1 <= len(prompt) <= 3000:
        raise GenerationError("Supply an object description of 1–3000 characters.")
    base = endpoint()
    model = model_id(base)
    request_key = hashlib.sha256(json.dumps([model, base, prompt, fingerprint()]).encode()).hexdigest()
    default = cache_dir() / (request_key + ".json")
    ref_key = hashlib.sha256(json.dumps([request_key,reference],sort_keys=True).encode()).hexdigest()
    saved = cache_dir() / (ref_key + ".json") if reference else default
    if not saved.exists():
        print("Designing with " + model, file=sys.stderr)
        scene = make_scene(prompt, base, model, reference)
        publish_new(saved, json.dumps(scene, allow_nan=False).encode())
    scene = json.loads(saved.read_text())
    verify_assembly(scene)
    if reference:
        publish_new(default,saved.read_bytes())
    return scene


def deliver(scene,args):
    content = render(scene)
    slug = re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD", scene["title"]).encode("ascii", "ignore").decode().lower()).strip("-")[:80] or "assembly"
    path = args.out or Path("outputs") / (slug + ".html")
    if path.suffix.lower() != ".html":
        raise GenerationError("The output path must end in .html.")
    path = install_file(path,content,exact=bool(args.out))
    print(path.resolve())
    if not args.html_only:
        kit = install_file(path.with_name(path.stem+"-embed.zip"),embed_kit(scene))
        print(kit.resolve())



if __name__ == "__main__":
    try:
        run()
    except (GenerationError, OSError, ValueError, KeyError) as exc:
        sys.exit("asset3d: " + str(exc))
