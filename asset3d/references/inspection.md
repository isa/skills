# Build the acceptance plan

Write the plan while reading the reference, before fitting meshes. Include it as `inspection` in the reference JSON. Select a scale and coordinate frame, give the visible features stable IDs and record the source for each prediction. Use tolerances justified by the drawing, fit or idealization. A source entry is its zero-based index in the reference's `sources` list. A generic heading or dictionary entry rarely establishes a product's proportions.

| Subject | What to establish and check |
| --- | --- |
| Tools and machinery | Side and end silhouettes, dimension ratios, load paths, joints, support contact, swept clearances, drive direction and ratio. Identify which pieces secure each end of a moving or supported assembly. |
| Experiments and physical phenomena | Apparatus and boundaries, what is controlled, what changes, units and reference states. Test a measured value or relationship in at least two physically distinct states. For a pendulum relate the visible pivot-to-bob length to the period at the stated gravity and amplitude. For a sealed heated gas distinguish absolute pressure from gauge pressure, use absolute temperature and state the volume constraint. |
| Organs, cells and biological processes | Choose the spatial scale and a section plane. Identify compartments, interfaces and the material, tissue or quantity changing across them. Check direction, timing and confinement. For photosynthesis distinguish the thylakoid membrane from the stroma. For turgor distinguish water crossing the membrane from the wall resisting expansion. Label molecular-scale representations and any change of magnification. |
| Earth processes | Specify section, datum, boundaries, depth/length scale and elapsed time. Check motion on both sides of the boundary. For a geyser distinguish recharge, heating, pressure release and discharge. Identify schematic time compression and vertical exaggeration. |

Use an actual material or an explicitly scoped scientific representation for the moving subject. Show a force, pressure or temperature in a labeled reading when it has no visible material boundary. Check which conclusion a viewer can infer by watching the initial and changed states.

A source can cite a public URL or identify a user-supplied document, for example `{"title":"Microscope service drawing","document":"MS-4, sheet 3, revision C"}`. Keep private filesystem locations in the working reference. The viewer displays the document citation.

## Inspection JSON

```json
{
  "profile": "assembly",
  "features": [
    {"id":"shaft-seat","expect":"The steel shaft enters the bearing on the end plate.","source":0},
    {"id":"transmission","expect":"One input revolution gives two clockwise output revolutions.","source":1}
  ],
  "tests": [
    {"id":"support-fit","feature":"shaft-seat","kind":"seat","a":{"part":"plate","piece":1},"at":[0,0.12,0],"b":{"part":"shaft","piece":0},"range":[0,0.007],"phases":[0,0.5]},
    {"id":"driven-turns","feature":"transmission","kind":"turns","part":"output","axis":"z","range":[-2.01,-1.99]}
  ],
  "phases":[0.0,0.37],
  "direction":[0.4,0.22,1],
  "details":[{"id":"bearing-detail","part":"plate","at":[0,0.12,0],"radius":0.3,"direction":[0.5,0.2,1]}]
}
```

Choose `assembly`, `experiment`, `biology` or `earth`. Include the features necessary to recognize the subject and explain its behavior. Use one geometric test and at least one motion or process test. Give every test a feature ID, finite inclusive `range`, and optionally `phases` in [0,1]. The default samples nine phases. The two top-level phases select contrasting frames for visual inspection. Select close-ups of critical interfaces in their assembled context. A detail radius is in assembly units. IDs use lowercase letters, numbers and hyphens.

