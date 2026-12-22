# Feature Research & Implementation Plan
## Terraviridis Para Viewer - 5 New Features

**Codebase Summary**: Flask backend (~1075 lines) with PyVista/VTK for mesh operations. THREE.js r128 frontend (~2991 lines) with binary packed data transfer. Left sidebar has controls for slices, STL, glyphs, streamlines. Top bar has camera, display, legend, export dropdowns. Rhino3D-style controls (RMB=orbit, Shift+RMB=pan). Existing raycasting infrastructure for orbit center picking, line seed drawing, and walkthrough ground detection.

---

## FEATURE 1: Probe / Point Query Tool

### Recommended Approach: Hybrid (client raycast + server interpolation)

The click-to-probe workflow has two distinct stages that map naturally to client and server:

**Stage 1 (Client)**: Use THREE.js `Raycaster` to find the 3D click point on a visible mesh surface. The codebase already has this pattern in 4 places: orbit center picking (line 134), line seed picking (line 1971), box drag interaction (line 1756), and walkthrough ground detection (line 2856). The implementation is well understood.

**Stage 2 (Server)**: Send the 3D coordinates to Flask, use PyVista/VTK to interpolate field values. This is necessary because:
- Client-side vertex data only contains the *active* field's scalar values, not all fields
- Interpolation on unstructured meshes requires the mesh connectivity and cell topology that only exists server-side
- VTK's `vtkProbeFilter` handles all cell types (tetrahedra, hex, polyhedra) correctly with proper barycentric interpolation inside cells
- The slice mesh vertices may not coincide with the original volume mesh cell centers, so you need the full 3D volume mesh for accurate interpolation anyway

### Backend API

**Endpoint**: `GET /api/probe?case=<path>&timestep=<ts>&x=<float>&y=<float>&z=<float>`

**Implementation**:
```python
@app.route('/api/probe')
def api_probe():
    case_path = request.args.get('case', '')
    timestep = float(request.args.get('timestep', '500'))
    x = float(request.args.get('x'))
    y = float(request.args.get('y'))
    z = float(request.args.get('z'))

    mesh = get_mesh(case_path, timestep)

    # Create a single-point polydata for probing
    probe_point = pv.PolyData(np.array([[x, y, z]]))
    result = probe_point.sample(mesh)  # PyVista's sample() uses vtkProbeFilter

    if result.n_points == 0:
        return jsonify({'error': 'Point outside mesh domain'}), 400

    values = {}
    for name in result.point_data:
        arr = result.point_data[name]
        if arr.ndim == 2:
            values[name] = arr[0].tolist()  # vector: [ux, uy, uz]
            values[f'mag({name})'] = float(np.linalg.norm(arr[0]))
        else:
            values[name] = float(arr[0])    # scalar

    return jsonify({
        'x': x, 'y': y, 'z': z,
        'values': values,
        'inside': bool(result.point_data.get('vtkValidPointMask', [1])[0])
    })
```

**Key detail**: `vtkProbeFilter` (used by `pv.sample()`) returns a `vtkValidPointMask` array indicating whether the probe point is inside the source mesh. If the point is outside, the field values will be zero/default -- you must check this mask and communicate it to the user.

**Important caveat on `get_mesh()`**: Currently `get_mesh()` only loads U (and computes mag(U)). To probe all fields (p, k, nut, etc.), you need to either:
1. Load all fields when probing (slower first probe, but more useful)
2. Accept a `fields` parameter and only probe requested fields
3. Load a "full mesh" variant alongside the lightweight one

Recommendation: Add a `get_mesh_full(case_path, timestep)` function that loads all fields, with its own cache. Use it only for probing. The first probe will be slower (~5-10s) but subsequent probes will be instant from cache.

### Frontend UI

**Activation**: Add a probe tool button to the top bar (next to camera dropdown):
```html
<button id="btnProbe" title="Probe Tool (click to query field values)">
    <span class="material-icons">pin_drop</span>
</button>
```

When active, the button gets an "active" CSS class (highlighted), and the cursor changes to crosshair.

**Click handler**: Very similar to the existing `_pickingCenter` pattern:
1. Set `_probing = true` when button clicked
2. On left-click in viewport, raycast against all visible meshes
3. Send hit point to `/api/probe`
4. Display results in a floating tooltip near the click point

**Result display**: Floating HTML div positioned near the click, styled like a tooltip:
```
Location: (523.4, -12.7, 1.5)
---------------------------
mag(U): 3.247 m/s
U: (2.1, -1.8, 1.5) m/s
p: -4.231 m^2/s^2
k: 0.892 m^2/s^2
nut: 0.0342 m^2/s
```

The tooltip should:
- Be closeable (X button or click elsewhere)
- Support multiple simultaneous probes (click multiple points, each gets a marker + tooltip)
- Each probe point gets a small sphere marker in the scene (like `_centerMarker`)
- A "Clear All Probes" button removes all markers/tooltips

