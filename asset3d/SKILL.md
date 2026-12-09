---
name: asset3d
description: Create an animated, explodable Three.js model of an object with the active agent or a user-selected model. Deliver an offline HTML viewer, portable canvas runtime, native .scene, GLB, FBX and Blender files. Use for /asset3d object requests and interactive technical cutaways.
---

# Asset3D

Interpret the text after `/asset3d` or `$asset3d` as the requested object, variant, and visual preferences. Generate the artifact in the user's workspace. Resolve `scripts/` relative to this skill. The renderer and model are reusable independently of the example interface.

Run `python3 <skill>/scripts/generate.py 'a coffee machine'` from the target workspace. Pass the subject as one literal argument. Use `--out <file.html>` for a specific destination. Deliver the HTML, sibling `.scene` and model pack. Use `--html-only` for an explicit single-file request.

## Use the current model

A fresh installation uses the agent running the skill. Invoke the generator normally. When it exits with code 3, read the printed `request.json`, use your current model to answer its messages and write the resulting JSON object to its `reply_file`. Repeat the original command and handle each design, review or correction request until it prints the deliverables. Do this within the current chat. The same mechanical, inventory and export checks apply to every author.

Use a provider or model specified by the user for this invocation. Each person can also set a private default. A command-line choice takes precedence over `ASSET3D_PROVIDER`, which takes precedence over the saved preference. `--model` and `ASSET3D_MODEL` select a model ID. API credentials alone leave the active agent in charge. To return to the current agent for a single request, pass `--provider host`.

| Author | Configuration for direct generation |
| --- | --- |
| Current agent | The default in a new installation. Uses the active model and the host's existing sign-in. |
| llama.cpp | Choose `--provider llamacpp --base-url http://127.0.0.1:8080/v1`. A server with a single model supplies its ID. Set `--model` when several are served. |
| OpenAI | Choose `--provider openai` and set `--model` or `OPENAI_MODEL`. Direct API access reads `OPENAI_API_KEY` and optionally `OPENAI_BASE_URL`. |
| Anthropic | Choose `--provider anthropic` and set `--model` or `ANTHROPIC_MODEL`. Direct API access reads `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` and optionally `ANTHROPIC_BASE_URL`. |

To save a private preference, run `python3 <skill>/scripts/generate.py --set-default-provider <provider>` with optional `--model` and `--base-url`. Use `--set-default-provider host` to restore the installation default. Provider settings live outside the shared skill in the user's Asset3D configuration directory. Existing scripts can also select an API endpoint using `ASSET3D_BASE_URL`.

Generation uses Python 3.9+ and Node.js. The default pack additionally uses Chrome or Chromium and Blender with the glTF and FBX tools (tested with Blender 4.5 LTS). Set `ASSET3D_CHROME` or `ASSET3D_BLENDER` to the executable if needed. Opening the resulting viewer needs only a WebGL 2 browser. The generator caches accepted designs by provider, model, prompt and references. Repack an existing `.scene` to reproduce that design independently of the model service.

## Model the actual subject

The built-in reference assemblies cover a single-boiler espresso machine, fixed-ring planetary reduction, a single-cylinder four-stroke engine, a simplified human heart, and an upright binocular brightfield microscope. Preserve the requested subtype. A moka pot, a two-stage gearbox, a V8 and an electron microscope need their own geometry.

For other subjects or specific products, **gather the references yourself**. Use an exploded parts drawing, technical manual, anatomical atlas, or the user's drawings to establish the silhouette, relative dimensions, part interfaces and operating sequence. Use a reference with redistribution rights for any copied geometry. Write a short JSON reference in the working directory and pass it with `--reference <path>`. This selects custom geometry. Example structure:

```json
{
  "facts": "Source-supported shape, arrangement, mating points, what drives what, and the timing or speed relationship. Distinguish measured dimensions from representative ratios.",
  "scope": "Name the modeled variant and the specific idealizations used.",
  "sources": [{"title": "Title of the drawing or technical source", "url": "https://example.org/actual-source"}]
}
```

For mechanisms with known pin, port or bore coordinates, add a source-derived `rig` to the reference. It has `period`, `stages`, `checks`, and `parts`. Specify a stable ID, parent-local `at`, world-space `explode` vector, `shell` flag and any motion for each part. Supply either dimensioned `pieces` or a `form` description with contact surfaces and local extents for the authoring model. Fixed pieces can include sourced triangle meshes with `shape: "mesh"`, local `vertices`, triangular `faces` and a semantic `mat`. The authoring model supplies the missing mesh detail and labels. Use this path to correct conflicting model-generated geometry, using the real dimensions and the same sampled checks. See [the supported geometry and checks](scripts/scene_prompt.txt) when writing a rig. A reference can include a verified `summary`.

