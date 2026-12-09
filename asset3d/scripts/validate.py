"""Check the scene contract before publishing a viewer or caching a design."""
import math
import re

MATERIALS = set("enamel light cream ink graphite steel silver aluminum aluminium copper brass wood rubber glass water coffee red coral blue teal amber".split())
FAMILIES = {"espresso", "planetary", "engine", "heart", "microscope", "custom"}
FINISHES = {"sage", "cream", "cobalt", "brick", "plum", "ochre", "graphite"}
SHAPES = {"box", "cylinder", "ellipsoid", "ring", "gear", "internalGear", "tube", "lathe", "outline", "loft", "mesh", "dial", "chainLink"}
ILLUSTRATION = re.compile(r"\b(?:photon (?:markers?|motes?|beads?)|(?:flow|beam|energy|direction|light|current) (?:tracers?|motes?|markers?|arrows?)|light beam conduit|schematic (?:amber )?(?:beam|arrows?|tracers?))\b", re.I)


def physical_identity(part):
    identity=" ".join(str(part.get(k,"")).replace("-"," ").replace("_"," ") for k in ("id","name","why","form"))
    require(not ILLUSTRATION.search(identity), f"{part.get('id')} describes a diagram aid. Model the actual component or transported substance.")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sequence(value, low, high, label):
    require(isinstance(value, list) and low <= len(value) <= high, f"{label} needs {low}–{high} items")
    return value


def numeric(value, low, high, label):
    require(type(value) in (int, float) and math.isfinite(value) and low <= value <= high,
            f"{label} must lie between {low} and {high}")


def vector(value, n, low, high, label):
    for coordinate in sequence(value, n, n, label):
        numeric(coordinate, low, high, label)


def words(value, low, high, label):
    require(isinstance(value, str) and low <= len(value.strip()) <= high, f"{label} needs {low}–{high} characters")


def validate_steps(steps, ids):
    for step in sequence(steps,1,12,"guided steps"):
        require(isinstance(step,dict),"each guided step must be an object")
        words(step.get("title"),2,100,"step title")
        words(step.get("description"),12,600,"step description")
        numeric(step.get("phase"),0,1,"step phase")
        if "cutThrough" in step:numeric(step["cutThrough"],0,1,"step cut-through")
        if step.get("focus") not in (None,""):require(isinstance(step["focus"],str) and step["focus"] in ids,"step references an unknown physical part")


def validate_brief(value):
    require(isinstance(value, dict), "design brief must be an object")
    require(value.get("family") in FAMILIES, "unknown assembly family")
    require(value.get("finish") in FINISHES, "unknown finish")
    for field, low, high in (("title", 2, 80), ("summary", 15, 420), ("design", 12, 1800)):
        words(value.get(field), low, high, field)


def points(value, dimension, minimum, label):
    for p in sequence(value, minimum, 128, label):
        vector(p, dimension, -24, 24, label)
    require(len({tuple(p) for p in value}) >= minimum, f"{label} needs distinct points")


def motion(value, label):
    kind = value.get("kind")
    require(kind in {"spin", "slide", "rock", "pulse", "flow", "drive", "rod", "piston", "valve", "heartBeat", "heartValve", "brewStream", "brewFill", "dialNeedle", "track", "keyframes"}, f"{label} has unknown motion")
    numeric(value.get("rate", 1), -24, 24, label + " rate")
    require(abs(value.get("rate", 1)) > 0, f"{label} motion rate is zero")
    numeric(value.get("phase", 0), -5, 5, label + " phase")
    if kind in {"spin", "slide", "rock", "drive"}:
        require(value.get("axis") in ("x", "y", "z"), label + " needs axis x, y or z")
    if kind in {"slide", "rock", "pulse"}:
        amp = value.get("amplitude")
        bound = {"slide": 12, "rock": 360, "pulse": 0.85}[kind]
        numeric(amp, -bound, bound, label + " amplitude")
        require(abs(amp) > 0.005, label + " motion is too small to see")
    if kind == "keyframes":
        frames = sequence(value.get("frames"),2,385,label+" pose samples")
        for frame in frames:
            vector(frame,10,-10000,10000,label+" pose")
            numeric(frame[0],0,1,label+" phase")
            for scale in frame[7:]: numeric(scale,.00001,1000,label+" scale")
        require(frames[0][0]==0 and frames[-1][0]==1 and all(a[0]<b[0] for a,b in zip(frames,frames[1:])),label+" poses must cover the interval in order")
    if kind == "flow":
        points(value.get("path"), 3, 2, label + " flow path")
        tr=value.get("transport")
        require(isinstance(tr,dict) and tr.get("state") in ("solid","liquid","gas"), label+" needs a tangible transported substance and state")
        words(tr.get("substance"),2,65,label+" transported substance")
        for end in ("from","to"):
            port=tr.get(end)
            require(isinstance(port,dict) and isinstance(port.get("part"),str),label+" needs a physical "+end+" part")
            vector(port.get("at"),3,-24,24,label+" "+end+" local port")
        require(value.get("rate",1)>0,label+" list the flow path from source to destination")
    if kind=="drive":
        require(value.get("action") in ("translate","rotate"),label+" drive needs a translation or rotation")
        numeric(value.get("gain"),-10000,10000,label+" drive gain")
        require(value["gain"]!=0,label+" drive gain must be nonzero")
    if kind in {"piston", "rod"}:
        numeric(value.get("r"), 0.01, 12, label + " crank radius")
        numeric(value.get("length"), value["r"] + 0.001, 20, label + " rod length")
    if kind == "heartValve":
        require(value.get("inlet") in (True, False), label + " valve type")
    if kind == "valve":
        numeric(value.get("amplitude"), -2, 2, label + " valve lift")
    if "window" in value:
        vector(value["window"], 2, 0, 1, label + " active window")
        require(value["window"][1] > value["window"][0], label + " empty active window")