**Probing inside the volume (not on a surface)**: This is harder because you can't raycast to an arbitrary interior point. Two approaches:
1. **Manual coordinate entry**: Add X/Y/Z input fields in the probe panel for typing coordinates directly
2. **Probe on slice plane**: When the user clicks on a slice plane mesh, the hit point IS inside the volume (it's on the slice). This is the most natural workflow and works automatically.
3. **Depth slider**: After clicking a surface, let the user adjust a depth slider to move the probe point along the ray direction into the volume. This is advanced and can be deferred.

For the initial implementation, just probing on visible surfaces (slice planes + STL) covers 95% of use cases.

### Libraries/Dependencies
- None new. Uses existing THREE.js Raycaster and existing PyVista/VTK.

### Estimated Complexity: **Medium**
- Backend: ~40 lines (endpoint + full mesh loader)
- Frontend: ~120 lines (button, click handler, tooltip rendering, markers)
- Time: 3-4 hours

### Gotchas & Edge Cases
1. **Performance**: First probe may be slow if full mesh isn't cached. Show a loading spinner on the tooltip.
2. **Mesh boundary**: Points exactly on domain boundaries may give interpolation artifacts. Check `vtkValidPointMask`.
3. **STL surface probing**: If user clicks on the building STL (which has no field data), you still get valid 3D coordinates -- the probe will work because `vtkProbeFilter` samples from the volume mesh at that location.
4. **Camera interaction conflict**: When probing is active, left-click must NOT trigger orbit. The existing pattern (used for orbit center picking) sets `controls.mouseButtons.LEFT = -1` which already disables left-click orbit.
5. **Multiple timesteps**: Probed values are for the loaded timestep only. Display the timestep in the tooltip.

---

## FEATURE 2: Line Plot Extraction

### Recommended Approach: Server-side sampling + client-side charting

PyVista's `sample_over_line()` wraps VTK's `vtkProbeFilter` applied along a line of sample points. This is the correct approach because interpolation on unstructured meshes must happen where the mesh topology exists (server).

### Backend API

**Endpoint**: `GET /api/line_sample?case=<path>&timestep=<ts>&field=<field>&ax=<float>&ay=<float>&az=<float>&bx=<float>&by=<float>&bz=<float>&resolution=<int>`

**Implementation**:
```python
@app.route('/api/line_sample')
def api_line_sample():
    case_path = request.args.get('case', '')
    timestep = float(request.args.get('timestep', '500'))
    field = request.args.get('field', 'mag(U)')
    ax, ay, az = float(request.args.get('ax')), float(request.args.get('ay')), float(request.args.get('az'))
    bx, by, bz = float(request.args.get('bx')), float(request.args.get('by')), float(request.args.get('bz'))
    resolution = int(request.args.get('resolution', '200'))

    mesh = get_mesh(case_path, timestep)  # or get_mesh_full for all fields

    line = pv.Line((ax, ay, az), (bx, by, bz), resolution=resolution)
    sampled = line.sample(mesh)

    # Distance along line
    pts = sampled.points
    dist = np.sqrt(np.sum(np.diff(pts, axis=0)**2, axis=1))
    cumulative_dist = np.concatenate([[0], np.cumsum(dist)])

    # Extract field values
    if field == 'mag(U)' and 'U' in sampled.point_data:
        values = np.linalg.norm(sampled.point_data['U'], axis=1)
    elif field in sampled.point_data:
        arr = sampled.point_data[field]
        values = np.linalg.norm(arr, axis=1) if arr.ndim == 2 else arr
    else:
        return jsonify({'error': f'Field {field} not found'}), 400

    # Mask invalid points (outside mesh)
    mask = sampled.point_data.get('vtkValidPointMask', np.ones(len(values)))

    return jsonify({
        'distance': cumulative_dist.tolist(),
        'values': values.tolist(),
        'valid_mask': mask.tolist(),
        'points': pts.tolist(),
        'field': field,
        'total_length': float(cumulative_dist[-1]),
        'n_samples': int(resolution),
    })
```

**Sample count**: 200 is a good default. For typical CFD domains (500-2000m scale), 200 points gives ~2.5-10m spacing which captures all relevant gradients. Allow user to set 50-500 via a slider.

### Frontend Chart Library

**Recommendation: Chart.js (v4)**

Rationale:
- Lightweight (~60KB minified), no heavy dependencies
- Line charts are its bread and butter -- exactly what's needed
- Tooltip support out of the box
- Easy to add zoom/pan via the `chartjs-plugin-zoom` plugin
- Already uses a canvas renderer (no SVG DOM overhead for 200-500 points)
- CDN available, single script tag

Alternatives considered:
- **Plotly.js**: Already used in `dashboard.js` but NOT in `viewer.js`. Adding it just for line plots would add ~3MB. Overkill.
- **D3.js**: Powerful but requires significant boilerplate for a simple line chart. Better for custom/unusual visualizations.
- **uPlot**: Extremely fast but less polished tooltips. Good if performance matters (it doesn't at 200 points).

Add to `index.html`:
```html
<script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/chartjs-plugin-zoom@2/dist/chartjs-plugin-zoom.min.js"></script>
```

### Frontend UI

**Defining the two endpoints**: Reuse the existing line seed mechanism. The tool already has:
- "Draw Line" button (`btnDrawLine`) for clicking two points in the viewport
- Point A / Point B coordinate fields with manual entry
- Draggable endpoint spheres

Add a "Line Plot" section below the Stream Tracer card in the sidebar:
```html
<div class="card">
    <div class="card-header"><span class="material-icons">show_chart</span> Line Plot</div>
    <div class="card-body">
        <button id="btnDrawLinePlot" class="btn-sm">Draw Line (click 2 points)</button>
        <div class="triple-row">
            <label>Pt A</label>
            <div class="triple-field"><label>x</label><input type="number" id="vLinePlotAX" class="inp num" value="0"></div>
            <div class="triple-field"><label>y</label><input type="number" id="vLinePlotAY" class="inp num" value="0"></div>
            <div class="triple-field"><label>z</label><input type="number" id="vLinePlotAZ" class="inp num" value="1.5"></div>
        </div>
        <div class="triple-row">
            <label>Pt B</label>
            <div class="triple-field"><label>x</label><input type="number" id="vLinePlotBX" class="inp num" value="500"></div>
            <div class="triple-field"><label>y</label><input type="number" id="vLinePlotBY" class="inp num" value="0"></div>
            <div class="triple-field"><label>z</label><input type="number" id="vLinePlotBZ" class="inp num" value="1.5"></div>
        </div>
        <div class="slider-row">
            <span>Samples</span>
            <input type="range" id="sldLineSamples" min="50" max="500" step="10" value="200">
            <input type="number" id="vLineSamples" class="slider-val" value="200">
        </div>
        <label class="chk"><input type="checkbox" id="chkShowLine" checked> Show Line in 3D</label>
        <button id="btnApplyLinePlot" class="btn-primary">
            <span class="material-icons">show_chart</span> Generate Plot
        </button>
        <button id="btnExportCSV" class="btn-sm" style="display:none">Export CSV</button>
    </div>
</div>
```

**Chart display**: Slide-up panel at the bottom of the viewport (like a console in an IDE), 250px tall, resizable:
```html
<div id="chartPanel" style="display:none;">
    <div class="chart-header">
        <span id="chartTitle">Line Plot</span>
        <button id="btnCloseChart" class="btn-icon"><span class="material-icons">close</span></button>
    </div>
    <canvas id="linePlotCanvas"></canvas>
</div>
```

The chart panel overlays the bottom of the viewport and shrinks the 3D view. When closed, the 3D view expands back.

**3D line visualization**: Draw the sample line in the viewport using `THREE.Line` (dashed, colored differently from glyphs). Optionally show sample point markers. Use the existing line seed visual code as reference (`_lineSeedLine` at line 35 of viewer.js).

**CSV Export**:
```javascript
function exportCSV(data) {
    let csv = 'Distance(m),X,Y,Z,' + data.field + '\n';
    for (let i = 0; i < data.distance.length; i++) {
        csv += `${data.distance[i].toFixed(3)},${data.points[i][0].toFixed(3)},${data.points[i][1].toFixed(3)},${data.points[i][2].toFixed(3)},${data.values[i].toFixed(6)}\n`;
    }
    const blob = new Blob([csv], {type: 'text/csv'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `line_plot_${data.field}.csv`;
    a.click();
}
```

**Multiple fields on same chart**: Add a "multi-field" checkbox. When enabled, make separate API calls for each field (U, p, k, nut, mag(U)), and plot them on the chart with dual Y-axes (velocity on left, pressure on right). Chart.js supports multiple Y-axes natively.

### Libraries/Dependencies
- Chart.js v4 (~60KB CDN)
- chartjs-plugin-zoom (optional, ~30KB CDN) for pan/zoom on chart

### Estimated Complexity: **Medium**
- Backend: ~50 lines
- Frontend: ~200 lines (UI + chart setup + CSV export + 3D line)
- Time: 4-5 hours

### Gotchas & Edge Cases
1. **Line outside mesh**: Some sample points along the line may be outside the volume mesh. Use `vtkValidPointMask` to identify these and either show them as gaps in the chart or as dashed segments.
2. **Building intersection**: If the line passes through a building (solid obstacle), field values there are meaningless (the mesh has no cells inside the building). These points will show as invalid via the mask.
3. **Performance**: 200-500 sample points is trivial for both VTK probing and Chart.js rendering. No performance concerns.
4. **Reuse of line seed mechanism**: Consider sharing the A/B point infrastructure with the streamline line seed to avoid code duplication. Possibly make a generic "define two points in 3D" utility.
5. **Chart resize**: When the chart panel opens/closes, call `renderer.setSize()` and `camera.updateProjectionMatrix()` to resize the 3D viewport.

---

## FEATURE 3: Pedestrian Wind Comfort Mapping (Lawson / NEN 8100)

### Criteria Research

#### Lawson LDDC (2001) Criteria

The Lawson Comfort Criteria (sometimes called "Lawson LDDC" after the London Docklands Development Corporation variant) classifies pedestrian-level wind based on **mean wind speed** at pedestrian height (typically 1.5m above ground). The thresholds define what activity is "comfortable" at each wind speed:

| Category | Mean Wind Speed Threshold | Description |
|---|---|---|
| Sitting (long) | < 2.5 m/s | Parks, cafe terraces, outdoor seating |
| Sitting (short) | < 4.0 m/s | Bus stops, short-term sitting |
| Standing | < 6.0 m/s | Building entrances, window shopping |
| Walking (leisure) | < 8.0 m/s | General pedestrian areas |
| Walking (business) | < 10.0 m/s | Purposeful walking corridors |
| Uncomfortable | 10-15 m/s | Hair disturbed, difficulty with umbrella |
| Dangerous | > 15 m/s | Risk of being blown off balance |

**Important nuance**: A "full" Lawson assessment uses the **annual probability of exceedance** approach:
- For each wind direction (typically 12 or 16 sectors), run a steady-state CFD simulation
- Extract the pedestrian-height wind speed field from each simulation
- Weight each direction by its meteorological frequency (from a wind rose / Weibull distribution)
- For each ground-level point, compute the cumulative probability that the wind speed exceeds the threshold
- A point is classified into a comfort category based on the percentage of time the threshold is exceeded (commonly: exceeded less than 5% of the time)

However, for a **single-direction analysis** (which is what this tool works with), you can still produce a useful "wind speed category map" that shows which Lawson category corresponds to the local wind speed in that specific wind direction. This is commonly done in practice as a preliminary assessment.

#### NEN 8100 (2006, Netherlands)

NEN 8100 uses a similar concept but with different threshold values and a probability-based classification:

| Quality Class | Activity | Wind Speed Threshold | Max Exceedance Probability |
|---|---|---|---|
| A (Good) | Traversing | 5 m/s | < 5% of hours per year |
| B (Good) | Strolling | 5 m/s | 5-10% |
| C (Moderate) | Strolling | 5 m/s | 10-20% |
| D (Poor) | Walking | 5 m/s | 20-30% |
| E (Bad) | Uncomfortable | 5 m/s (15 m/s danger) | > 30% |

NEN 8100 also has a **danger criterion**: wind speed > 15 m/s should not be exceeded more than 0.3% of the time.

**For single-direction implementation**, NEN 8100 is less meaningful because it's inherently probability-based. The Lawson category map is more appropriate for single-direction visualization.

### Implementation Approach: Server-side slice + client-side categorical coloring

**Step 1**: Extract a horizontal slice at pedestrian height (reuse existing slice infrastructure).
This is already built -- the XY horizontal slice at Z=1.5m is exactly what's needed.

**Step 2**: For each vertex on the slice, classify the wind speed into a comfort category.

**Step 3**: Apply a discrete categorical colormap (not the continuous Jet/Turbo/Coolwarm).

### Detailed Implementation

#### Backend Option A: Reuse existing `/api/slice` (Recommended for v1)

The existing slice endpoint already returns per-vertex magnitudes (mag(U)). The comfort classification can be done **entirely client-side** using these magnitudes:

```javascript
const LAWSON_CATEGORIES = [
    { name: 'Sitting (long)',  maxSpeed: 2.5,  color: [0.20, 0.60, 0.33] },  // green
    { name: 'Sitting (short)', maxSpeed: 4.0,  color: [0.60, 0.80, 0.20] },  // lime
    { name: 'Standing',        maxSpeed: 6.0,  color: [1.00, 0.92, 0.23] },  // yellow
    { name: 'Walking (leisure)', maxSpeed: 8.0, color: [1.00, 0.60, 0.00] },  // orange
    { name: 'Walking (business)', maxSpeed: 10.0, color: [0.96, 0.26, 0.21] }, // red
    { name: 'Uncomfortable',   maxSpeed: 15.0, color: [0.61, 0.15, 0.69] },  // purple
    { name: 'Dangerous',       maxSpeed: Infinity, color: [0.27, 0.00, 0.33] }, // dark purple
];

function applyLawsonColors(magnitudes) {
    const colors = new Float32Array(magnitudes.length * 3);
    for (let i = 0; i < magnitudes.length; i++) {
        const speed = magnitudes[i];
        for (const cat of LAWSON_CATEGORIES) {
            if (speed <= cat.maxSpeed) {
                colors[i*3]   = cat.color[0];
                colors[i*3+1] = cat.color[1];
                colors[i*3+2] = cat.color[2];
                break;
            }
        }
    }
    return colors;
}
```

This approach is fast (no server round-trip for recoloring) and leverages the existing slice data.

#### Backend Option B: Dedicated comfort endpoint (for multi-direction)

For a proper multi-direction Lawson assessment, you'd need:

```python
@app.route('/api/comfort_map')
def api_comfort_map():
    """
    Multi-direction comfort assessment.
    Expects multiple cases (different wind directions) to be available.
    """
    case_paths = request.args.getlist('cases')  # list of case paths
    frequencies = [float(f) for f in request.args.getlist('freq')]  # wind rose weights
    z_height = float(request.args.get('z', '1.5'))
    standard = request.args.get('standard', 'lawson')  # or 'nen8100'

    # For each case, extract horizontal slice at z_height
    speed_fields = []
    for case_path in case_paths:
        mesh = get_mesh(case_path, timestep)
        sliced = fast_slice(mesh, [0,0,1], [0,0,z_height])
        if 'U' in sliced.point_data:
            speeds = np.linalg.norm(sliced.point_data['U'], axis=1)
        speed_fields.append(speeds)

    # Weighted combination
    weighted_speed = sum(f * s for f, s in zip(frequencies, speed_fields))
    # ... classify into categories ...
```

This is significantly more complex and should be a Phase 2 feature. For v1, the single-direction approach is sufficient and immediately useful.

### Frontend UI

Add a "Comfort Map" card to the sidebar, or add it as a mode toggle within the existing Slice Planes card:

```html
<div class="card">
    <div class="card-header"><span class="material-icons">directions_walk</span> Wind Comfort</div>
    <div class="card-body">
        <div class="form-row">
            <label>Standard</label>
            <select id="selComfortStd" class="inp">
                <option value="lawson">Lawson LDDC</option>
                <option value="nen8100">NEN 8100</option>
                <option value="custom">Custom Thresholds</option>
            </select>
        </div>
        <div class="slider-row">
            <span>Height (m)</span>
            <input type="range" id="sldComfortZ" min="0.5" max="5" step="0.1" value="1.5">
            <input type="number" id="vComfortZ" class="slider-val" value="1.5">
        </div>
        <label class="chk"><input type="checkbox" id="chkComfortMode"> Enable Comfort Map</label>
        <button id="btnApplyComfort" class="btn-primary">
            <span class="material-icons">map</span> Generate Comfort Map
        </button>
    </div>
</div>
```

**Comfort legend**: Replace the continuous colorbar with a categorical legend when comfort mode is active:
```html
<div id="comfortLegend" style="display:none;">
    <!-- Each category as a colored box + label -->
    <div class="comfort-cat" style="background:#339933;">Sitting (long) < 2.5 m/s</div>
    <div class="comfort-cat" style="background:#99cc33;">Sitting (short) < 4.0 m/s</div>
    ...
</div>
```

### Wind Speed Ratio (U/Uref)

The tool already stores `Uref` from `ABLConditions` (visible in `selectedCase.abl.Uref`). Two approaches:

1. **Absolute speed** (recommended for single-direction): Use mag(U) directly. The Lawson thresholds are defined in absolute m/s.
2. **Speed ratio U/Uref**: Useful for comparing across simulations with different reference speeds. Can be offered as a toggle.

For a single-direction comfort map, absolute speed is correct because the Lawson thresholds are in m/s.

### Gust Factor

Some Lawson variants use peak gust speed rather than mean speed. The relationship is:
```
U_gust = U_mean * (1 + g * I_u)
```
where `I_u` is the turbulence intensity and `g` is the peak factor (typically 3.0-3.5).

Turbulence intensity can be computed from OpenFOAM fields:
```
I_u = sqrt(2/3 * k) / mag(U)
```

Both `k` and `U` are available from OpenFOAM. This could be a "Use gust speed" checkbox that multiplies mag(U) by `(1 + 3.0 * sqrt(2/3 * k) / mag(U))`.

**Implementation note**: This requires loading the `k` field alongside `U`. Currently `get_mesh()` only loads `U`. The gust calculation should be done server-side (add `k` to the loaded fields when comfort mode is active).

### Libraries/Dependencies
- None new for single-direction v1

### Estimated Complexity: **Medium-High**
- Backend: ~30 lines (modify get_mesh to optionally load k for gust)
- Frontend: ~150 lines (comfort coloring function, categorical legend, UI controls)
- Time: 5-6 hours for v1 (single direction), additional 8-10 hours for multi-direction

### Gotchas & Edge Cases
1. **Threshold values vary by source**: Different references cite slightly different values. The values above are from Lawson (1978) as refined by LDDC. Always cite the source in the UI/documentation.
2. **Pedestrian height interpretation**: 1.5m is measured from the local ground, not from Z=0. If the terrain is not flat, the correct approach is to offset 1.5m above the ground surface. For a flat domain with ground at Z=zGround, the slice should be at Z=zGround+1.5. The tool already has `zGround` from ABLConditions.
3. **Near-building effects**: Wind accelerates around building corners, creating localized high-speed jets. These are the most interesting features in a comfort map. The slice resolution must be fine enough to capture them (the VTK slice already provides full mesh resolution).
4. **Color perception**: The 7-category Lawson colormap must be distinguishable by colorblind users. Use a colorbrewer-style diverging palette, not just red-green.
5. **NEN 8100 requires probability data**: For a truly correct NEN 8100 assessment, you need hourly wind data for the site, not just CFD results. For single-direction, show a warning that this is a simplified assessment.
6. **Interaction with existing colormap**: When comfort mode is active, the normal continuous colormap should be overridden. When comfort mode is deactivated, restore the previous colormap. Store the original vertex colors before overwriting.

---

## FEATURE 4: North Arrow and Scale Bar

### Recommended Approach: HTML overlay (not THREE.js objects)

HTML/CSS overlays are the correct approach because:
- They remain crisp at all zoom levels (no pixelation)
- They don't interfere with 3D mouse interaction (raycasting, orbit)
- They're easier to style consistently with the rest of the UI
- They automatically handle DPI scaling
- Scale bar text labels don't need to face the camera

THREE.js HUD rendering would require a separate orthographic camera, manual text sprite management, and custom render passes. Not worth the complexity.

### North Arrow Implementation

The north arrow must rotate based on camera azimuth (yaw) relative to the "north" direction in the OpenFOAM domain.

**Configurable north direction**: Add to case metadata. The OpenFOAM `ABLConditions` already has `flowDir` which indicates the wind direction. North could be:
- Explicitly set by the user (compass bearing of +X axis)
- Inferred from `flowDir` if the user specifies which compass direction the wind comes from
- Default: +Y = North (common in CFD/GIS convention)

```javascript
// North direction in model space (configurable)
let northVector = new THREE.Vector3(0, 1, 0); // default: +Y = North
let northAngle = 0; // degrees clockwise from +Y that true North points

function updateNorthArrow() {
    // Get camera azimuth: project camera direction onto XY plane
    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);

    // Azimuth of camera view direction in model XY plane
    const camAzimuth = Math.atan2(camDir.x, camDir.y); // angle from +Y

    // North arrow rotation = camera azimuth + north offset
    const arrowRotation = -camAzimuth + northAngle * Math.PI / 180;

    const arrowEl = document.getElementById('northArrow');
    arrowEl.style.transform = `rotate(${arrowRotation * 180 / Math.PI}deg)`;
}
```

**HTML structure**:
```html
<div id="northArrow" style="position:absolute; top:80px; right:20px; width:50px; height:50px;">
    <svg viewBox="0 0 50 50" width="50" height="50">
        <polygon points="25,5 30,25 25,20 20,25" fill="#e74c3c"/>  <!-- north (red) -->
        <polygon points="25,45 30,25 25,30 20,25" fill="#666"/>     <!-- south (grey) -->
        <text x="25" y="3" text-anchor="middle" fill="#e74c3c" font-size="10" font-weight="bold">N</text>
    </svg>
</div>
```

Call `updateNorthArrow()` inside the `animate()` loop (it's cheap -- just reads camera direction and sets a CSS transform).

### Scale Bar Implementation

The scale bar shows the real-world distance corresponding to a certain screen length. For a perspective camera, this depends on:
- Camera FOV
- Distance from camera to the target/focus point
- Screen resolution

**Algorithm**:
```javascript
function updateScaleBar() {
    // 1. Compute world-space size of one pixel at the target distance
    const targetDist = camera.position.distanceTo(controls.target);
    const vFov = camera.fov * Math.PI / 180;
    const viewportHeight = renderer.domElement.clientHeight;
    const worldPerPixel = 2 * targetDist * Math.tan(vFov / 2) / viewportHeight;

    // 2. Desired scale bar length in pixels (target: 100-200px)
    const targetPixels = 150;
    const rawWorldLength = worldPerPixel * targetPixels;

    // 3. Round to a "nice" number
    const niceLength = niceRound(rawWorldLength);

    // 4. Compute actual pixel length for the nice number
    const pixelLength = niceLength / worldPerPixel;

    // 5. Update DOM
    const barEl = document.getElementById('scaleBar');
    barEl.querySelector('.bar-line').style.width = pixelLength + 'px';
    barEl.querySelector('.bar-label').textContent = formatLength(niceLength);
}

function niceRound(value) {
    // Round to 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000...
    const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
    const normalized = value / magnitude;
    if (normalized < 1.5) return magnitude;
    if (normalized < 3.5) return 2 * magnitude;
    if (normalized < 7.5) return 5 * magnitude;
    return 10 * magnitude;
}

function formatLength(meters) {
    if (meters >= 1000) return (meters / 1000).toFixed(1) + ' km';
    if (meters >= 1) return meters.toFixed(0) + ' m';
    return (meters * 100).toFixed(0) + ' cm';
}
```

**HTML structure**:
```html
<div id="scaleBar" style="position:absolute; bottom:40px; left:20px;">
    <div class="bar-line" style="height:3px; background:#fff; border-left:2px solid #fff; border-right:2px solid #fff;"></div>
    <div class="bar-label" style="color:#fff; font-size:11px; text-align:center; margin-top:2px;">100 m</div>
</div>
```

**CSS for end caps** (standard cartographic style):
```css
.bar-line {
    position: relative;
    height: 3px;
    background: rgba(255,255,255,0.9);
}
.bar-line::before, .bar-line::after {
    content: '';
    position: absolute;
    width: 2px;
    height: 10px;
    background: rgba(255,255,255,0.9);
    top: -3px;
}
.bar-line::before { left: 0; }
.bar-line::after { right: 0; }
```

Both `updateNorthArrow()` and `updateScaleBar()` should be called from the `animate()` loop. They're computationally trivial (no GPU work, just DOM property updates).

### How GIS/CAD Tools Implement Scale Bars

- **QGIS**: HTML overlay with automatic "nice number" rounding, configurable units (m, km, ft, mi), tick marks at subdivisions
- **Google Earth**: Simple bar at bottom-left, auto-scaling, alternating black/white segments
- **AutoCAD**: Fixed-size annotation in model space (not appropriate for interactive 3D)
- **ParaView**: Uses an `OrientationMarkerWidget` (VTK overlay) for the axes cube; scale bar is a custom widget

The HTML overlay approach used here is most similar to QGIS/Google Earth and is the standard for web mapping tools (Leaflet, Mapbox GL JS, etc.).

### Frontend UI

Add toggle buttons in the Viewport Options dropdown (which already exists):
```html
<button id="btnToggleNorthArrow"><span class="material-icons">explore</span> <span id="lblNorthArrow">North Arrow</span></button>
<button id="btnToggleScaleBar"><span class="material-icons">straighten</span> <span id="lblScaleBar">Scale Bar</span></button>
```

North direction configuration (in the Viewport Options dropdown):
```html
<div style="padding:6px 14px;display:flex;align-items:center;gap:8px;">
    <span class="material-icons" style="font-size:16px;">explore</span>
    <span style="font-size:11px;white-space:nowrap;">North = +</span>
    <select id="selNorthDir" class="inp" style="width:60px;">
        <option value="+Y" selected>+Y</option>
        <option value="+X">+X</option>
        <option value="-X">-X</option>
        <option value="-Y">-Y</option>
    </select>
</div>
```

### Libraries/Dependencies
- None. Pure HTML/CSS/JS + existing THREE.js camera.

### Estimated Complexity: **Simple-Medium**
- Backend: 0 lines (purely client-side)
- Frontend: ~100 lines (north arrow SVG, scale bar logic, animate loop integration)
- Time: 2-3 hours

### Gotchas & Edge Cases
1. **Perspective distortion**: The scale bar is only accurate at the camera target distance. Objects closer to the camera appear larger, objects farther appear smaller. This is inherent to perspective projection and is why professional GIS tools often use orthographic projection with scale bars. Consider adding a note "Scale at center of view" below the bar.
2. **Camera up vector**: The tool uses Z-up (`camera.up.set(0, 0, 1)`), which is correct for CFD. The north arrow azimuth calculation must account for this (project camera direction onto XY plane, not XZ).
3. **Top-down view**: When the camera looks straight down, the north arrow is most meaningful. When looking from the side, it's less intuitive but still correct (it shows which direction is north in the horizontal plane).
4. **Export**: When exporting PNG (existing feature), the north arrow and scale bar should be included. Since they're HTML overlays, they won't appear in `renderer.domElement.toDataURL()`. Two options:
   - Use `html2canvas` to composite the overlays onto the WebGL canvas
   - Render the north arrow and scale bar programmatically onto a 2D canvas overlay during export
5. **Dark/light background**: The scale bar and north arrow need to be visible against both dark and light viewport backgrounds. Use a subtle text shadow or outline:
   ```css
   #scaleBar .bar-label { text-shadow: 0 0 3px rgba(0,0,0,0.8); }
   ```

---

## FEATURE 5: Threshold / Clip Filter

### Recommended Approach: Client-side custom shader with `discard`

This is the best approach because:
- **No server round-trip**: Changing the threshold is instant (slider interaction)
- **Per-vertex magnitudes already exist**: The binary format includes per-vertex magnitude data (`has_magnitudes: true` in header), and it's already parsed client-side into `sliceData[key].magnitudes`
- **Flexible**: Can show above/below/between thresholds
- **Reversible**: Original data is preserved; just change the shader uniform

### Implementation

**Custom ShaderMaterial** replacing the existing `MeshBasicMaterial` for slice planes:

```javascript
const thresholdShader = {
    uniforms: {
        thresholdMin: { value: -Infinity },
        thresholdMax: { value: Infinity },
        thresholdEnabled: { value: 0.0 },  // 0=off, 1=on
        opacity: { value: 1.0 },
        fadeMode: { value: 0.0 },  // 0=discard, 1=grey-out
    },
    vertexShader: `
        attribute vec3 color;
        attribute float magnitude;
        varying vec3 vColor;
        varying float vMag;
        void main() {
            vColor = color;
            vMag = magnitude;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: `
        uniform float thresholdMin;
        uniform float thresholdMax;
        uniform float thresholdEnabled;
        uniform float opacity;
        uniform float fadeMode;
        varying vec3 vColor;
        varying float vMag;
        void main() {
            if (thresholdEnabled > 0.5) {
                bool outside = (vMag < thresholdMin || vMag > thresholdMax);
                if (outside) {
                    if (fadeMode < 0.5) {
                        discard;  // completely hide
                    } else {
                        // Grey out with reduced opacity
                        gl_FragColor = vec4(0.3, 0.3, 0.3, 0.15);
                        return;
                    }
                }
            }
            gl_FragColor = vec4(vColor, opacity);
        }
    `,
};
```

**Key change to slice rendering**: Add the `magnitude` attribute to the geometry:

```javascript
function renderSlice(key, data, opacity) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geom.setAttribute('magnitude', new THREE.BufferAttribute(data.magnitudes, 1));  // NEW
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geom.computeVertexNormals();

    const mat = new THREE.ShaderMaterial({
        uniforms: THREE.UniformsUtils.clone(thresholdShader.uniforms),
        vertexShader: thresholdShader.vertexShader,
        fragmentShader: thresholdShader.fragmentShader,
        vertexColors: true,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: opacity >= 1,
    });
    mat.uniforms.opacity.value = opacity;

    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = 2;
    sliceMeshes[key] = mesh;
    scene.add(mesh);
}
```

**Updating threshold at runtime** (called from slider events):
```javascript
function updateThreshold() {
    const enabled = document.getElementById('chkThreshold').checked;
    const min = parseFloat(document.getElementById('inpThreshMin').value);
    const max = parseFloat(document.getElementById('inpThreshMax').value);
    const mode = document.getElementById('selThreshMode').value; // 'discard' or 'grey'

    for (const key in sliceMeshes) {
        const mesh = sliceMeshes[key];
        if (mesh && mesh.material.uniforms) {
            mesh.material.uniforms.thresholdEnabled.value = enabled ? 1.0 : 0.0;
            mesh.material.uniforms.thresholdMin.value = min;
            mesh.material.uniforms.thresholdMax.value = max;
            mesh.material.uniforms.fadeMode.value = mode === 'grey' ? 1.0 : 0.0;
        }
    }
    // Also apply to section slice
    if (sectionSliceMesh && sectionSliceMesh.material.uniforms) {
        sectionSliceMesh.material.uniforms.thresholdEnabled.value = enabled ? 1.0 : 0.0;
        sectionSliceMesh.material.uniforms.thresholdMin.value = min;
        sectionSliceMesh.material.uniforms.thresholdMax.value = max;
        sectionSliceMesh.material.uniforms.fadeMode.value = mode === 'grey' ? 1.0 : 0.0;
    }
}
```

### Frontend UI

Add to the Legend/Display dropdown (or as a new card in sidebar):

```html
<div class="card">
    <div class="card-header"><span class="material-icons">filter_alt</span> Threshold Filter</div>
    <div class="card-body">
        <label class="chk"><input type="checkbox" id="chkThreshold"> Enable Threshold</label>
        <div class="form-row">
            <label>Mode</label>
            <select id="selThreshMode" class="inp">
                <option value="above">Show Above</option>
                <option value="below">Show Below</option>
                <option value="between">Show Between</option>
                <option value="outside">Show Outside</option>
            </select>
        </div>
        <div class="slider-row">
            <span>Min</span>
            <input type="range" id="sldThreshMin" min="0" max="20" step="0.1" value="0">
            <input type="number" id="inpThreshMin" class="slider-val" value="0" step="0.1">
        </div>
        <div class="slider-row">
            <span>Max</span>
            <input type="range" id="sldThreshMax" min="0" max="20" step="0.1" value="20">
            <input type="number" id="inpThreshMax" class="slider-val" value="20" step="0.1">
        </div>
        <div class="form-row">
            <label>Hidden regions</label>
            <select id="selThreshVis" class="inp">
                <option value="discard">Invisible</option>
                <option value="grey">Grey/Transparent</option>
            </select>
        </div>
    </div>
</div>
```

**Slider range auto-configuration**: When slice data is loaded, set the threshold slider min/max to the field's data range (from `header.stats.min` / `header.stats.max`).

**Mode logic**:
- "Show Above": `thresholdMin = slider value`, `thresholdMax = +Infinity`
- "Show Below": `thresholdMin = -Infinity`, `thresholdMax = slider value`
- "Show Between": both sliders active
- "Show Outside": invert -- discard points INSIDE the range (swap the logic in shader)

### Applicability Beyond Slice Planes

**Streamlines**: Can apply the same shader to streamline geometry. Streamlines already have per-vertex magnitude data. The shader approach works identically -- add a `magnitude` attribute and use the same shader.

**STL geometry**: Does not have field data mapped to it, so threshold filtering doesn't apply directly. However, you could:
1. Sample the volume field at each STL vertex (using `vtkProbeFilter`), then threshold
2. This is a server-side operation and probably not worth the complexity for v1

**Glyphs**: Could filter glyphs by magnitude -- hide arrows below/above threshold. This is simpler: just iterate glyphs and set visibility. Not worth a shader approach.

### Alternative: Server-side VTK ThresholdFilter

For completeness, VTK has `vtkThreshold` which clips the mesh by cell/point data values:
```python
sliced_thresholded = sliced.threshold(value=5.0, scalars='mag(U)', preference='point')
```

This would produce a cleaner result (no partially-transparent triangles at the boundary) but requires a server round-trip for every threshold change. Not recommended as the primary approach, but could be offered as a "precise clip" option.

The shader `discard` approach does have one visual artifact: triangles that span the threshold boundary will have some vertices inside and some outside. The fragment shader interpolates the magnitude across the triangle, so the boundary will be slightly jagged at the mesh resolution level. This is typically acceptable and not noticeable with fine meshes.

### Libraries/Dependencies
- None new. THREE.js ShaderMaterial is built-in.

### Estimated Complexity: **Medium**
- Backend: 0 lines (purely client-side for v1)
- Frontend: ~100 lines (shader, UI, update logic)
- Time: 3-4 hours
- Main risk: Migrating from `MeshBasicMaterial` to `ShaderMaterial` may break existing features (lighting, opacity slider). Test carefully.

### Gotchas & Edge Cases
1. **Material migration**: The current `renderSlice` uses `MeshBasicMaterial`. Switching to `ShaderMaterial` means you must manually implement any existing material features (vertex colors, opacity, double-sided). The shader above handles these, but verify that visual appearance is identical when threshold is disabled.
2. **Colormap recoloring**: The existing `recolorSlices()` function updates vertex colors when the user changes the colormap or range. With `ShaderMaterial`, vertex colors are still in the `color` attribute, so recoloring works the same way -- just update the attribute buffer.
3. **Performance**: The `discard` keyword in fragment shaders can reduce GPU performance on some hardware because it prevents early-Z optimizations. In practice, with slice plane meshes of <500K triangles, this is not a concern.
4. **Threshold range updating**: When the user loads a new slice or changes fields, the threshold slider range should auto-update to match the new data range. Add this to the `loadAll()` flow.
5. **Export interaction**: When exporting PNG, the threshold should be respected (it will be, since the shader runs during rendering).
6. **Section plane**: The custom section slice uses a separate mesh (`sectionSliceMesh`). Must also apply the threshold shader to it.

---

## Summary Table

| Feature | Approach | Backend | Frontend | New Deps | Complexity | Est. Hours |
|---|---|---|---|---|---|---|
| 1. Probe Tool | Hybrid (client raycast + server interpolate) | 1 new endpoint | ~120 lines | None | Medium | 3-4 |
| 2. Line Plot | Server sample + client chart | 1 new endpoint | ~200 lines | Chart.js v4 | Medium | 4-5 |
| 3. Comfort Map | Client-side categorical recoloring | 0 (reuse slice) | ~150 lines | None | Medium-High | 5-6 |
| 4. North Arrow + Scale Bar | Pure client HTML overlay | 0 | ~100 lines | None | Simple-Medium | 2-3 |
| 5. Threshold Filter | Client-side shader discard | 0 | ~100 lines | None | Medium | 3-4 |

**Recommended implementation order**: 4 -> 5 -> 1 -> 3 -> 2

Rationale:
- Feature 4 (North Arrow/Scale Bar) is self-contained, low risk, and immediately visible
- Feature 5 (Threshold) is also self-contained and builds confidence with shader modification
- Feature 1 (Probe) introduces the first new backend endpoint
- Feature 3 (Comfort Map) builds on top of existing slices + the threshold/coloring patterns from Feature 5
- Feature 2 (Line Plot) is most independent and adds a new dependency (Chart.js)

**Total estimated effort**: 17-22 hours of development, plus ~5-8 hours of testing and polish.