A part should be recognizable by its form in isolation. Favor profiles, hollow walls, fitted shafts, flanges, correct bores, routed conduits, and genuinely curved anatomy. For inert objects, show a real operating, use, or assembly sequence. A spinning camera cannot substitute for explaining how the object functions. Leave rigid supports stationary during operation. Use the exploded view to move every component into its own inspection lane.

Every visible mesh needs a physical identity in the reference, including small moving pieces. Explain invisible light paths, current and forces in the label text. Use a real mechanism to show the process. Real transported material needs a source and destination on physical components and a path in one local frame. The generator checks its world-space endpoints. If an input drawing or an existing rig includes symbolic tracers, omit them from the working rig and recheck the physical parts. A mechanism with just one moving part can demonstrate its action against a fixed support. Inspect the assembled cycle from two angles for detached pieces and check indexing, dwells and clearance where they matter. Use actual materials, coatings and identification bands. The reference can set semantic material colors in a top-level `palette` map, and each mesh can specify a source-supported `color`.

The generator samples the actual renderer kinematics and validates declared constraints. It checks gear pitch, phase and ratio, pin closure, axial travel, ports or timing as appropriate. The authoring model also records the physical counterpart of every custom mesh in a piece-by-piece inventory checked for complete coverage. Resolve specific validation failures through the source notes and geometry. Keep the mechanical checks. If the source cannot establish a critical fact or the result still fails inspection, identify it before presenting the asset as accurate. Quantitative analysis requires independently supported dimensions, loads and material data.

## Inspect the result

Run `node <skill>/scripts/check-view.mjs <viewer.html> <scratch-capture-directory>`. It exercises the published HTML and saves assembled, sectioned, exploded and focused views. On systems with a different Chrome or Chromium executable, set `ASSET3D_CHROME` to its path. An available WebGL browser can also be used directly. Look at these images beside the subject reference. Check fit and motion through a cycle, legibility in both viewport sizes and whether close-ups reveal the actual part. Correct visual or mechanical mismatches before delivery.

Place part names and explanations in a fixed HTML inspector outside the canvas. Use selectable, wrapping text at normal CSS size. Mark the selected surface with just a fixed-size charcoal and white bullseye. Fade surrounding parts to 9% of their normal opacity during inspection. Keep the label in its dock. Verify the label and marker over light, dark and saturated materials on desktop and mobile. Physical dial markings belong on the instrument itself.

The design uses studio-shaded materials, dark-gray feature edges as its only line treatment and an isolated close-up for each component. Use the shared renderer and its highlight-compressing tone mapping for every subject. Inspect the brightest metal at close range for retained color and surface detail. Every instrument face needs readable marks and units, a pointer driven by the same quantity as its enlarged text reading, and a numeric readout. Scale markings and essential information must remain readable when the component is enlarged. Inspect fitted housings, seats and mounting faces from two angles. Their visible joints should read in dark gray when assembled and open cleanly as the parts separate. The shared renderer uses part identity and surface depth to find contact seams. Keep the assembled silhouette legible at the default zoom.

Link the verified HTML, native scene, and model pack. The HTML reads the sibling `.scene` when served and carries an embedded snapshot for offline opening. The ZIP includes the same scene, GLB, FBX, Blender project, canvas runtime, an independent interface and the integration guide. The generator reopens all three binary formats in Blender and checks part identities, hierarchy, mesh counts, texture packing and sampled operating and exploded poses before caching them. Use the native scene and runtime for the live controls and toon finish. The exchange files store mesh materials and keyframed motion. Detailed format behavior is in [the embed guide](assets/embedding.md). Preserve stable part IDs, semantic palette keys, and renderer events when editing an asset. The host supplies its own UI, color scheme and accessibility. State meaningful idealizations from the model's scope.

## Apply a finish

Ship each viewer with its toon preset embedded in the model. Keep finish authoring separate from the model and its inspection controls. The preset shapes shadow and reflection bands. Pigment, texture, metalness, roughness and opacity belong to the individual materials.

For one generation, pass `--style <preset.json>`. When the user asks to make an exported preset their default for future models, run `python3 <skill>/scripts/generate.py --set-default-style <preset.json>`. This preference is stored outside the installed skill. To update an existing valid scene and its portable kit, run `python3 <skill>/scripts/generate.py --scene <asset.scene> --style <preset.json> --out <new.html>`. The independent API and event examples ship in [the embed guide](assets/embedding.md).
