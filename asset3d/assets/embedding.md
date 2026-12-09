# Embed an Asset3D scene

Open `viewer.html` for the complete inspector or `embed.html` for a second interface with its own palette and controls. Both use the same model. All browser dependencies ship in this folder.

## Choose a model file

| File | Contents and intended use |
| --- | --- |
| `<name>.scene` | The authoritative, versioned JSON for Asset3D. It retains the procedural geometry, pivots, materials, instrument scales, analytic motion, mechanical checks, per-part explanations and viewer settings. Use this with `asset3d.js` to reproduce the interactive exhibit. |
| `<name>.glb` | A self-contained glTF 2.0 model for interchange. It includes named physical part nodes, mesh normals and available UVs, PBR materials, embedded texture maps and two independent animation clips named **Operating cycle** and **Exploded view**. |
| `<name>.blend` | An editable Blender project with the part hierarchy, packed textures and two named Actions. Play the timeline to see the operating cycle followed by the explosion. Timeline markers identify the transition. The complete native scene is also available in the Text Editor as `model.scene`. |
| `<name>.fbx` | A binary FBX with the physical meshes, UVs, materials, embedded textures and baked animation on one timeline. The root's `asset3d_frame_ranges` custom property gives both inclusive ranges at 60 fps. An importer's animation offset may shift them. |

Each binary export carries the complete native scene as `asset3d_source` on the assembly root. Each part carries its stable ID, label, purpose and explosion vector. Modeled dial artwork and supported procedural finishes are baked into portable textures. Material appearance, particularly transparency and metallic highlights in FBX, depends on the importing renderer. The toon shader, dark-gray feature edges, section slider and HTML inspection controls are implemented by the browser runtime. An interchange player can play the exported motions or a host can read the native source to implement its own interactions.

The supplied HTML loads its sibling `.scene` by default over HTTP or HTTPS. Double-clicking the HTML uses its embedded snapshot because browsers restrict sibling file reads. A missing sidecar or an offline fetch also uses that snapshot. An invalid served scene reports an error. `scene.json` is a byte-identical compatibility copy at export time. Edit the named `.scene` for a served viewer, or regenerate the pack to refresh every representation.

## Mount the canvas

Load `asset3d.js` once and give the canvas explicit CSS width and height. Substitute your pack's scene filename in the example.

```html
<canvas id="machine" style="display:block;width:100%;height:60vh;touch-action:none"></canvas>
<script src="./asset3d.js"></script>
<script type="module">
  const response = await fetch('./microscope.scene');
  if (!response.ok) throw new Error('Could not load the model');
  const scene = await response.json();
  const viewer = Asset3D.mount(document.querySelector('#machine'), scene, {
    theme: {
      background: null,
      palette: { enamel: '#557c96', copper: '#ac714b' },
      edges: '#55595b',
      highlight: '#243c4d'
    },
    lighting: { exposure: 0.93, environment: 0.43, key: 1.55, fill: 0.40, sky: 0.85 },
    cameraDirection: [0.6, 0.31, 1],
    style: scene.view.style,
    initialState: { explode: 0, cutThrough: 0, labels: true, playing: true, speed: 1, navigation: 'orbit' }
  });
  viewer.on('selectionchange', part => {
    if (part) console.log(part.name, part.why);
  });
</script>
```

For the sidecar and offline snapshot behavior used by the supplied viewers, `Asset3D.loadScene(element)` accepts an `application/json` script containing the snapshot and a `data-src` attribute naming the scene. A transparent background lets the host supply its own backdrop. The host owns fonts, layout, controls, annotations and accessibility. A second mount creates an independent viewer. Call `viewer.destroy()` when unmounting.

## Controller

