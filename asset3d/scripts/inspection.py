"""Validate source-linked acceptance criteria and visual observations."""
import json
from difflib import SequenceMatcher
import math
import re
from urllib.parse import urlsplit

ID = re.compile(r"[a-z][a-z0-9-]{0,48}$")
GEOMETRY = {"seat", "clearance", "span", "distance", "section-span", "side-of-plane"}
BEHAVIOR = {"turns", "reading", "relation", "excursion", "excursion-ratio"}
VIEWS = {"assembled", "reverse", "end", "phase-a", "phase-b", "section", "exploded-14","exploded-25","exploded-mid","exploded-69", "exploded"}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def numbers(value, count=None):
    return isinstance(value, list) and (count is None or len(value) == count) and all(
        type(n) in (int, float) and math.isfinite(n) for n in value)


def ids(rows, name):
    require(isinstance(rows, list) and 0 < len(rows) <= 64, "Supply " + name)
    keys = [row.get("id", "") if isinstance(row, dict) else "" for row in rows]
    require(all(isinstance(k,str) and ID.fullmatch(k) for k in keys) and len(set(keys)) == len(keys),
            name + " need distinct lowercase IDs")
    return set(keys)


def validate_sources(sources):
    require(isinstance(sources, list) and sources, "Supply the references used to establish the subject")
    for source in sources:
        require(isinstance(source, dict) and isinstance(source.get("title"), str) and source["title"].strip(),
                "Give each reference a title")
        if "url" in source:
            uri = urlsplit(source["url"])
            require(uri.scheme in ("https", "http") and uri.hostname and not uri.username and not uri.password,
                    "A public reference needs an HTTP or HTTPS document URL")
        else:
            citation = source.get("document")
            require(isinstance(citation, str) and citation.strip() and not citation.startswith(("/", "~", "file:")),
                    "Identify a supplied drawing by its document name, sheet or edition")