| Test | Data and meaning |
| --- | --- |
| `seat` | `a`, `b`, and `at` in part A's axes. Measures the distance from this reference contact point to each of the two rendered mesh surfaces and reports the larger distance. Select specific pieces or disjoint `pieces` lists. Use a point on the actual shared surface. |
| `clearance` | `a` and `b` select distinct meshes. Measures closest triangle-surface separation at the specified phases. A positive minimum catches touching or crossing surfaces. For a fast mechanism include its closest-approach phase. Check containment separately if it matters. |
| `span` | `a` and world `axis` x/y/z measure actual mesh extent. Optional `b` and `relativeAxis` divide by the second mesh extent. Good for tire diameter, housing width and aspect ratios. |
| `distance` | `a` and `b` are points given as `{"part":"id","at":[x,y,z]}`. Measures world distance between the two local landmarks. |
| `turns` | `part` and `axis` give signed revolutions per operating cycle in its parent frame, measured at 193 poses. Uniform speed is checked by default. Use `uniform:false` for variable-speed rotation with specified net travel. |
| `reading` | `a` is a signal, either `{"instrument":"pressure"}`, `{"drive":"temperature"}` or `{"part":"bob","at":[0,0,0],"axis":"y"}`. Measures the live value at each phase. Include expectations at different phases to catch reversed or constant animation. |
| `relation` | Two distinct signals `a` and `b`, with `op` of `ratio`, `product` or `difference`. Use units consistent with the source. Test endpoints separately so constant signals cannot satisfy the law alone. |
| `excursion`, `excursion-ratio` | Measures peak-to-peak travel of a signal or the ratio of two travels. A signal may name an instrument, drive, part coordinate or `between` two physical landmarks (e.g. spring seats). Uses 193 poses by default. Use this for wheel-to-damper travel; absolute coordinates depend on the chosen origin. |
| `period` | Seconds in the operating cycle. Pair with measured travel or turning points to establish which physical cycle is shown. |

Selectors use a stable part ID and optional zero-based `piece` or `pieces`. Use source values independent of the draft's measured result. Reference rigs may include `cameraDirection` or specify the main camera in the inspection plan.

## Mandatory scale and physical support

Every plan also needs `proportions` and `supports`. Freeze these before fitting the object. Include one overall comparison and a different identifying feature. Use two positive source measurements in the same unit, or two pixel spans in the same documented, approximately orthographic figure. Record its table row, figure, camera plane or scale bar in `locator`. A clear drawing, micrograph, instrument data sheet or geological section can supply these when product dimensions are unavailable. Use an appropriate specimen or real apparatus for the specified variant. With multiple length scales, establish each from its own reference and declare the scale change on the exhibit. A schematic cross-section still needs measured spatial relationships appropriate to its declared scale. The host obtains missing evidence before generation. If the subject cannot be grounded, report exactly which comparison is missing.

```json
{
  "proportions": [
    {"id":"wheelbase","role":"overall","a":{"between":[{"part":"front-wheel"},{"part":"rear-wheel"}]},"b":{"part":"front-tire","axis":"y"},"numerator":1128,"denominator":744,"unit":"mm","source":0,"locator":"2022 Rockhopper Expert 29 manufacturer geometry, Medium. Wheelbase 1128 mm. Axle height is the 310 mm bottom-bracket height plus its 62 mm drop, yielding a nominal 744 mm outside diameter.","tolerance":0.04},
    {"id":"bar-width","role":"feature","a":{"part":"handlebar","axis":"z"},"b":{"part":"saddle","axis":"z"},"numerator":740,"denominator":143,"unit":"mm","source":0,"locator":"2022 Rockhopper Expert 29 manufacturer geometry, Medium. Handlebar width 740 mm and saddle width 143 mm.","tolerance":0.05}
  ],
  "supports":{"root":{"part":"frame","piece":0},"gapFraction":0.003,"independent":[]}
}
```

These are schema examples. Replace all figures and part IDs with the actual references. A ratio selector can use `{"assembly":true,"axis":"x"}`, `{"parts":["head","tube"],"axis":"y"}`, one mesh selection and axis, or the distance `between` two local landmarks. The renderer measures the numerator and denominator independently of the author. Each relative tolerance must fit the source uncertainty and be at most 10%. A failed ratio stops publication.

The support audit compares triangle surfaces of every piece at four operating phases by default. `gapFraction` is a fraction of the assembled diagonal. Use a small fit tolerance, usually 0.001–0.003. Declare the root of a genuinely separate object in `independent` as `{"part":"specimen","piece":0,"role":"contained","source":0,"why":"The reference shows a specimen suspended in the fluid."}`. Supported roles are `independent`, `contained`, `in-transit` and `geological-domain`. Justify each island from a source. Check containment, motion or velocity separately when relevant. Never exempt loose supports, floating geometry or parts whose real counterpart is attached. A graph connection establishes proximity. The named seat and clearance tests establish the intended mates.