def validate_piece(piece, label):
    require(isinstance(piece, dict), label + " must be an object")
    shape = piece.get("shape")
    require(shape in SHAPES, label + " has an unknown shape")
    if "bevelSegments" in piece:
        require(shape=="box" and type(piece["bevelSegments"]) is int and 0<=piece["bevelSegments"]<=4,
                label+" requires 0–4 box bevel segments")
    require(isinstance(piece.get("mat"),str) and piece["mat"] in MATERIALS, label+" has unknown material "+repr(piece.get("mat"))+
            ". Choose "+", ".join(sorted(MATERIALS))+". Set color separately for the pigment.")
    if "color" in piece:
        require(isinstance(piece["color"],str) and re.fullmatch(r"#[0-9a-fA-F]{6}",piece["color"]),label+" color must be #RRGGBB")
    if "opacity" in piece:numeric(piece["opacity"],0,1,label+" material opacity")
    for k, lim in (("at", 24), ("rot", 720)):
        if k in piece:
            vector(piece[k], 3, -lim, lim, label + " " + k)
    if shape == "loft":
        sections = sequence(piece.get("sections"), 3, 100, label + " sections")
        for row in sections:
            vector(row, 5, -24, 24, label + " loft section")
            require(row[3] > 0 and row[4] > 0, label + " loft radii must be positive")
        require(all(b[0] > a[0] for a,b in zip(sections,sections[1:])), label + " loft stations must rise along Y")
    elif shape == "mesh":
        verts = sequence(piece.get("vertices"), 3, 50000, label + " mesh vertices")
        for vertex in verts:
            vector(vertex, 3, -24, 24, label + " vertex")
        for face in sequence(piece.get("faces"), 1, 100000, label + " triangles"):
            sequence(face, 3, 3, label + " triangle")
            require(len(set(face)) == 3 and all(type(i) is int and 0 <= i < len(verts) for i in face), label + " invalid triangle")
    elif shape == "tube":
        points(piece.get("path"), 3, 2, label + " tube path")
        numeric(piece.get("radius"), 0.00005, 6, label + " radius")
    elif shape in {"lathe", "outline"}:
        points(piece.get("profile"), 2, 3, label + " profile")
        if shape == "lathe":
            require(all(p[0] >= 0 for p in piece["profile"]), label + " needs nonnegative lathe radii")
        else:
            numeric(piece.get("depth"), 0.005, 20, label + " depth")
            for hole in piece.get("holes",[]):
                vector(hole,3,-24,24,label+" circular aperture")
                numeric(hole[2],.002,12,label+" aperture radius")
    else:
        vector(piece.get("size"), 3, 0.00005, 24, label + " size")
    if shape in {"gear", "internalGear"}:
        teeth = piece.get("teeth")
        require(type(teeth) is int and 8 <= teeth <= 96, label + " teeth must be integer 8–96")
    if "toothFraction" in piece:
        require(shape in {"gear","internalGear"},label+" tooth fraction requires a toothed wheel")
        numeric(piece["toothFraction"],.1,.9,label+" pitch-circle tooth fraction")
    if "bore" in piece:
        numeric(piece["bore"], 0.03, 0.97, label + " bore ratio")
    if "top" in piece:
        numeric(piece["top"], 0, 3, label + " top radius ratio")
    if "motion" in piece:
        motion(piece["motion"], label)