def validate_plan(plan, sources, playback=None):
    validate_sources(sources)
    require(isinstance(plan, dict) and plan.get("profile") in ("assembly","experiment","biology","earth"), "Choose an inspection profile")
    features = ids(plan.get("features"), "source features")
    for f in plan["features"]:
        require(isinstance(f.get("expect"),str) and len(f["expect"].strip()) >= 12, "Describe a visible, falsifiable expectation for "+f["id"])
        require(type(f.get("source")) is int and 0 <= f["source"] < len(sources), "Specify a source index for "+f["id"])
    ratios=plan.get("proportions")
    ids(ratios,"reference proportions")
    require({p.get("role") for p in ratios}=={"overall","feature"}, "Measure both the overall silhouette and an identifying feature against the reference")
    pairs=set()
    for p in ratios:
        key=p["id"]
        for k in ("numerator","denominator","tolerance"):
            require(type(p.get(k)) in (int,float) and math.isfinite(p[k]) and p[k]>0,"Use positive source measurements for "+key)
        require(p["tolerance"]<=.10,"Proportions need a reference with uncertainty at most 10% for "+key)
        require(type(p.get("source")) is int and 0<=p["source"]<len(sources),"Provide the dimensional source for "+key)
        require(isinstance(p.get("unit"),str) and p["unit"].strip() and isinstance(p.get("locator"),str) and len(p["locator"].strip())>=12,
                "Record the table row, figure, scale bar or measured pixels for "+key)
        for axis in ("a","b"):
            ref=p.get(axis)
            require(isinstance(ref,dict),"Give two measurable extents for "+key)
            if "between" in ref:
                require(isinstance(ref["between"],list) and len(ref["between"])==2 and all(isinstance(v,dict) and v.get("part") and numbers(v.get("at",[0,0,0]),3) for v in ref["between"]),"Identify two reference landmarks for "+key)
            else:
                require(ref.get("axis") in ("x","y","z") and (ref.get("assembly") is True or ref.get("part") or ref.get("parts")),"Choose mesh extents for "+key)
        pair=frozenset(json.dumps(p[k],sort_keys=True) for k in ("a","b"))
        require(len(pair)==2 and pair not in pairs,"Use two independent proportions for "+key)
        pairs.add(pair)
    for view in plan.get("projected",[]):
        require(isinstance(view,dict) and isinstance(view.get("id"),str) and ID.fullmatch(view["id"]) and
                view.get("plane") in ("xy","xz","zy","zx","yx","yz"),"Name the source projection and its coordinate axes")
        require(type(view.get("source")) is int and 0<=view["source"]<len(sources) and view.get("locator"),
                "Identify the original measured source figure")
        require(type(view.get("tolerance")) in (int,float) and 0<view["tolerance"]<=.10,
                "Projected discrepancies must be at most 10% of the registration span")
        require(len(view.get("registration",[]))==2 and len(view.get("landmarks",[]))>=2,
                "Register two source points and compare two independent landmarks")
        for mark in view["registration"]+view["landmarks"]:
            require(isinstance(mark,dict) and mark.get("part") and numbers(mark.get("pixel"),2) and
                    numbers(mark.get("at",[0,0,0]),3),"Each source landmark needs pixel coordinates and a physical part")
    support=plan.get("supports")
    require(isinstance(support,dict) and type(support.get("gapFraction")) in (int,float) and 0<support["gapFraction"]<=.008,
            "Choose a physical support root and a contact tolerance of at most 0.8% of the assembly diagonal")
    independent=support.get("independent",[])
    require(isinstance(independent,list),"List independently supported bodies")
    for anchor in [support.get("root"),*independent]:
        require(isinstance(anchor,dict) and isinstance(anchor.get("part"),str) and type(anchor.get("piece")) is int and anchor["piece"]>=0,"Name a specific support mesh")
    for island in independent:
        require(island.get("role") in ("independent","contained","in-transit","geological-domain")
                and isinstance(island.get("why"),str) and len(island["why"].strip())>=16
                and type(island.get("source")) is int and 0<=island["source"]<len(sources),"Ground each independent physical body in the source")
    if "phases" in support:
        values=support["phases"]
        require(numbers(values) and len(set(values))>=2 and len(values)<=193 and all(0<=v<=1 for v in values),"Inspect connectivity at distinct operating phases")
    ids(plan.get("tests"), "measurements")
    kinds = set()
    for t in plan["tests"]:
        kind = t.get("kind")
        require(kind in GEOMETRY | BEHAVIOR | {"period"} and t.get("feature") in features, "Identify a supported measurement and source feature for "+t["id"])
        r=t.get("range")
        require(numbers(r,2) and r[0]<=r[1], "Choose finite ordered bounds for "+t["id"])
        if "phases" in t:
            require(numbers(t["phases"]) and 0<len(t["phases"])<=193 and all(0<=p<=1 for p in t["phases"]), "Set valid sample phases")
        if kind=="section-span":
            require(all(numbers(t.get(k),3) for k in ("at","normal","direction")) and type(t.get("radius")) in (int,float) and 0<t["radius"]<=24,
                    "A local section needs a part-local station, normal, transverse direction and positive search radius")
            a,b=t["normal"],t["direction"]
            require(math.hypot(*a)>0 and math.hypot(*b)>0 and abs(sum(x*y for x,y in zip(a,b)))/(math.hypot(*a)*math.hypot(*b))<.02,
                    "The measured span direction should lie in the section plane")
        if kind=="seat":
            require(numbers(t.get("at"),3), "A seat needs a surface point local to part A")
        if kind=="side-of-plane":
            p=t.get("plane",{})
            require(isinstance(p,dict) and isinstance(p.get("part"),str) and numbers(p.get("at",[0,0,0]),3)
                    and numbers(p.get("normal"),3) and math.hypot(*p["normal"])>0,
                    "Name the datum part, local origin and signed plane normal")
        if kind in {"span","turns"}:require(t.get("axis") in ("x","y","z"), "Set the top-level axis of "+t["id"]+" to x, y or z")
        if kind=="relation":
            require(t.get("op") in ("ratio","product","difference") and t.get("a")!=t.get("b"), "Use two distinct signals in a supported relation")
        for field in (["a","b"] if kind in {"seat","clearance","distance","relation","excursion-ratio"} else ["a"] if kind in {"span","reading","excursion","section-span","side-of-plane"} else []):
            require(isinstance(t.get(field),dict), "Missing selector "+field+" for "+t["id"])
        kinds.add(kind)
    require(kinds & GEOMETRY and kinds & BEHAVIOR, "Anchor the plan with both a physical geometry measurement and a measured operating response")
    if plan["profile"]=="experiment":
        readings=[t for t in plan["tests"] if t["kind"]=="reading" and t.get("phases")]
        changing_states=any(
            a["a"]==b["a"] and set(a["phases"]).isdisjoint(b["phases"]) and a["range"][1]<b["range"][0]
            for a in readings for b in readings)
        measured_travel=any(t["kind"] in ("excursion","excursion-ratio","turns") and
                            (t["range"][0]>0 or t["range"][1]<0) for t in plan["tests"])
        require(changing_states or measured_travel,
                "Test two physically distinct states of the same experimental response with disjoint expected ranges, or measure its nonzero travel")
    if "explosionPhases" in plan:
        extra=plan["explosionPhases"]
        require(numbers(extra) and 0<len(extra)<=193 and all(0<=p<=1 for p in extra),"Choose specific operating phases for withdrawal verification")
    phases=plan.get("phases")
    require(numbers(phases,2) and all(0<=p<=1 for p in phases) and phases[0]!=phases[1],"Choose two distinct visible phases")
    if playback is not None and playback != "once":
        require(abs(phases[0]-phases[1])<1,"Phase 0 and 1 show the same state on a repeating cycle")
    details=plan.get("details",[])
    require(isinstance(details,list) and len(details)<=8,"Choose at most eight assembled close-ups")
    require(not details or not ids(details,"detail views") & VIEWS,"Use distinct names for close-ups")
    for d in details:
        require(isinstance(d.get("part"),str) and numbers(d.get("at",[0,0,0]),3) and type(d.get("radius")) in (int,float) and 0<d["radius"]<=24,"A close-up needs a part, local target and positive radius")
    for d in [plan,*details]:
        if "direction" in d:
            v=d["direction"]
            require(numbers(v,3) and math.hypot(v[0],v[2])>1e-5,"Use a nonvertical camera direction")