## Gather and compare the evidence

Use the host's browser or document tools to open the source. For a public table or a local PDF, `python3 scripts/reference_evidence.py find <URL-or-file> <table-row>` returns nearby rows and a content fingerprint. For an orthographic drawing, photograph with negligible perspective, map or micrograph, measure two line segments at the original image resolution with `python3 scripts/reference_evidence.py figure <image> --a x1 y1 x2 y2 --b x1 y1 x2 y2`. Record the figure, segment endpoints and uncertainty in the locator. Keep measured numbers independent of the draft geometry. A normalized source ratio survives conversion from millimeters to scene units.

The reference JSON accepts an optional `figures` array for direct visual comparison. Each entry names the source index, figure locator and a local PNG/JPEG path relative to the reference file. Keep source illustrations in the private authoring workspace. The reviewer receives them beside the rendered views. The distributed model records the source attribution and figure fingerprint. For a source that cannot be attached, inspect it in the host and record the features and measured spans it establishes.

Use `node scripts/measure.cjs draft.scene inspection.json` to diagnose a failing draft. It reports measured and expected proportions, disconnected meshes, contacts, clearances and operating checks. For instrument faces it also detects artwork sharing a surface with its backing. The default generation command invokes the same measurements before producing a viewer. The local review directory contains the exact draft, measured results, individual camera views, the contact sheet and the visual verdict. Its contents are working evidence.

For an experiment the acceptance plan must resolve at least two distinct states of the same observable quantity or require a measured nonzero excursion. Compare temperatures using the correct absolute scale, voltages using the same circuit conditions, spring strokes using differences and geological levels using their surveyed datum. A declared idealization should enable a specific, testable model; it never overrides a failed comparison. The visual review must describe the rendered evidence in its own words.

For a scaled elevation, map or microscope image with identifiable landmarks, also freeze a projected comparison when the subject and source have the same view. A `projected` entry supplies `id`, `source`, `locator`, an ordered two-axis `plane` such as `"xy"`, optional `flipX`, a fractional `tolerance`, two `registration` anchors and at least two other `landmarks`. Each marker uses `{"part":"id","pixel":[x,y]}` and optionally local `at`, or `meshCenter:true` with a rendered-piece selection. After registering the two anchors, the checker projects the remaining geometry into the original picture and reports each pixel discrepancy relative to the baseline length. Use features visible at the same scale. Record the model size, viewing angle and any adjustments that affect the chosen features.

When a solver or outline repeatedly fails, divide the authored drawing at real interfaces. Give the selected author the measured discrepancy, the responsible part, its world-rest pivot, its parent and its initial transform. Ask for one short correction in the common coordinate frame. Preserve the original replies and their order when joining programs. On a coupled mechanism, test the solved anchor coordinates throughout travel before constructing surface detail. Set `out.motionSolved=true` for a fully specified layout to run the same native checks against its shared motion. The selected model should correct the underlying calculation when a moving wheel, fluid surface or geological boundary misses its source datum. After meshing, repeat the full surface, motion and image inspections.

To resume a local selected-model build, `resumeLayout` identifies its accepted layout calculation. `resumeGroups` maps group IDs to their accepted construction receipts from the same provider and model. Each receipt is keyed in the local authoring cache. An accepted group must contain the original `code` and its `construct-<group-id>` request. Preserve each original source and citation index. Append any additional references at the end of that list. The generator recompiles the program in the current drawing, measures the assembled result and repeats visual review.

Use `section-span` for the thickness of a tube, rib, duct or geological layer within a larger assembly. Supply the owning mesh selector as `a`, a part-local `at` station, plane `normal`, perpendicular measurement `direction`, a scene-unit `radius` enclosing just that profile, and independently sourced `range`. The measurement intersects the actual triangles, rejects an empty or clipped section, and can run at named phases. In a calibrated photograph, measure the width perpendicular to the local centerline and record its pixel endpoints and scale datum.