def validate_inventory(records, counts):
    require(isinstance(records,list) and len(records)==len(counts),"Account for every part in the physical inventory")
    seen=set()
    for row in records:
        key=row.get("id")
        require(key in counts and key not in seen,"Unexpected or repeated inventory part")
        seen.add(key)
        covered=set()
        for group in sequence(row.get("groups"),1,counts[key],key+" physical mesh groups"):
            a,b=group.get("first"),group.get("last")
            require(type(a) is int and type(b) is int and 0<=a<=b<counts[key],
                    f"{key} has {counts[key]} meshes. Use inclusive indices 0–{counts[key]-1}; received {a}–{b}")
            words(group.get("basis"),8,400,key+" physical counterpart")
            require(not re.fullmatch(r"(?:purely )?(?:decorative|cosmetic) (?:detail|ring|marker|sphere|bead|accent|element)",group["basis"].strip(),re.I),key+" needs an identifiable reference feature for this piece group")
            physical_identity({"id":key,"why":group["basis"]})
            indices=set(range(a,b+1))
            require(not indices & covered,key+" has overlapping inventory ranges")
            covered.update(indices)
        require(len(covered)==counts[key],key+" needs a physical counterpart for every mesh")


def validate(scene):
    require(isinstance(scene, dict), "scene must be a JSON object")
    require(scene.get("playback","loop") in ("once","loop"),"Choose once or loop for playback")
    finishes=scene.get("finishes",{})
    require(isinstance(finishes,dict),"finishes must be a map")
    for name,finish in finishes.items():
        require(isinstance(name,str) and re.fullmatch(r"[a-z][a-z0-9_-]{0,50}",name) and isinstance(finish,dict),"invalid named material finish")
        require(set(finish)<={"roughness","metalness","pattern"},name+" has an unknown finish setting")
        for key in ("roughness","metalness"):
            if key in finish:numeric(finish[key],0,1,name+" "+key)
        require(finish.get("pattern","plain") in ("plain","wood","brushed"),name+" needs a supported surface texture")
    numeric(scene.get("period"), 1, 30, "cycle period")
    for stage in sequence(scene.get("stages"), 1, 6, "stages"):
        words(stage, 2, 65, "stage label")
    parts = sequence(scene.get("parts"), 2, 40, "assembly parts")
    ids, names, offsets, parents, shell_flags = set(), set(), set(), {}, set()
    moving = 0
    pieces = 0
    pitched_links = 0
    for i, part in enumerate(parts):
        require(isinstance(part, dict), f"part {i+1} must be an object")
        key = part.get("id")
        require(isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9_-]{0,50}", key) and key not in ids, f"part {i+1} needs a unique lowercase id")
        ids.add(key)
        physical_identity(part)
        words(part.get("name"), 2, 65, key + " name")
        words(part.get("why"), 12, 330, key + " purpose")
        require(part["name"].casefold() not in names, key + " needs a distinct part name")
        names.add(part["name"].casefold())
        require(type(part.get("shell")) is bool, key + " shell must be true or false")
        shell_flags.add(part["shell"])
        vector(part.get("at"), 3, -24, 24, key + " at")
        vector(part.get("explode"), 3, -24, 24, key + " explode")
        offset = tuple(part["explode"])
        require(sum(x*x for x in offset) > 0.01, key + " needs a visible exploded displacement")
        require(offset not in offsets, key + " needs a distinct disassembly lane")
        offsets.add(offset)
        if "rot" in part:
            vector(part["rot"], 3, -720, 720, key + " rotation")
        if "parent" in part:
            parents[key] = part["parent"]
        if "motion" in part:
            motion(part["motion"], key)
            require(part["motion"]["kind"]!="flow",key+" must place transported material on an individual piece with its own source and destination")
        group = sequence(part.get("pieces"), 1, 360, key + " pieces")
        pieces += len(group)
        for j, item in enumerate(group):
            validate_piece(item, f"{key} piece {j+1}")
            require("finish" not in item or item["finish"] in finishes,key+" references an unknown surface finish")
            if item["shape"]=="chainLink" and "pinSpan" in item:
                pin=item["pinSpan"]
                require(type(pin) in (int,float) and math.isfinite(pin) and pin>=item["size"][2], "Chain pin span must reach both outside plates")
            if item["shape"]=="chainLink" and item.get("motion",{}).get("kind")=="track":
                pitched_links += 1
        moving += int("motion" in part or any("motion" in p for p in group))
    if "physicalInventory" in scene:
        validate_inventory(scene["physicalInventory"],{p["id"]:len(p["pieces"]) for p in parts})
    require(pieces-pitched_links <= 360, "batch repeated static features to stay within 360 individual shapes")
    require(pitched_links <= 360, "use at most 360 individually articulated pitch links across the scene")
    require(True in shell_flags, "identify a real material region or shell that the section slider can reveal")
    require(moving >= 1, "show a real operating or assembly motion with the relevant stationary supports")
    tracks=scene.get("tracks",{})
    require(isinstance(tracks,dict),"tracks must be a map of closed pitch paths")
    for key,tr in tracks.items():
        pts=sequence(tr.get("points"),3,1024,key+" track points")
        for p in pts:vector(p,3,-24,24,key+" track point")
        require(all(a!=b for a,b in zip(pts,pts[1:])),key+" has a zero-length segment")
        count=tr.get("segments")
        require(type(count) is int and 3<=count<=360,key+" needs a physical pitch count")
        numeric(tr.get("advance"),-360,360,key+" pitches per cycle")
        vector(tr.get("normal"),3,-1,1,key+" track normal")
        require(abs(sum(v*v for v in tr["normal"])-1)<.001 and tr["advance"]!=0,key+" needs a unit normal and nonzero travel")
        if "maxLateralAngle" in tr:
            limit=tr["maxLateralAngle"]
            numeric(limit,0,90,key+" maximum lateral chain angle")
            require(0<limit<90,key+" lateral angle must be between 0 and 90 degrees")
            for a,b in zip(pts,pts[1:]+pts[:1]):
                delta=[v-w for v,w in zip(b,a)]
                length=math.hypot(*delta)
                normal_travel=abs(sum(v*n for v,n in zip(delta,tr["normal"])))
                require(length>0 and normal_travel<=length*math.sin(math.radians(limit))+1e-8,
                        key+" free span exceeds its allowed lateral angle")
        else:
            require(all(abs(sum((v-w)*n for v,w,n in zip(pt,pts[0],tr["normal"])))<.001 for pt in pts),key+" pitch path leaves its plane")
    occupied={key:set() for key in tracks}
    drives=scene.get("drives",{})
    require(isinstance(drives,dict),"drives must be a map of phase samples")
    for name,drive in drives.items():
        samples=sequence(drive.get("samples"),2,50,name+" drive samples")
        for sample in samples:
            vector(sample,2,-1000,1000,name+" drive sample")
        require(samples[0][0]==0 and samples[-1][0]==1 and all(b[0]>a[0] for a,b in zip(samples,samples[1:])),name+" must span one ordered cycle")
    for part in parts:
        for node in [part]+part["pieces"]:
            move=node.get("motion",{})
            if move.get("kind")=="track":
                key=move.get("track");idx=move.get("index")
                require(key in tracks and type(idx) is int and 0<=idx<tracks[key]["segments"],part["id"]+" needs a valid track and pitch index")
                require(idx not in occupied[key],key+" has overlapping links");occupied[key].add(idx)
            if move.get("kind")=="drive":
                require(move.get("channel") in drives,part["id"]+" needs a defined drive channel")
            if move.get("kind")=="flow":
                for end in ("from","to"):
                    port=move["transport"][end]["part"]
                    require(port in ids,part["id"]+" must bind "+end+" to a physical component")
    for key,tr in tracks.items():
        require(len(occupied[key])==tr["segments"],key+" must contain each physical pitch exactly once")
    instruments = scene.get("instruments", {})
    require(isinstance(instruments, dict), "instruments must be a map of scales")
    for key, d in instruments.items():
        words(d.get("unit"), 1, 12, "dial unit")
        if "decimals" in d:require(type(d["decimals"]) is int and 0<=d["decimals"]<=6,"Choose 0–6 decimal places for "+key)
        numeric(d.get("min"), -1e8, 1e8, "scale minimum")
        numeric(d.get("max"), d["min"]+1e-8, 1e8, "scale maximum")
        marks = sequence(d.get("marks"), 2, 7, "legible major dial markings")
        require(marks[0] == d["min"] and marks[-1] == d["max"] and all(b>a for a,b in zip(marks,marks[1:])), "dial marks must span the scale in ascending order")
        samples = sequence(d.get("samples"), 2, 30, "instrument samples")
        for sample in samples:
            sequence(sample,2,2,"time and gauge reading")
            numeric(sample[0],0,1,"reading phase")
            numeric(sample[1],d["min"],d["max"],"gauge reading")
        require(samples[0][0]==0 and samples[-1][0]==1 and all(b[0]>a[0] for a,b in zip(samples,samples[1:])),"instrument needs ordered samples over a full cycle")
    faces, needles = set(), set()
    for part in parts:
        for spec in [part]+part["pieces"]:
            if spec.get("instrument"):
                require(spec["instrument"] in instruments, "unknown instrument scale")
            if spec.get("shape") == "dial":
                faces.add(spec["instrument"])
            if spec.get("motion",{}).get("kind")=="dialNeedle":
                needles.add(spec["motion"]["instrument"])
    require(faces==needles==set(instruments), "each instrument needs a marked dial face and calibrated pointer")
    if "steps" in scene:
        validate_steps(scene["steps"],ids)
    for child, parent in parents.items():
        chain = {child}
        while parent is not None:
            require(parent in ids and parent not in chain, f"invalid or cyclic parent of {child}")
            chain.add(parent)
            parent = parents.get(parent)