def validate_verdict(report, plan, witness):
    require(isinstance(report,dict) and report.get("draft")==witness, "Use the draft identifier shown with these images")
    features={f["id"] for f in plan["features"]}
    shots=VIEWS | {d["id"] for d in plan.get("details",[])}
    rows=report.get("observations")
    require(isinstance(rows,list) and {r.get("feature") for r in rows}==features and len(rows)==len(features),"Observe each reference feature exactly once")
    expectations={f["id"]:f["expect"].lower().strip() for f in plan["features"]}
    viewed=set()
    for r in rows:
        require(r.get("result") in ("pass","revise") and isinstance(r.get("views"),list) and r["views"] and set(r["views"])<=shots,"Name actual views and a result for each observation")
        require(isinstance(r.get("evidence"),str) and len(r["evidence"].strip())>=16,"Describe the visible evidence or correction")
        observed=r["evidence"].lower().strip()
        require(SequenceMatcher(None,observed,expectations[r["feature"]]).ratio()<.86,"The "+r["feature"]+" observation repeats its expectation. Describe a concrete visible landmark, fit or change in the named views.")
        viewed.update(r["views"])
    require({"assembled","reverse","phase-a","phase-b"}<=viewed,"Inspect both sides and compare the two operating states")
    require(report.get("verdict") == ("revise" if any(r["result"]=="revise" for r in rows) else "pass"),"Verdict must agree with the individual findings")