| Call | Behavior |
| --- | --- |
| `setState({explode, cutThrough})` | Each takes a continuous number from 0 to 1. |
| `setState({playing, speed, cycle})` | Pause, resume, or set playback to 0.25–4×. Seek in operating cycles. At 1× one cycle lasts `scene.period` seconds. |
| `setState({navigation})` | Use `'orbit'` or `'pan'` for a primary drag or one-finger gesture. Option/Alt-drag or a right drag pans. Space-drag also pans while the canvas has focus. Scroll or pinch to zoom. |
| `setState({labels})` | Toggle picking and inspection. During selection other parts and their feature edges fade. Clearing selection or switching labels off restores their finishes and the current section. |
| `setState({emphasizeSelection})` | Set to false for material editing. Picking, the bullseye and part text stay available while all finishes render at their normal opacity. Set to true to resume inspection. |
| `selectPart(id)` | Select by stable part ID. Use `null` to clear. |
| `focusPart(id)` / `backToAssembly()` | Isolate and enlarge a part or its instrument, then restore the previous position and section. |
| `setTheme(theme)` | Change any supplied material palette entries, feature-edge color, selection highlight, context opacity or background at runtime. `contextOpacity` ranges from 0 to 1 and defaults to 0.09 for unselected surfaces. |
| `setLighting({exposure, environment, key, fill, sky})` | Adjust studio lighting with nonnegative scalar values. Directional lighting stays fixed when the camera moves in for inspection. |
| `getState()` | Read active settings, selected ID, focus, cycle and zero-based phase. |
| `getStyle()` / `setStyle(preset)` | Read or apply the complete versioned toon preset. Each mount owns its uniforms. |
| `reset()` / `destroy()` | Restore the assembly view, or release rendering resources and listeners. |
| `on(event, handler)` | Subscribe to one viewer and receive an unsubscribe function. |

The events are `ready` and `statechange` (state), `stylechange` (preset), `selectionchange` (part or null), `phasechange` ({index,label}), `readingchange` ({value,unit,instrument}) and `anchor` ({partId,x,y,width,height,visible} in canvas CSS pixels). Render names and explanations as selectable HTML text in normal page layout outside the canvas. Call `Asset3D.attachMarker(viewer,{canvas,svg})` to track the selected surface with a fixed-size charcoal and white bullseye. Place the SVG over the canvas, with absolute inset zero and 100% width and height, as in `embed.html`. An optional `avoid` element hides the dot when it passes beneath a control. The helper returns a cleanup callback and cleans itself up on `destroy`. The earlier `attachLeader` name is also accepted and renders the same dot. The `anchor` event remains available to custom hosts. For an enlarged scale, use `Asset3D.drawDial(canvas,instrument,value,true)` and display the numeric value and unit as text.

## Toon presets and material colors

The viewer uses the `asset3d.toon` version 1 preset embedded in `scene.view.style`. The kit includes the same preset as `toon-style.json`. Pass the parsed preset as the `style` option at mount, or call `viewer.setStyle(preset)` later. Subscribe to `stylechange` to save edits in your host. `Asset3D.styleControls()` supplies the four controls and their ranges. `Asset3D.defaultStyle()` returns the factory settings.

The toon layer bands the actual shadowed light on a surface and shapes its reflected highlights. The four settings control mix, band count, band softness and shadow lift. A mix of zero displays the underlying physical materials. The layer preserves pigments, surface patterns, glass opacity and calibrated dial artwork. Existing version 1 presets load with the expanded tonal range. Model colors live in `scene.view.theme.palette`; a piece can specify a real finish with `color: "#RRGGBB"`. A host palette override takes priority for that material family. Model-specific metalness, roughness and procedural surface texture live in the optional `scene.finishes` map. A material key applies its finish to the whole family, or a piece can select a named entry using `finish`. Supported patterns are `plain`, `brushed` and `wood`. The preset contains only the lighting-band settings and travels between models.

## Scene data

Feature edges include geometric creases and visible contact seams between opaque parts. Contact seams use stable part IDs and the rendered surface depths, follow motion and clipping, and share the host’s `theme.edges` color.

Version 1 uses a right-handed, Y-up frame with the front facing +Z. The root records `format`, `version`, `title`, `summary`, `period`, `stages`, `view`, `parts`, `checks`, `scope` and `sources`. Material names such as `enamel`, `steel`, `silver`, `wood`, `rubber`, `glass` and `water` are semantic palette keys. Override them per host. Geometry is expressed in assembly units. Review the scope before applying real-world dimensions to an illustrative scene.

Reviewed custom scenes include `physicalInventory`. Its inclusive per-part piece ranges record the identified physical feature or material.

Each part has a stable `id`, a `name`, a `why` label, a shell flag, a local rest origin `at`, optional rest rotations in degrees, and local geometric `pieces`. A parent transmits operating motion. A part's `explode` vector is in world axes and affects only the inspection display. Instruments include an ordered scale and phase/value samples. The pointer, enlarged scale and text reading share one value. Runtime inspection settings leave the input scene data intact.

The standalone HTML also contains the independent runtime under the script ID `asset3d-runtime` and the JSON under `scene-data`. The pack also provides those resources as independent files.