A mesh selector can also name a single physical feature with `featureName`. Preserve that named piece individually when it supplies a source observation. For example, the silhouette center of a padded seat and the center of an assembly containing its long mounting post are different measurement targets.

When a multi-part construction repeatedly fails, the generator can ask the same author for shorter component programs against the shared drawing. Compare each program with its own source dimensions and keep accepted component receipts when repairing another component. For a fabricated assembly with measured cross sections, use `drawForms` with source-unit dimensions and named mount points. For physical sheets, open cavities and terrains, use `surfaceGrid` with a measured profile or an explicit hole. Inspect the top and section view to ensure the space that should be open is actually empty.

For a partially finished group, `resumeComponents` maps its ID to assignments. List all parts exactly once. Each assignment takes `parts` and optional `componentReceipt` from the same author, source list and assigned part IDs. Supply a short technical brief for unfinished members. Each accepted program is recompiled against the current world drawing.

For a small change in a pointer, valve, cell boundary or melt front, give two `details` entries the same `part`, `at`, `direction` and `radius`, then set their `phase` to the two source states. The reviewer can compare physical movement at the same magnification. Keep the wide shots for context. For a mapped geological section, check the surface footprint against its mapped enclosing terrain as well as the scale and vertical elevations.

The `exploded-positions` gate requires each independent service unit to clear the others by at least 1.2% of the assembled diagonal, plus four screen pixels in both reference views. The `exploded-travel` gate continuously tests translating triangles over each segment of the eased path. The return uses the same path. Original fits are allowed only for their signed first release, across the measured engagement; any new penetration or reentry fails. A fluid immersion can begin with a wick completely enclosed by a closed liquid mesh. Identify that volume and its outlet. A starting interference between unrelated solids requires new geometry.

The author may supply service directions, `compounds` and measured `seats` in `inspection.withdrawal` for automatic fitting, or a complete version 2 `inspection.explodedLayout`. Each compound names its member IDs and a source-based physical reason. Run `node scripts/measure.cjs --probe-withdrawal draft.scene query.json` with e.g. `{"moving":["shaft"],"against":["housing"],"direction":[0,1,0],"travel":2,"phase":0.5}`. Inspect the listed initial piece pairs in the actual geometry and source. Each approved seat names `a` and `b` as `{part,piece}`, its signed unit `direction` for A relative to B, the measured `maxTravel` and its physical `reason`. A probe lists candidate fits and new blockers. Use other axes, sequence or source-supported withdrawal before accepting a route. For a captive unit give each member an identical path and keep its own label and close-up. Sample the operating cycle and add source-critical phases in `inspection.explosionPhases`. Version 2 paths and the portable control API are documented in [the embed guide](../assets/embedding.md).

For physically meaningful sides or layers, use e.g. `{"id":"outboard-cog","feature":"cassette-order","kind":"side-of-plane","a":{"part":"cassette","featureName":"smallest-cog"},"plane":{"part":"frame","at":[0,0,0],"normal":[0,0,1]},"range":[0.28,0.34],"phases":[0,0.25,0.5,0.75],"source":0}`. Both extrema of the actual transformed vertices must fit the signed band in the datum part’s frame. Derive a tighter physical interval from your source. Pair this check with surface clearances against neighboring parts and source-backed checks of the swept operating volume.

The ready-to-use display configuration lives in `view.explosion` in the native file. To fit a drawing for an existing model, run `node scripts/measure.cjs --fit-explosion model.scene`. Normal generation and repacking do this automatically. The original source dimensions, operating program, part hierarchy and editable meshes keep their own authorship record. To validate an existing layout without fitting a replacement, run `node scripts/measure.cjs --check-explosion model.scene`.

When one dimensioned profile reply is truncated or fails measurement, the generator asks the selected model to register its joints, name the members between those joints, and draw each member in a short separate table. It uses the same set of coordinates wherever two members meet. The model supplies intermediate contours, end radii and transverse directions. The assembler reruns the original mesh checks after joining the tables.
