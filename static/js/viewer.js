/**
 * Terraviridis Para Viewer - Client
 * Rhino3D controls, 2D glyphs, custom sections, live legend, folder browser.
 */

// ─── State ──────────────────────────────────────────────────────────────────
let scene, camera, renderer, controls;
let stlMesh = null;
let outlineLines = {};
let sliceMeshes = {};
let glyphGroups = {};
let sliceData = {};       // stored parsed data per key for recoloring
let axesHelper = null, gridHelper = null;
let sectionPreviewPlane = null;
let sectionSliceMesh = null;
let sectionGlyphGroup = null;
let sectionOutlineLine = null;
let selectedCase = null;
let globalVmin = null, globalVmax = null;
let domainCenter = new THREE.Vector3();
let domainSize = 1000;
let fpsCounter = { frames: 0, last: performance.now() };
let _loading = false;
let _currentBrowsePath = '';
let glyphRawData = {};          // raw glyph data per key for rescaling
let sectionGlyphRawData = null; // raw glyph data for section
let _quickLinks = [];           // browse quick access links
let _hasLoadedOnce = false;     // track first load for camera reset
let streamGroup = null;         // streamline lines group
let streamBoxHelper = null;     // wireframe bounding box
let streamBoxMesh = null;       // invisible solid box for raycasting
let _boxDrag = null;            // active drag state {mode, face, startMouse, startPos, startSize}
let _domainBounds = null;       // [xmin,xmax,ymin,ymax,zmin,zmax] for clamping
let _faceArrows = [];           // arrow cone meshes on box faces for resize handles
let _lineSeedLine = null;       // THREE.Group for the line seed A→B visual
let _lineSeedDrawing = false;   // true when user is picking points in viewport
let _lineSeedClickCount = 0;    // 0=waiting for A, 1=waiting for B
let _lineSeedDrag = null;       // {endpoint:'A'|'B', plane:THREE.Plane} when dragging an endpoint

// ─── Streamline Animation state ──────────────────────────────────────────────
let _streamAnimEnabled = false;
let _streamAnimSpeed = 3.0;        // global speed multiplier (higher = faster trace)
let _streamAnimLastTime = 0;
let _streamAnimChains = [];        // per-chain: {arcLengths[], magnitudes[], totalLen, currentLen, vertCount, done}
let _streamAnimAllDone = false;    // true when all chains finished, waiting to restart
let _streamAnimHoldTimer = 0;      // countdown for hold after all done
let _streamAnimBaseSpeed = 100;    // uniform base speed (units/sec), computed from avg chain length
let _streamRawChains = [];         // raw ordered chain data for animation rebuild: [{ordPos, ordMags, len}]
let _streamCmapInfo = {};          // {cmap, vmin, vmax} for recoloring during anim toggle

// ─── Walkthrough (first-person) state ────────────────────────────────────────
let _walkEnabled = false;
let _walkYaw = 0;              // radians, 0 = looking along +X
let _walkPitch = 0;            // radians, clamped ±85°
let _walkKeys = { w: false, a: false, s: false, d: false, shift: false };
let _walkLastTime = 0;
let _walkRMB = false;          // right mouse button held for look
let _walkLastMouseX = 0;
let _walkLastMouseY = 0;
let _walkGroundZ = 0;          // current ground/surface Z below camera
let _walkRaycaster = null;     // reusable raycaster for ground detection
let _pickingCenter = false;    // true when user is picking a new orbit center
let _centerMarker = null;      // small sphere showing orbit center point

// ─── Feature: Threshold Filter ──────────────────────────────────────────────
let _thresholdEnabled = false;

// ─── Feature: Probe / Point Query ───────────────────────────────────────────
let _probing = false;          // true when user is picking a probe point
let _probeMarkers = [];        // pinned probe markers in scene

// ─── Feature: Pedestrian Wind Comfort ───────────────────────────────────────
let _comfortEnabled = false;
let _comfortOrigColors = {};   // backup original colors per slice key

// ─── Feature: Line Plot ─────────────────────────────────────────────────────
let _linePlotDrawing = false;  // true when user is picking line plot points
let _linePlotClickCount = 0;
let _linePlotLine = null;      // THREE.Group for the line plot A→B visual
let _linePlotChart = null;     // Chart.js instance

// ─── Feature: Area Comfort Statistics ────────────────────────────────────────
let _areaDrawing = false;
let _areaPolygonPts = [];      // array of THREE.Vector3
let _areaPolygonGroup = null;  // THREE.Group for polygon visual
let _areaClosingLine = null;   // dashed line from last pt to first

// ─── Feature: North Arrow ───────────────────────────────────────────────────
let _northDirection = new THREE.Vector3(0, 1, 0); // +Y = North (OpenFOAM convention)

const FIELD_LABELS = {
    U: 'Velocity (m/s)', p: 'Pressure (m\u00b2/s\u00b2)', k: 'Turb. KE (m\u00b2/s\u00b2)',
    nut: 'Eddy Viscosity (m\u00b2/s)', 'mag(U)': 'Speed |U| (m/s)', phi: 'Flux (m\u00b3/s)',
};

// ─── Colormaps ──────────────────────────────────────────────────────────────
const CMAPS = {
    jet: [[0,.0,.0,.56],[.11,0,0,1],[.25,0,.49,1],[.36,0,1,1],[.5,.49,1,.47],[.64,1,1,0],[.75,1,.49,0],[.89,1,0,0],[1,.56,0,0]],
    turbo: [[0,.19,.07,.23],[.13,.13,.37,.83],[.25,.12,.64,.95],[.38,.28,.87,.66],[.5,.63,.99,.34],[.63,.93,.86,.18],[.75,.99,.56,.08],[.88,.89,.25,.1],[1,.48,.01,.01]],
    coolwarm: [[0,.23,.3,.75],[.25,.55,.65,.96],[.5,.87,.87,.87],[.75,.96,.55,.4],[1,.7,.1,.15]],
};

function sampleCmap(name, t) {
    t = Math.max(0, Math.min(1, t));
    const cm = CMAPS[name] || CMAPS.coolwarm;
    for (let i = 0; i < cm.length - 1; i++) {
        if (t >= cm[i][0] && t <= cm[i+1][0]) {
            const f = (t - cm[i][0]) / (cm[i+1][0] - cm[i][0]);
            return [cm[i][1]+(cm[i+1][1]-cm[i][1])*f, cm[i][2]+(cm[i+1][2]-cm[i][2])*f, cm[i][3]+(cm[i+1][3]-cm[i][3])*f];
        }
    }
    const l = cm[cm.length-1];
    return [l[1], l[2], l[3]];
}

// ─── Init ───────────────────────────────────────────────────────────────────
function init() {
    const container = document.getElementById('viewport3d');

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x3a3d42);

    camera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.1, 100000);
    camera.position.set(800, -600, 500);
    camera.up.set(0, 0, 1);

    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.localClippingEnabled = true;
    container.appendChild(renderer.domElement);

    // Rhino3D-style controls: RMB=Orbit, Shift+RMB=Pan, Scroll=Zoom, Middle=Pan
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.mouseButtons = {
        LEFT: -1,                    // Disabled (for section interaction)
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE
    };
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.maxDistance = 50000;
    controls.enableRotate = true;

    // Intercept pointer events to handle Shift+RMB=Pan, Ctrl+RMB=Zoom
    renderer.domElement.addEventListener('pointerdown', (e) => {
        if (e.button === 2) {
            if (e.shiftKey) {
                controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
            } else if (e.ctrlKey) {
                controls.mouseButtons.RIGHT = THREE.MOUSE.DOLLY;
            } else {
                controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
            }
        }
    }, true);

    // Pick orbit center: left-click when _pickingCenter is true
    renderer.domElement.addEventListener('click', (e) => {
        if (!_pickingCenter) return;
        e.preventDefault();
        e.stopPropagation();

        // Raycast to find clicked point
        const rect = renderer.domElement.getBoundingClientRect();
        const mouse = new THREE.Vector2(
            ((e.clientX - rect.left) / rect.width) * 2 - 1,
            -((e.clientY - rect.top) / rect.height) * 2 + 1
        );
        const rc = new THREE.Raycaster();
        rc.setFromCamera(mouse, camera);

        // Collect all visible meshes
        const meshes = [];
        scene.traverse((obj) => {
            if (obj.isMesh && obj.visible) meshes.push(obj);
        });
        const hits = rc.intersectObjects(meshes, false);
        if (hits.length === 0) {
            // Don't cancel picking — let user try again
            console.log('No surface hit, try clicking on a visible mesh.');
            return;
        }

        // Successfully picked — now exit picking mode
        _pickingCenter = false;
        document.getElementById('pickCenterHint').style.display = 'none';
        renderer.domElement.style.cursor = '';

        const pt = hits[0].point;

        // Preserve camera view direction: move camera so it looks at the new target
        // from the same relative offset (same view angle & distance)
        const offset = camera.position.clone().sub(controls.target);
        controls.target.copy(pt);
        camera.position.copy(pt).add(offset);
        controls.update();

        // Show center marker briefly then fade it out
        if (!_centerMarker) {
            const geo = new THREE.SphereGeometry(1, 16, 16);
            const mat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, transparent: true, opacity: 0.8 });
            _centerMarker = new THREE.Mesh(geo, mat);
            _centerMarker.renderOrder = 9999;
            scene.add(_centerMarker);
        }
        // Scale marker relative to camera distance so it stays visible
        const dist = camera.position.distanceTo(pt);
        const s = Math.max(1, dist * 0.008);
        _centerMarker.scale.set(s, s, s);
        _centerMarker.position.copy(pt);
        _centerMarker.visible = true;

        // Hide marker after 1 second
        setTimeout(() => { if (_centerMarker) _centerMarker.visible = false; }, 1000);

        console.log(`Orbit center set to: (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}, ${pt.z.toFixed(1)})`);
    }, true);

    // Cancel pick center with Escape or right-click
    document.addEventListener('keydown', (e) => {
        if (_pickingCenter && e.key === 'Escape') {
            _pickingCenter = false;
            document.getElementById('pickCenterHint').style.display = 'none';
            renderer.domElement.style.cursor = '';
        }
    });
    renderer.domElement.addEventListener('contextmenu', (e) => {
        if (_pickingCenter) {
            _pickingCenter = false;
            document.getElementById('pickCenterHint').style.display = 'none';
            renderer.domElement.style.cursor = '';
            e.preventDefault();
        }
    });

    // Lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const d1 = new THREE.DirectionalLight(0xffffff, 0.5);
    d1.position.set(500, -1000, 800);
    scene.add(d1);
    const d2 = new THREE.DirectionalLight(0x8888ff, 0.25);
    d2.position.set(-300, 500, 200);
    scene.add(d2);

    axesHelper = new THREE.AxesHelper(200);
    scene.add(axesHelper);

    gridHelper = new THREE.GridHelper(4000, 40, 0x555555, 0x444444);
    gridHelper.rotation.x = Math.PI / 2;
    scene.add(gridHelper);

    window.addEventListener('resize', onResize);
    setupUI();
    initLineSeedDrag();
    initBoxInteraction();
    initWalkthrough();
    drawGradientPreview('coolwarm');
    animate();
}

function onResize() {
    const c = document.getElementById('viewport3d');
    camera.aspect = c.clientWidth / c.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(c.clientWidth, c.clientHeight);
}

function animate() {
    requestAnimationFrame(animate);

    if (_walkEnabled) {
        updateWalkthrough();
    } else {
        controls.update();
    }

    if (_streamAnimEnabled && streamGroup) {
        updateStreamAnimation();
    }

    renderer.render(scene, camera);

    // Update north arrow rotation
    updateNorthArrow();

    // Update scale bar
    updateScaleBar();

    // Keep probe markers at constant screen size
    updateProbeMarkerScales();

    fpsCounter.frames++;
    const now = performance.now();
    if (now - fpsCounter.last > 1000) {
        document.getElementById('cFps').textContent = fpsCounter.frames + ' fps';
        fpsCounter.frames = 0;
        fpsCounter.last = now;
    }
}

// ─── Folder Browser ─────────────────────────────────────────────────────────
async function openBrowse() {
    document.getElementById('browseModal').style.display = 'flex';
    // Build quick links on first open
    if (_quickLinks.length === 0) await buildQuickLinks();
    navigateBrowse(_currentBrowsePath || '');
}

function closeBrowse() {
    document.getElementById('browseModal').style.display = 'none';
}

async function buildQuickLinks() {
    const container = document.getElementById('browseQuickLinks');
    container.innerHTML = '';
    _quickLinks = [];

    // Desktop
    try {
        const resp = await fetch('/api/browse_special');
        const data = await resp.json();
        if (data.desktop) {
            _quickLinks.push({ name: 'Desktop', path: data.desktop, icon: 'desktop_windows' });
        }
        if (data.documents) {
            _quickLinks.push({ name: 'Documents', path: data.documents, icon: 'description' });
        }
        if (data.home) {
            _quickLinks.push({ name: 'Home', path: data.home, icon: 'home' });
        }
    } catch (e) {
        // Fallback: just show drives
    }

    // Drives
    try {
        const resp = await fetch('/api/browse?path=');
        const data = await resp.json();
        if (data.items) {
            data.items.forEach(it => {
                if (it.type === 'drive') {
                    _quickLinks.push({ name: it.name, path: it.path, icon: 'storage' });
                }
            });
        }
    } catch (e) {}

    // Render quick links
    _quickLinks.forEach(link => {
        const el = document.createElement('div');
        el.className = 'browse-quick-item';
        el.innerHTML = `<span class="material-icons">${link.icon}</span> ${link.name}`;
        el.onclick = () => {
            container.querySelectorAll('.browse-quick-item').forEach(x => x.classList.remove('active'));
            el.classList.add('active');
            navigateBrowse(link.path);
        };
        container.appendChild(el);
    });
}

async function navigateBrowse(path) {
    _currentBrowsePath = path;
    document.getElementById('browsePath').value = path;

    // Highlight matching quick link
    const qLinks = document.querySelectorAll('.browse-quick-item');
    qLinks.forEach((el, i) => {
        if (_quickLinks[i] && _quickLinks[i].path === path) {
            el.classList.add('active');
        } else {
            el.classList.remove('active');
        }
    });

    try {
        const resp = await fetch('/api/browse?path=' + encodeURIComponent(path));
        const data = await resp.json();
        if (data.error) { console.warn('Browse error:', data.error); return; }

        const list = document.getElementById('browseList');
        list.innerHTML = '';

        // Parent directory
        if (data.parent !== undefined && data.parent !== '' && data.path !== '') {
            const item = document.createElement('div');
            item.className = 'browse-item';
            item.innerHTML = '<span class="material-icons">arrow_upward</span> ..';
            item.onclick = () => navigateBrowse(data.parent);
            list.appendChild(item);
        }

        data.items.forEach(it => {
            const item = document.createElement('div');
            item.className = 'browse-item';
            const icon = it.type === 'drive' ? 'storage' : 'folder';
            item.innerHTML = `<span class="material-icons">${icon}</span> ${it.name}`;
            item.ondblclick = () => navigateBrowse(it.path);
            item.onclick = () => {
                document.getElementById('browsePath').value = it.path;
                _currentBrowsePath = it.path;
                // Highlight selected
                list.querySelectorAll('.browse-item').forEach(el => el.style.background = '');
                item.style.background = '#dbeafe';
            };
            list.appendChild(item);
        });
    } catch (e) {
        console.error('Browse failed:', e);
    }
}

async function selectBrowseFolder() {
    const path = document.getElementById('browsePath').value;
    if (!path) return;
    closeBrowse();

    document.getElementById('casePath').value = path;
    document.getElementById('caseInfo').textContent = 'Validating...';

    try {
        const resp = await fetch('/api/validate_case?path=' + encodeURIComponent(path));
        const data = await resp.json();
        if (!data.valid) {
            document.getElementById('caseInfo').textContent = 'Not a valid OpenFOAM case: ' + (data.error || '');
            return;
        }
        selectedCase = data;
        onCaseLoaded(data);
    } catch (e) {
        document.getElementById('caseInfo').textContent = 'Error: ' + e.message;
    }
}

function onCaseLoaded(c) {
    // Populate timesteps
    const ts = document.getElementById('selTs');
    ts.innerHTML = '';
    ts.disabled = false;
    c.timesteps.forEach(t => {
        const o = document.createElement('option');
        o.value = t;
        o.textContent = 't = ' + t;
        ts.appendChild(o);
    });
    if (c.timesteps.length) ts.value = Math.max(...c.timesteps);

    // Populate fields
    const sf = document.getElementById('selField');
    sf.innerHTML = '';
    sf.disabled = false;
    const fieldOpts = [
        {v:'U',l:'U - Velocity'},{v:'p',l:'p - Pressure'},{v:'k',l:'k - Turbulent KE'},
        {v:'nut',l:'nut - Eddy Viscosity'},{v:'mag(U)',l:'mag(U) - Speed'},{v:'phi',l:'phi - Flux'},
    ];
    fieldOpts.forEach(f => {
        if (c.fields.includes(f.v)) {
            const o = document.createElement('option');
            o.value = f.v; o.textContent = f.l;
            sf.appendChild(o);
        }
    });

    // Case info
    const abl = c.abl || {};
    document.getElementById('caseInfo').innerHTML =
        `Wind: ${abl.Uref||'?'} m/s @ z=${abl.Zref||'?'}m<br>` +
        `Fields: ${c.fields.join(', ')}<br>` +
        `STLs: ${c.stl_files.length} | Steps: ${c.timesteps.length}`;

    // Update slider ranges from bounds
    if (c.bounds && c.bounds.length === 6) {
        const b = c.bounds;
        _domainBounds = b;
        setSldRange('sldZ', Math.floor(b[4]), Math.ceil(b[5]), 'vZ');
        setSldRange('sldY', Math.floor(b[2]), Math.ceil(b[3]), 'vY');
        setSldRange('sldX', Math.floor(b[0]), Math.ceil(b[1]), 'vX');
        // Section offset range
        const diag = Math.sqrt((b[1]-b[0])**2 + (b[3]-b[2])**2 + (b[5]-b[4])**2);
        const sldOff = document.getElementById('sldSectionOffset');
        sldOff.min = Math.floor(-diag/2);
        sldOff.max = Math.ceil(diag/2);

        // Size/range calculations first (used by slider ranges below)
        const rangeX = Math.ceil(b[1]-b[0]), rangeY = Math.ceil(b[3]-b[2]), rangeZ = Math.ceil(b[5]-b[4]);
        // Stream tracer center ranges — extend well beyond domain so box can move freely
        setSldRange('sldStreamCX', Math.floor(b[0] - rangeX), Math.ceil(b[1] + rangeX), 'vStreamCX');
        setSldRange('sldStreamCY', Math.floor(b[2] - rangeY), Math.ceil(b[3] + rangeY), 'vStreamCY');
        setSldRange('sldStreamCZ', Math.floor(b[4] - rangeZ), Math.ceil(b[5] + rangeZ), 'vStreamCZ');
        // Default center to domain center
        const dcx = Math.round((b[0]+b[1])/2), dcy = Math.round((b[2]+b[3])/2), dcz = Math.round((b[4]+b[5])/2);
        document.getElementById('sldStreamCX').value = dcx; document.getElementById('vStreamCX').value = dcx;
        document.getElementById('sldStreamCY').value = dcy; document.getElementById('vStreamCY').value = dcy;
        document.getElementById('sldStreamCZ').value = dcz; document.getElementById('vStreamCZ').value = dcz;
        // Size inputs: no max limit
        document.getElementById('vStreamSX').removeAttribute('max');
        document.getElementById('vStreamSY').removeAttribute('max');
        document.getElementById('vStreamSZ').removeAttribute('max');
        const dsx = Math.round(rangeX/3), dsy = Math.round(rangeY/3), dsz = Math.round(rangeZ/3);
        document.getElementById('vStreamSX').value = dsx;
        document.getElementById('vStreamSY').value = dsy;
        document.getElementById('vStreamSZ').value = dsz;
    }

    document.getElementById('btnLoad').disabled = false;
}

function setSldRange(sldId, min, max, valId) {
    const sld = document.getElementById(sldId);
    sld.min = min;
    sld.max = max;
    // Keep value in range
    const v = parseFloat(sld.value);
    if (v < min) sld.value = min;
    if (v > max) sld.value = max;
    if (valId) document.getElementById(valId).value = sld.value;
}

// ─── Slider ↔ Input Sync ────────────────────────────────────────────────────
function setupSliderSync(sliderId, inputId) {
    const sld = document.getElementById(sliderId);
    const inp = document.getElementById(inputId);
    if (!sld || !inp) return;

    // Slider → input
    sld.addEventListener('input', () => {
        inp.value = sld.value;
    });

    // Input → slider
    inp.addEventListener('change', () => {
        let v = parseFloat(inp.value);
        const min = parseFloat(sld.min);
        const max = parseFloat(sld.max);
        if (isNaN(v)) v = parseFloat(sld.value);
        if (v < min) v = min;
        if (v > max) v = max;
        inp.value = v;
        sld.value = v;
        // Trigger slider input event so live handlers fire
        sld.dispatchEvent(new Event('input'));
    });
}

// ─── UI Setup ───────────────────────────────────────────────────────────────
function setupUI() {
    // Browse button
    document.getElementById('btnBrowse').addEventListener('click', openBrowse);
    document.getElementById('btnLoad').addEventListener('click', () => loadAll());
    document.getElementById('btnToggleSidebar').addEventListener('click', () => {
        document.getElementById('sidebar').classList.toggle('hidden');
    });

    // Reduce sidebar scroll speed – scroll ~60px per wheel tick instead of default
    const sbBody = document.querySelector('.sb-body');
    if (sbBody) {
        sbBody.addEventListener('wheel', (e) => {
            e.preventDefault();
            sbBody.scrollTop += Math.sign(e.deltaY) * 60;
        }, { passive: false });
    }

    // ─── Top-bar Camera Dropdown ──────────────────────────────────────
    document.getElementById('btnCamDrop').addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = document.getElementById('camDropMenu').classList.contains('open');
        closeTBDrop();
        if (!wasOpen) document.getElementById('camDropMenu').classList.add('open');
    });
    // Close all dropdowns when clicking outside
    document.addEventListener('click', () => {
        document.getElementById('camDropMenu').classList.remove('open');
        document.getElementById('walkDropMenu').classList.remove('open');
        document.getElementById('legendDropMenu').classList.remove('open');
        document.getElementById('exportDropMenu').classList.remove('open');
        document.getElementById('viewportDropMenu').classList.remove('open');
    });
    // Pick center from top-bar dropdown
    document.getElementById('btnPickCenterTB').addEventListener('click', () => {
        closeTBDrop();
        _pickingCenter = true;
        document.getElementById('pickCenterHint').style.display = 'block';
        renderer.domElement.style.cursor = 'crosshair';
    });
    // Axes toggle from dropdown
    document.getElementById('btnToggleAxesTB').addEventListener('click', () => {
        const chk = document.getElementById('chkAxes');
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
        document.getElementById('lblAxesTB').textContent = (chk.checked ? '✓ ' : '') + 'Axes';
    });
    // Grid toggle from dropdown
    document.getElementById('btnToggleGridTB').addEventListener('click', () => {
        const chk = document.getElementById('chkGrid');
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
        document.getElementById('lblGridTB').textContent = (chk.checked ? '✓ ' : '') + 'Ground Grid';
    });
    // Compass toggle from dropdown
    let _compassVisible = true;
    document.getElementById('btnToggleCompassTB').addEventListener('click', () => {
        _compassVisible = !_compassVisible;
        document.getElementById('northArrow').style.display = _compassVisible ? '' : 'none';
        document.getElementById('lblCompassTB').textContent = (_compassVisible ? '✓ ' : '') + 'Compass';
    });
    // Compass click → orient to top-down north-up view
    document.getElementById('northArrow').addEventListener('click', () => {
        if (!camera || !controls) return;
        camPreset('top');
    });
    // Scale bar toggle from dropdown
    let _scaleBarVisible = true;
    document.getElementById('btnToggleScaleBarTB').addEventListener('click', () => {
        _scaleBarVisible = !_scaleBarVisible;
        document.getElementById('scaleBar').style.display = _scaleBarVisible ? '' : 'none';
        document.getElementById('lblScaleBarTB').textContent = (_scaleBarVisible ? '✓ ' : '') + 'Scale Bar';
    });

    // ─── Top-bar Viewport Options Dropdown ────────────────────────────
    document.getElementById('btnViewportDrop').addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = document.getElementById('viewportDropMenu').classList.contains('open');
        closeTBDrop();
        if (!wasOpen) document.getElementById('viewportDropMenu').classList.add('open');
    });
    document.getElementById('viewportDropMenu').addEventListener('click', (e) => {
        e.stopPropagation();
    });
    // Background color picker
    const defaultBgColor = '#3a3d42';
    document.getElementById('clrViewportBg').addEventListener('input', (e) => {
        setViewportBg(e.target.value);
    });
    document.getElementById('btnBgReset').addEventListener('click', () => {
        document.getElementById('clrViewportBg').value = defaultBgColor;
        setViewportBg(defaultBgColor);
    });
    // Background preset swatches
    document.querySelectorAll('.bg-swatch').forEach(swatch => {
        swatch.addEventListener('click', () => {
            const color = swatch.dataset.color;
            document.getElementById('clrViewportBg').value = color;
            setViewportBg(color);
        });
    });

    // ─── Top-bar Walkthrough Dropdown ────────────────────────────────
    document.getElementById('btnWalkDrop').addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = document.getElementById('walkDropMenu').classList.contains('open');
        closeTBDrop();
        if (!wasOpen) document.getElementById('walkDropMenu').classList.add('open');
    });
    // Toggle walkthrough from dropdown
    document.getElementById('btnWalkToggleTB').addEventListener('click', () => {
        const chk = document.getElementById('chkWalk');
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
        document.getElementById('lblWalkToggle').textContent = chk.checked ? '✓ Walkthrough ON' : 'Enable Walkthrough';
        document.getElementById('btnWalkDrop').classList.toggle('tb-active', chk.checked);
    });
    // Sync top-bar inputs ↔ sidebar inputs for walkthrough
    function syncWalkInputs(fromId, toId) {
        document.getElementById(fromId).addEventListener('change', () => {
            document.getElementById(toId).value = document.getElementById(fromId).value;
        });
    }
    syncWalkInputs('vWalkHeightTB', 'vWalkHeight');
    syncWalkInputs('vWalkHeight', 'vWalkHeightTB');
    syncWalkInputs('vWalkSpeedTB', 'vWalkSpeed');
    syncWalkInputs('vWalkSpeed', 'vWalkSpeedTB');

    // ─── Top-bar Legend / Display Dropdown ─────────────────────────────
    document.getElementById('btnLegendDrop').addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = document.getElementById('legendDropMenu').classList.contains('open');
        closeTBDrop();
        if (!wasOpen) document.getElementById('legendDropMenu').classList.add('open');
    });

    // Keep legend dropdown open when clicking inside it
    document.getElementById('legendDropMenu').addEventListener('click', (e) => {
        e.stopPropagation();
    });

    // Colormap change from TB
    let _legendShowState = true;
    let _autoRangeState = false;
    document.getElementById('selCmapTB').addEventListener('change', (e) => {
        document.getElementById('selCmap').value = e.target.value;
        document.getElementById('selCmap').dispatchEvent(new Event('change'));
        drawGradientPreviewTB(e.target.value);
    });

    // Toggle show legend
    document.getElementById('btnToggleLegendTB').addEventListener('click', () => {
        _legendShowState = !_legendShowState;
        document.getElementById('chkLegend').checked = _legendShowState;
        document.getElementById('chkLegend').dispatchEvent(new Event('change'));
        document.getElementById('lblLegendTB').textContent = (_legendShowState ? '✓ ' : '') + 'Show Legend';
    });

    // Toggle auto range
    document.getElementById('btnToggleAutoRangeTB').addEventListener('click', () => {
        _autoRangeState = !_autoRangeState;
        document.getElementById('chkAutoRange').checked = _autoRangeState;
        document.getElementById('chkAutoRange').dispatchEvent(new Event('change'));
        document.getElementById('lblAutoRangeTB').textContent = (_autoRangeState ? '✓ ' : '') + 'Auto Range';
        document.getElementById('inpMinTB').disabled = _autoRangeState;
        document.getElementById('inpMaxTB').disabled = _autoRangeState;
        // If turning ON, immediately compute range from loaded data and apply
        if (_autoRangeState) {
            autoRangeApply();
        }
    });

    // Sync Min/Max between TB and hidden inputs
    document.getElementById('inpMinTB').addEventListener('change', () => {
        document.getElementById('inpMin').value = document.getElementById('inpMinTB').value;
    });
    document.getElementById('inpMaxTB').addEventListener('change', () => {
        document.getElementById('inpMax').value = document.getElementById('inpMaxTB').value;
    });

    // Apply Range from TB
    document.getElementById('btnApplyRangeTB').addEventListener('click', () => {
        document.getElementById('inpMin').value = document.getElementById('inpMinTB').value;
        document.getElementById('inpMax').value = document.getElementById('inpMaxTB').value;
        applyRange();
    });

    // Slice opacity from TB
    document.getElementById('sldSliceOpTB').addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        document.getElementById('vSliceOpTB').textContent = val.toFixed(2);
        document.getElementById('sldSliceOp').value = val;
        document.getElementById('vSliceOp').value = val;
        document.getElementById('sldSliceOp').dispatchEvent(new Event('input'));
    });

    // ─── Top-bar Export Dropdown ──────────────────────────────────────
    document.getElementById('btnExportDrop').addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = document.getElementById('exportDropMenu').classList.contains('open');
        closeTBDrop();
        if (!wasOpen) document.getElementById('exportDropMenu').classList.add('open');
        updateExportResLabel();
    });
    document.getElementById('exportDropMenu').addEventListener('click', (e) => {
        e.stopPropagation();
    });
    document.getElementById('selExportScale').addEventListener('change', updateExportResLabel);
    document.getElementById('btnExportPNG').addEventListener('click', () => {
        closeTBDrop();
        exportViewportPNG();
    });

    // Setup bidirectional slider ↔ input sync for all slider pairs
    setupSliderSync('sldZ', 'vZ');
    setupSliderSync('sldY', 'vY');
    setupSliderSync('sldX', 'vX');
    setupSliderSync('sldSTLOp', 'vSTLOp');
    setupSliderSync('sldGScl', 'vGScl');
    setupSliderSync('sldSliceOp', 'vSliceOp');
    setupSliderSync('sldAzimuth', 'vAzimuth');
    setupSliderSync('sldElevation', 'vElevation');
    setupSliderSync('sldSectionOffset', 'vSectionOffset');
    setupSliderSync('sldStreamCX', 'vStreamCX');
    setupSliderSync('sldStreamCY', 'vStreamCY');
    setupSliderSync('sldStreamCZ', 'vStreamCZ');
    // Size X/Y/Z are number-only inputs (no sliders)
    // Live-update bounding box when size changes
    ['vStreamSX','vStreamSY','vStreamSZ'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => {
            if (document.getElementById('chkStream').checked) updateStreamBox();
        });
    });
    setupSliderSync('sldStreamRes', 'vStreamRes');

    // Live STL controls
    // STL options are NOT live — only applied via Apply STL button
    setupSliderSync('sldSTLOp', 'vSTLOp');

    // Apply STL button - load STL if needed, then apply all settings
    document.getElementById('btnApplySTL').addEventListener('click', async () => {
        if (!selectedCase || _loading) return;
        // Load STL if not yet loaded
        if (!stlMesh && selectedCase.stl_files.length > 0) {
            document.getElementById('chkSTL').checked = true;
            await loadSTL(selectedCase.stl_files[0]);
        }
        if (stlMesh) {
            const op = parseFloat(document.getElementById('sldSTLOp').value);
            const color = document.getElementById('clrSTL').value;
            const wire = document.getElementById('chkWire').checked;
            const show = document.getElementById('chkSTL').checked;
            stlMesh.material.color.set(color);
            stlMesh.material.opacity = op;
            stlMesh.material.transparent = op < 1;
            stlMesh.material.depthWrite = op >= 1;
            stlMesh.renderOrder = op >= 1 ? 0 : 1;
            stlMesh.material.wireframe = wire;
            stlMesh.material.needsUpdate = true;
            stlMesh.visible = show;
        }
        // Apply outline settings
        const outlineShow = document.getElementById('chkOutline').checked;
        const outlineColor = document.getElementById('clrOutline').value;
        Object.values(outlineLines).forEach(l => {
            if (l) { l.material.color.set(outlineColor); l.visible = outlineShow; }
        });
        if (sectionOutlineLine) {
            sectionOutlineLine.material.color.set(outlineColor);
            sectionOutlineLine.visible = outlineShow;
        }
    });

    // Outline color — applied via Apply STL button, not live

    // Live slice opacity
    document.getElementById('sldSliceOp').addEventListener('input', e => {
        const op = parseFloat(e.target.value);
        Object.values(sliceMeshes).forEach(m => {
            if (m) { m.material.opacity = op; m.material.transparent = op < 1; }
        });
        if (sectionSliceMesh) { sectionSliceMesh.material.opacity = op; sectionSliceMesh.material.transparent = op < 1; }
    });

    // Live toggles
    document.getElementById('chkAxes').addEventListener('change', e => { if (axesHelper) axesHelper.visible = e.target.checked; });
    document.getElementById('chkGrid').addEventListener('change', e => { if (gridHelper) gridHelper.visible = e.target.checked; });

    // Pick orbit center
    document.getElementById('btnPickCenter').addEventListener('click', () => {
        _pickingCenter = true;
        document.getElementById('pickCenterHint').style.display = 'block';
        renderer.domElement.style.cursor = 'crosshair';
    });

    // Legend toggle
    document.getElementById('chkLegend').addEventListener('change', e => {
        document.getElementById('colorbar').style.display = e.target.checked ? '' : 'none';
    });

    // Apply Slices button
    document.getElementById('btnApplySlices').addEventListener('click', () => {
        if (!selectedCase || _loading) return;
        loadAll();
    });

    // Glyph toggle - show/hide
    document.getElementById('chkGlyph').addEventListener('change', e => {
        const show = e.target.checked;
        Object.values(glyphGroups).forEach(g => { if (g) g.visible = show; });
        if (sectionGlyphGroup) sectionGlyphGroup.visible = show;
    });

    // Glyph Apply button - reload with new count/scale
    document.getElementById('btnApplyGlyphs').addEventListener('click', () => {
        if (!selectedCase || _loading) return;
        // If glyphs not enabled, enable them
        if (!document.getElementById('chkGlyph').checked) {
            document.getElementById('chkGlyph').checked = true;
        }
        loadAll();
    });

    // Outline toggle — applied via Apply STL button, not live

    // Live slice visibility
    ['chkXY','chkXZ','chkYZ'].forEach(id => {
        const key = id === 'chkXY' ? 'xy' : id === 'chkXZ' ? 'xz' : 'yz';
        document.getElementById(id).addEventListener('change', e => {
            if (sliceMeshes[key]) sliceMeshes[key].visible = e.target.checked;
            if (glyphGroups[key]) glyphGroups[key].visible = e.target.checked && document.getElementById('chkGlyph').checked;
            if (outlineLines[key]) outlineLines[key].visible = e.target.checked && document.getElementById('chkOutline').checked;
        });
    });

    // Auto range toggle
    document.getElementById('chkAutoRange').addEventListener('change', e => {
        document.getElementById('inpMin').disabled = e.target.checked;
        document.getElementById('inpMax').disabled = e.target.checked;
    });
    // Initially enable/disable based on auto range state
    const autoRange = document.getElementById('chkAutoRange').checked;
    document.getElementById('inpMin').disabled = autoRange;
    document.getElementById('inpMax').disabled = autoRange;

    // Apply Range button - recolor without re-fetching slice geometry
    document.getElementById('btnApplyRange').addEventListener('click', () => applyRange());

    // Colormap change - update gradient preview
    document.getElementById('selCmap').addEventListener('change', e => {
        drawGradientPreview(e.target.value);
    });

    // Section controls
    document.getElementById('chkSection').addEventListener('change', e => {
        if (e.target.checked) {
            updateSectionPreview();
        } else {
            removeSectionPreview();
            // Remove computed section slice, glyphs, outline
            if (sectionSliceMesh) { scene.remove(sectionSliceMesh); sectionSliceMesh.geometry.dispose(); sectionSliceMesh.material.dispose(); sectionSliceMesh = null; }
            if (sectionGlyphGroup) { scene.remove(sectionGlyphGroup); disposeGroup(sectionGlyphGroup); sectionGlyphGroup = null; }
            if (sectionOutlineLine) { scene.remove(sectionOutlineLine); sectionOutlineLine.geometry.dispose(); sectionOutlineLine.material.dispose(); sectionOutlineLine = null; }
        }
    });
    ['sldAzimuth', 'sldElevation', 'sldSectionOffset'].forEach(id => {
        document.getElementById(id).addEventListener('input', () => {
            if (document.getElementById('chkSection').checked) updateSectionPreview();
        });
    });
    document.getElementById('btnApplySection').addEventListener('click', () => applySection());
    document.getElementById('btnOrientCamera').addEventListener('click', () => orientCameraToSection());

    // Stream Tracer
    document.getElementById('btnApplyStream').addEventListener('click', () => applyStreamlines());

    // Advanced Analysis toggle
    document.getElementById('btnAdvancedToggle').addEventListener('click', () => {
        const section = document.getElementById('advancedSection');
        const btn = document.getElementById('btnAdvancedToggle');
        const isOpen = section.style.display !== 'none';
        section.style.display = isOpen ? 'none' : 'block';
        btn.classList.toggle('open', !isOpen);
    });
    document.getElementById('chkStream').addEventListener('change', e => {
        if (streamGroup) streamGroup.visible = e.target.checked;
        if (streamBoxHelper) streamBoxHelper.visible = e.target.checked && document.getElementById('chkStreamBox').checked;
    });
    document.getElementById('chkStreamBox').addEventListener('change', e => {
        const vis = e.target.checked;
        if (vis && !streamBoxHelper) {
            // Create bounding box if it doesn't exist yet
            updateStreamBox();
        }
        if (streamBoxHelper) streamBoxHelper.visible = vis;
        if (streamBoxMesh) streamBoxMesh.visible = vis;
        _faceArrows.forEach(a => a.visible = vis);
    });
    // Animate streamlines toggle
    document.getElementById('chkStreamAnim').addEventListener('change', e => {
        document.getElementById('streamAnimControls').style.display = e.target.checked ? 'block' : 'none';
        if (e.target.checked) {
            enableStreamAnimation();
        } else {
            disableStreamAnimation();
        }
    });
    // Animate speed slider sync
    const sldAnimSpd = document.getElementById('sldStreamAnimSpeed');
    const vAnimSpd = document.getElementById('vStreamAnimSpeed');
    sldAnimSpd.addEventListener('input', () => {
        vAnimSpd.value = sldAnimSpd.value;
        _streamAnimSpeed = parseFloat(sldAnimSpd.value);
    });
    vAnimSpd.addEventListener('change', () => {
        sldAnimSpd.value = vAnimSpd.value;
        _streamAnimSpeed = parseFloat(vAnimSpd.value);
    });
    // Live update bounding box preview when center sliders change
    ['sldStreamCX','sldStreamCY','sldStreamCZ'].forEach(id => {
        document.getElementById(id).addEventListener('input', () => {
            if (document.getElementById('chkStream').checked) updateStreamBox();
        });
    });

    // Seed Mode toggle: show/hide line seed options
    document.getElementById('selSeedMode').addEventListener('change', e => {
        const isLine = e.target.value === 'line';
        document.getElementById('lineSeedOpts').style.display = isLine ? '' : 'none';
        // Hide/show the 3D line visual when switching modes
        if (_lineSeedLine) {
            _lineSeedLine.visible = isLine && !document.getElementById('chkHideLine').checked;
        }
    });

    // Draw Line button: enter drawing mode
    document.getElementById('btnDrawLine').addEventListener('click', () => {
        startLineSeedDraw();
    });

    // Hide Line toggle
    document.getElementById('chkHideLine').addEventListener('change', e => {
        if (_lineSeedLine) _lineSeedLine.visible = !e.target.checked;
    });

    // ─── Threshold Filter ────────────────────────────────────────────────
    document.getElementById('chkThreshold').addEventListener('change', () => applyThreshold());
    document.getElementById('btnApplyThreshold').addEventListener('click', () => applyThreshold());
    setupSliderSync('sldThreshOp', 'vThreshOp');

    // ─── Probe / Point Query ──────────────────────────────────────────────
    document.getElementById('btnProbe').addEventListener('click', () => startProbe());
    document.getElementById('btnProbeClear').addEventListener('click', () => clearProbeMarkers());
    // Probe click handler (on renderer canvas, high priority)
    renderer.domElement.addEventListener('click', (e) => {
        if (_probing) handleProbeClick(e);
    }, true);
    // Cancel probe with Escape
    document.addEventListener('keydown', (e) => {
        if (_probing && e.key === 'Escape') {
            _probing = false;
            renderer.domElement.style.cursor = '';
            document.getElementById('btnProbe').innerHTML = '<span class="material-icons">gps_fixed</span> Probe Point';
        }
        if (_linePlotDrawing && e.key === 'Escape') {
            _linePlotDrawing = false;
            renderer.domElement.style.cursor = '';
            document.getElementById('btnLinePlotDraw').innerHTML = '<span class="material-icons">edit</span> Pick Point';
        }
        if (_areaDrawing && e.key === 'Escape') {
            cancelAreaDraw();
        }
    });

    // ─── Pedestrian Wind Comfort ──────────────────────────────────────────
    document.getElementById('chkComfort').addEventListener('change', e => {
        applyComfortMap(e.target.checked);
    });

    // ─── Line Plot ────────────────────────────────────────────────────────
    document.getElementById('btnLinePlotDraw').addEventListener('click', () => startLinePlotDraw());
    renderer.domElement.addEventListener('click', (e) => {
        if (_linePlotDrawing) handleLinePlotClick(e);
    }, true);
    document.getElementById('btnLinePlotApply').addEventListener('click', () => fetchLinePlot());
    document.getElementById('btnLinePlotClose').addEventListener('click', () => {
        document.getElementById('linePlotPanel').style.display = 'none';
    });
    initLinePlotDrag();

    // ─── Area Comfort Statistics ──────────────────────────────────────────
    document.getElementById('btnAreaDraw').addEventListener('click', () => startAreaDraw());
    document.getElementById('btnAreaUndo').addEventListener('click', () => undoAreaPoint());
    document.getElementById('btnAreaClose').addEventListener('click', () => closeAreaPolygon());
    document.getElementById('btnAreaCancel').addEventListener('click', () => cancelAreaDraw());
    document.getElementById('btnAreaUpdate').addEventListener('click', () => computeAreaStats());
    document.getElementById('btnAreaStatsClose').addEventListener('click', () => {
        document.getElementById('areaStatsPanel').style.display = 'none';
        clearAreaPolygonVisual();
        _areaPolygonPts = [];
        document.getElementById('btnAreaUpdate').style.display = 'none';
    });
    renderer.domElement.addEventListener('click', (e) => {
        if (_areaDrawing) handleAreaClick(e);
    }, true);
    renderer.domElement.addEventListener('dblclick', (e) => {
        if (_areaDrawing && _areaPolygonPts.length >= 3) {
            e.preventDefault();
            e.stopPropagation();
            closeAreaPolygon();
        }
    }, true);
    initAreaStatsDrag();

    // Card collapse
    document.querySelectorAll('.card-header').forEach(h => {
        h.addEventListener('click', () => {
            const body = h.nextElementSibling;
            if (body) body.classList.toggle('collapsed');
        });
    });

    // Allow Enter key in browse path
    document.getElementById('browsePath').addEventListener('keydown', e => {
        if (e.key === 'Enter') navigateBrowse(e.target.value);
    });

    // Allow typing in path input
    document.getElementById('casePath').addEventListener('dblclick', () => {
        const inp = document.getElementById('casePath');
        inp.readOnly = false;
        inp.focus();
    });
    document.getElementById('casePath').addEventListener('keydown', async e => {
        if (e.key === 'Enter') {
            e.target.readOnly = true;
            const path = e.target.value;
            if (path) {
                document.getElementById('caseInfo').textContent = 'Validating...';
                try {
                    const resp = await fetch('/api/validate_case?path=' + encodeURIComponent(path));
                    const data = await resp.json();
                    if (data.valid) { selectedCase = data; onCaseLoaded(data); }
                    else document.getElementById('caseInfo').textContent = 'Invalid: ' + (data.error || '');
                } catch(err) { document.getElementById('caseInfo').textContent = 'Error: ' + err.message; }
            }
        }
    });
}

// ─── Binary Parsing ─────────────────────────────────────────────────────────
function parseBinarySlice(buffer) {
    const dv = new DataView(buffer);
    const headerLen = dv.getUint32(0, true);
    const headerStr = new TextDecoder().decode(new Uint8Array(buffer, 4, headerLen));
    const header = JSON.parse(headerStr);

    let offset = 4 + headerLen;

    const posBytes = header.n_points * 3 * 4;
    const positions = new Float32Array(buffer.slice(offset, offset + posBytes));
    offset += posBytes;

    const idxBytes = header.n_triangles * 3 * 4;
    const indices = new Uint32Array(buffer.slice(offset, offset + idxBytes));
    offset += idxBytes;

    const colBytes = header.n_points * 3;
    const colorsU8 = new Uint8Array(buffer, offset, colBytes);
    const colors = new Float32Array(colBytes);
    for (let i = 0; i < colBytes; i++) colors[i] = colorsU8[i] * 0.00392156862745098;
    offset += colBytes;

    // Per-vertex magnitudes for client-side recoloring
    let magnitudes = null;
    if (header.has_magnitudes) {
        const magBytes = header.n_points * 4;
        magnitudes = new Float32Array(buffer.slice(offset, offset + magBytes));
        offset += magBytes;
    }

    // Glyphs
    let glyphs = null;
    if (header.n_glyphs && header.n_glyphs > 0) {
        const ng = header.n_glyphs;
        const gPos = new Float32Array(buffer.slice(offset, offset + ng*3*4)); offset += ng*3*4;
        const gDir = new Float32Array(buffer.slice(offset, offset + ng*3*4)); offset += ng*3*4;
        const gMag = new Float32Array(buffer.slice(offset, offset + ng*4)); offset += ng*4;
        glyphs = { positions: gPos, directions: gDir, magnitudes: gMag, n: ng, maxMag: header.max_magnitude || 1 };
    }

    return { header, positions, indices, colors, magnitudes, glyphs };
}

function parseBinaryOutline(buffer) {
    if (buffer.byteLength < 8) return { points: null, lines: null, n_points: 0, n_segments: 0 };
    const dv = new DataView(buffer);
    const nPoints = dv.getUint32(0, true);
    const nSegs = dv.getUint32(4, true);
    if (nPoints === 0) return { points: null, lines: null, n_points: 0, n_segments: 0 };
    let offset = 8;
    const ptBytes = nPoints * 3 * 4;
    const points = new Float32Array(buffer.slice(offset, offset + ptBytes)); offset += ptBytes;
    const lnBytes = nSegs * 2 * 4;
    const lines = new Uint32Array(buffer.slice(offset, offset + lnBytes));
    return { points, lines, n_points: nPoints, n_segments: nSegs };
}

// ─── Main Load ──────────────────────────────────────────────────────────────
async function loadAll() {
    if (!selectedCase || _loading) return;
    _loading = true;
    const loadStart = performance.now();
    const btn = document.getElementById('btnLoad');
    btn.disabled = true;
    showLoading('Initializing...');

    try {
        const ts = document.getElementById('selTs').value;
        const field = document.getElementById('selField').value;
        const cmap = document.getElementById('selCmap').value;
        const autoRange = document.getElementById('chkAutoRange').checked;
        const vmin = autoRange ? null : parseFloat(document.getElementById('inpMin').value);
        const vmax = autoRange ? null : parseFloat(document.getElementById('inpMax').value);
        const glyphEnabled = document.getElementById('chkGlyph').checked;
        const glyphCount = parseInt(document.getElementById('inpGCount').value);
        const sliceOpacity = parseFloat(document.getElementById('sldSliceOp').value);

        globalVmin = null;
        globalVmax = null;

        // STL - only load if checkbox is checked
        const stlPromise = (document.getElementById('chkSTL').checked && selectedCase.stl_files.length > 0)
            ? loadSTL(selectedCase.stl_files[0])
            : Promise.resolve();

        // Slices in parallel
        const sliceConfigs = [
            { key: 'xy', chk: 'chkXY', normal: 'z', sld: 'sldZ' },
            { key: 'xz', chk: 'chkXZ', normal: 'y', sld: 'sldY' },
            { key: 'yz', chk: 'chkYZ', normal: 'x', sld: 'sldX' },
        ];

        const slicePromises = [];
        for (const sc of sliceConfigs) {
            if (!document.getElementById(sc.chk).checked) {
                removeSlice(sc.key);
                continue;
            }
            const originVal = parseFloat(document.getElementById(sc.sld).value);
            showLoading(`Computing ${sc.key.toUpperCase()} slice...`);

            const params = new URLSearchParams({
                case: selectedCase.path, timestep: ts, field: field,
                normal: sc.normal, origin: originVal, colormap: cmap,
                glyphs: glyphEnabled ? 'true' : 'false', glyph_count: glyphCount,
            });
            if (vmin !== null) params.set('vmin', vmin);
            if (vmax !== null) params.set('vmax', vmax);

            slicePromises.push(
                fetch('/api/slice?' + params)
                    .then(r => r.ok ? r.arrayBuffer() : null)
                    .then(buf => buf ? { key: sc.key, config: sc, data: parseBinarySlice(buf) } : null)
                    .catch(e => { console.error(`Slice ${sc.key} failed:`, e); return null; })
            );
        }

        showLoading('Loading data...');
        const [, ...sliceResults] = await Promise.all([stlPromise, ...slicePromises]);

        // Render slices
        for (const result of sliceResults) {
            if (!result) continue;
            const { key, config, data } = result;
            removeSlice(key);
            showLoading(`Rendering ${key.toUpperCase()}...`);

            renderSlice(key, data, sliceOpacity);
            sliceData[key] = data; // store for recoloring

            if (data.glyphs && glyphEnabled) renderGlyphs2D(key, data.glyphs);

            if (globalVmin === null || data.header.vmin < globalVmin) globalVmin = data.header.vmin;
            if (globalVmax === null || data.header.vmax > globalVmax) globalVmax = data.header.vmax;

            // Outline
            if (document.getElementById('chkOutline').checked && selectedCase.stl_files.length > 0) {
                loadOutline(key, selectedCase.stl_files[0], config.normal,
                    parseFloat(document.getElementById(config.sld).value));
            }
        }

        // Update UI
        const anyResult = sliceResults.find(r => r);
        if (anyResult) {
            const h = anyResult.data.header;
            updateStats(h);
            const displayMin = autoRange ? (globalVmin || 0) : vmin;
            const displayMax = autoRange ? (globalVmax || 3) : vmax;
            drawColorbar(cmap, displayMin, displayMax);
            drawGradientPreview(cmap);
            document.getElementById('cbTitle').textContent = FIELD_LABELS[field] || field;
            if (autoRange) {
                document.getElementById('inpMin').value = displayMin.toFixed(2);
                document.getElementById('inpMax').value = displayMax.toFixed(2);
                document.getElementById('inpMinTB').value = displayMin.toFixed(2);
                document.getElementById('inpMaxTB').value = displayMax.toFixed(2);
            }
            if (h.bounds) {
                const b = h.bounds;
                domainCenter.set((b[0]+b[1])/2, (b[2]+b[3])/2, (b[4]+b[5])/2);
                domainSize = Math.max(b[1]-b[0], b[3]-b[2], b[5]-b[4]);
            }
        }

        // Only set camera on first load — default to top view
        if (!_hasLoadedOnce) {
            camPreset('top');
            _hasLoadedOnce = true;
        }

        const dt = Math.round(performance.now() - loadStart);
        console.log('LOAD_TIME: ' + dt + 'ms');

    } catch (e) {
        console.error('Load error:', e);
    } finally {
        btn.disabled = false;
        _loading = false;
        hideLoading();
    }
}

// ─── STL Loading ────────────────────────────────────────────────────────────
async function loadSTL(stlPath) {
    if (stlMesh) { scene.remove(stlMesh); stlMesh.geometry.dispose(); stlMesh.material.dispose(); stlMesh = null; }

    return new Promise((resolve) => {
        const loader = new THREE.STLLoader();
        loader.load('/api/stl?path=' + encodeURIComponent(stlPath), geometry => {
            geometry.computeVertexNormals();
            geometry.computeBoundingBox();

            const color = document.getElementById('clrSTL').value;
            const opacity = parseFloat(document.getElementById('sldSTLOp').value);
            stlMesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
                color: color,
                opacity: opacity,
                transparent: opacity < 1,
                wireframe: document.getElementById('chkWire').checked,
                side: THREE.DoubleSide,
                shininess: 30,
                specular: 0x222222,
                depthWrite: opacity >= 1,
            }));
            stlMesh.renderOrder = opacity >= 1 ? 0 : 1;
            scene.add(stlMesh);

            const box = geometry.boundingBox;
            const center = new THREE.Vector3(); box.getCenter(center);
            domainCenter.copy(center);
            const size = new THREE.Vector3(); box.getSize(size);
            domainSize = Math.max(size.x, size.y, size.z);
            // Only move camera on first STL load
            if (!_hasLoadedOnce) {
                controls.target.copy(center);
                camera.position.set(center.x + domainSize, center.y - domainSize * 0.8, center.z + domainSize * 0.6);
                controls.update();
            }
            resolve();
        }, undefined, () => resolve());
    });
}

// ─── Slice Rendering ────────────────────────────────────────────────────────
function removeSlice(key) {
    if (sliceMeshes[key]) { scene.remove(sliceMeshes[key]); sliceMeshes[key].geometry.dispose(); sliceMeshes[key].material.dispose(); sliceMeshes[key] = null; }
    if (glyphGroups[key]) { scene.remove(glyphGroups[key]); disposeGroup(glyphGroups[key]); glyphGroups[key] = null; }
    delete glyphRawData[key];
    if (outlineLines[key]) { scene.remove(outlineLines[key]); outlineLines[key].geometry.dispose(); outlineLines[key].material.dispose(); outlineLines[key] = null; }
    delete sliceData[key];
}

function renderSlice(key, data, opacity) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geom.computeVertexNormals();

    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: opacity < 1, opacity: opacity,
        side: THREE.DoubleSide, depthWrite: opacity >= 1,
    }));
    mesh.renderOrder = 2;
    sliceMeshes[key] = mesh;
    scene.add(mesh);

    document.getElementById('cPts').textContent = data.header.n_points.toLocaleString() + ' pts';
    document.getElementById('cTri').textContent = data.header.n_triangles.toLocaleString() + ' tri';
}

// ─── Line-Based Glyph Rendering (3-line arrows) ────────────────────────────
function buildLineGlyphs(g, userScale, color) {
    // Each arrow = 3 line segments (shaft + 2 chevron lines) = 6 vertices
    const n = g.n;
    const positions = [];
    const defaultDir = new THREE.Vector3(1, 0, 0);
    const tempDir = new THREE.Vector3();
    const tempQuat = new THREE.Quaternion();

    // Arrow template points (pointing along +X):
    // Shaft: (0,0,0) → (1,0,0)
    // Chevron: (1,0,0) → (0.7, 0.15, 0)
    // Chevron: (1,0,0) → (0.7, -0.15, 0)
    const template = [
        // shaft
        [0, 0, 0], [1, 0, 0],
        // chevron top
        [1, 0, 0], [0.7, 0.15, 0],
        // chevron bottom
        [1, 0, 0], [0.7, -0.15, 0],
    ];

    let count = 0;
    for (let i = 0; i < n; i++) {
        const m = g.magnitudes[i];
        if (m < 0.01) continue;

        const px = g.positions[i*3], py = g.positions[i*3+1], pz = g.positions[i*3+2];
        const dx = g.directions[i*3], dy = g.directions[i*3+1], dz = g.directions[i*3+2];

        tempDir.set(dx, dy, dz);
        if (tempDir.lengthSq() < 1e-10) continue;
        tempDir.normalize();

        // Arrow length = magnitude * userScale
        const len = m * userScale;
        tempQuat.setFromUnitVectors(defaultDir, tempDir);

        // Transform template points
        for (let j = 0; j < template.length; j++) {
            const tp = new THREE.Vector3(template[j][0] * len, template[j][1] * len, template[j][2] * len);
            tp.applyQuaternion(tempQuat);
            positions.push(px + tp.x, py + tp.y, pz + tp.z);
        }
        count++;
    }

    if (count === 0) return null;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));

    const mat = new THREE.LineBasicMaterial({ color: color, linewidth: 1 });
    const lines = new THREE.LineSegments(geom, mat);
    lines.renderOrder = 4;
    return lines;
}

function renderGlyphs2D(key, g) {
    if (glyphGroups[key]) { scene.remove(glyphGroups[key]); disposeGroup(glyphGroups[key]); }

    const n = g.n;
    if (n === 0) return;

    glyphRawData[key] = g; // store for rescaling

    const userScale = parseFloat(document.getElementById('sldGScl').value);
    const glyphColor = document.getElementById('clrGlyph').value;

    const lines = buildLineGlyphs(g, userScale, glyphColor);
    if (!lines) return;

    const group = new THREE.Group();
    group.add(lines);
    group.renderOrder = 4;
    glyphGroups[key] = group;
    scene.add(group);
}

// ─── STL Outline ────────────────────────────────────────────────────────────
async function loadOutline(key, stlPath, normal, originVal) {
    if (outlineLines[key]) { scene.remove(outlineLines[key]); outlineLines[key].geometry.dispose(); outlineLines[key].material.dispose(); outlineLines[key] = null; }

    try {
        const params = new URLSearchParams({ stl: stlPath, normal: normal, origin: originVal });
        const resp = await fetch('/api/stl_cut?' + params);
        if (!resp.ok) return;
        const buf = await resp.arrayBuffer();
        const data = parseBinaryOutline(buf);
        if (!data.points || data.n_points === 0) return;

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(data.points, 3));
        geom.setIndex(new THREE.BufferAttribute(data.lines, 1));

        const outlineColor = document.getElementById('clrOutline').value;
        outlineLines[key] = new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: outlineColor, linewidth: 2 }));
        outlineLines[key].renderOrder = 3;
        scene.add(outlineLines[key]);
    } catch (e) { console.warn('Outline failed:', e); }
}

// ─── Auto Range — compute from loaded slice data and apply ───────────────────
function autoRangeApply() {
    let dMin = Infinity, dMax = -Infinity;
    Object.values(sliceData).forEach(d => {
        if (!d.magnitudes) return;
        for (let i = 0; i < d.magnitudes.length; i++) {
            const v = d.magnitudes[i];
            if (v < dMin) dMin = v;
            if (v > dMax) dMax = v;
        }
    });
    if (!isFinite(dMin) || !isFinite(dMax)) return; // no data loaded
    globalVmin = dMin;
    globalVmax = dMax;
    document.getElementById('inpMin').value = dMin.toFixed(2);
    document.getElementById('inpMax').value = dMax.toFixed(2);
    document.getElementById('inpMinTB').value = dMin.toFixed(2);
    document.getElementById('inpMaxTB').value = dMax.toFixed(2);
    applyRange();
}

// ─── Apply Range (Client-side recoloring) ───────────────────────────────────
function applyRange() {
    const cmap = document.getElementById('selCmap').value;
    const vmin = parseFloat(document.getElementById('inpMin').value);
    const vmax = parseFloat(document.getElementById('inpMax').value);

    if (isNaN(vmin) || isNaN(vmax) || vmin >= vmax) return;

    // Recolor all loaded slices using stored magnitudes
    Object.entries(sliceData).forEach(([key, data]) => {
        if (!data.magnitudes || !sliceMeshes[key]) return;
        const newColors = recolorMagnitudes(data.magnitudes, vmin, vmax, cmap);
        const colorAttr = sliceMeshes[key].geometry.getAttribute('color');
        colorAttr.array.set(newColors);
        colorAttr.needsUpdate = true;
    });

    // Update colorbar
    drawColorbar(cmap, vmin, vmax);
    drawGradientPreview(cmap);
    globalVmin = vmin;
    globalVmax = vmax;
}

function recolorMagnitudes(magnitudes, vmin, vmax, cmapName) {
    const n = magnitudes.length;
    const colors = new Float32Array(n * 3);
    const rng = vmax - vmin;
    const invRng = rng > 1e-10 ? 1.0 / rng : 1.0;

    for (let i = 0; i < n; i++) {
        const t = Math.max(0, Math.min(1, (magnitudes[i] - vmin) * invRng));
        const [r, g, b] = sampleCmap(cmapName, t);
        colors[i*3] = r;
        colors[i*3+1] = g;
        colors[i*3+2] = b;
    }
    return colors;
}

// ─── Custom Section ─────────────────────────────────────────────────────────
function getSectionNormalAndOrigin() {
    const az = parseFloat(document.getElementById('sldAzimuth').value) * Math.PI / 180;
    const el = parseFloat(document.getElementById('sldElevation').value) * Math.PI / 180;
    const offset = parseFloat(document.getElementById('sldSectionOffset').value);

    const nx = Math.cos(el) * Math.cos(az);
    const ny = Math.cos(el) * Math.sin(az);
    const nz = Math.sin(el);
    const normal = new THREE.Vector3(nx, ny, nz).normalize();
    const origin = domainCenter.clone().add(normal.clone().multiplyScalar(offset));

    return { normal, origin, nx, ny, nz, offset };
}

function updateSectionPreview() {
    const { normal, origin } = getSectionNormalAndOrigin();

    if (!sectionPreviewPlane) {
        const planeGeo = new THREE.PlaneGeometry(domainSize * 1.5, domainSize * 1.5);
        const planeMat = new THREE.MeshBasicMaterial({
            color: 0x2563eb, transparent: true, opacity: 0.12,
            side: THREE.DoubleSide, depthWrite: false
        });
        sectionPreviewPlane = new THREE.Mesh(planeGeo, planeMat);
        sectionPreviewPlane.renderOrder = 0;
        scene.add(sectionPreviewPlane);
    }

    sectionPreviewPlane.position.copy(origin);
    const lookTarget = origin.clone().add(normal);
    sectionPreviewPlane.lookAt(lookTarget);
    sectionPreviewPlane.visible = true;

    // Update plane size based on domain
    if (domainSize > 10) {
        sectionPreviewPlane.geometry.dispose();
        sectionPreviewPlane.geometry = new THREE.PlaneGeometry(domainSize * 1.5, domainSize * 1.5);
    }
}

function removeSectionPreview() {
    if (sectionPreviewPlane) {
        sectionPreviewPlane.visible = false;
    }
}

async function applySection() {
    if (!selectedCase || _loading) return;

    const { nx, ny, nz, origin } = getSectionNormalAndOrigin();
    const ts = document.getElementById('selTs').value;
    const field = document.getElementById('selField').value;
    const cmap = document.getElementById('selCmap').value;
    const autoRange = document.getElementById('chkAutoRange').checked;
    const vmin = autoRange ? null : parseFloat(document.getElementById('inpMin').value);
    const vmax = autoRange ? null : parseFloat(document.getElementById('inpMax').value);
    const glyphEnabled = document.getElementById('chkGlyph').checked;
    const glyphCount = parseInt(document.getElementById('inpGCount').value);
    const sliceOpacity = parseFloat(document.getElementById('sldSliceOp').value);

    showLoading('Computing custom section...');
    _loading = true;

    try {
        const params = new URLSearchParams({
            case: selectedCase.path, timestep: ts, field: field,
            normal: `${nx},${ny},${nz}`,
            origin: '0',
            ox: origin.x, oy: origin.y, oz: origin.z,
            colormap: cmap,
            glyphs: glyphEnabled ? 'true' : 'false',
            glyph_count: glyphCount,
        });
        if (vmin !== null) params.set('vmin', vmin);
        if (vmax !== null) params.set('vmax', vmax);

        const resp = await fetch('/api/slice?' + params);
        if (!resp.ok) { console.error('Section failed'); return; }
        const buf = await resp.arrayBuffer();
        const data = parseBinarySlice(buf);

        // Remove old section
        if (sectionSliceMesh) { scene.remove(sectionSliceMesh); sectionSliceMesh.geometry.dispose(); sectionSliceMesh.material.dispose(); sectionSliceMesh = null; }
        if (sectionGlyphGroup) { scene.remove(sectionGlyphGroup); disposeGroup(sectionGlyphGroup); sectionGlyphGroup = null; }
        if (sectionOutlineLine) { scene.remove(sectionOutlineLine); sectionOutlineLine.geometry.dispose(); sectionOutlineLine.material.dispose(); sectionOutlineLine = null; }

        // Render section slice
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
        geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
        geom.computeVertexNormals();

        sectionSliceMesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
            vertexColors: true, transparent: sliceOpacity < 1, opacity: sliceOpacity,
            side: THREE.DoubleSide, depthWrite: sliceOpacity >= 1,
        }));
        sectionSliceMesh.renderOrder = 2;
        scene.add(sectionSliceMesh);
        sliceData['section'] = data;

        // Glyphs
        if (data.glyphs && glyphEnabled) {
            renderGlyphs2DSection(data.glyphs);
        }

        // Outline
        if (document.getElementById('chkOutline').checked && selectedCase.stl_files.length > 0) {
            const olParams = new URLSearchParams({
                stl: selectedCase.stl_files[0],
                normal: `${nx},${ny},${nz}`,
                origin: '0'
            });
        }

        // Update stats
        updateStats(data.header);
        if (autoRange) {
            drawColorbar(cmap, data.header.vmin, data.header.vmax);
            document.getElementById('inpMin').value = data.header.vmin.toFixed(2);
            document.getElementById('inpMax').value = data.header.vmax.toFixed(2);
            document.getElementById('inpMinTB').value = data.header.vmin.toFixed(2);
            document.getElementById('inpMaxTB').value = data.header.vmax.toFixed(2);
        }

    } catch (e) {
        console.error('Section error:', e);
    } finally {
        _loading = false;
        hideLoading();
    }
}

function renderGlyphs2DSection(g) {
    const n = g.n;
    if (n === 0) return;

    sectionGlyphRawData = g; // store for rescaling

    const userScale = parseFloat(document.getElementById('sldGScl').value);
    const glyphColor = document.getElementById('clrGlyph').value;

    const lines = buildLineGlyphs(g, userScale, glyphColor);
    if (!lines) return;

    sectionGlyphGroup = new THREE.Group();
    sectionGlyphGroup.add(lines);
    sectionGlyphGroup.renderOrder = 4;
    scene.add(sectionGlyphGroup);
}

function orientCameraToSection() {
    const { normal, origin } = getSectionNormalAndOrigin();
    camera.position.copy(origin).add(normal.clone().multiplyScalar(domainSize * 1.5));
    camera.up.set(0, 0, 1);
    controls.target.copy(origin);
    controls.update();
}

// ─── Colorbar ───────────────────────────────────────────────────────────────
function setViewportBg(hexColor) {
    scene.background = new THREE.Color(hexColor);
}

function drawColorbar(cmapName, vmin, vmax) {
    const canvas = document.getElementById('cbCanvas');
    const ctx = canvas.getContext('2d');
    const h = canvas.height, w = canvas.width;
    for (let y = 0; y < h; y++) {
        const t = 1 - y / h;
        const [r, g, b] = sampleCmap(cmapName, t);
        ctx.fillStyle = `rgb(${r*255|0},${g*255|0},${b*255|0})`;
        ctx.fillRect(0, y, w, 1);
    }
    document.getElementById('cbMax').textContent = vmax.toFixed(2);
    document.getElementById('cbMid').textContent = ((vmin + vmax) / 2).toFixed(2);
    document.getElementById('cbMin').textContent = vmin.toFixed(2);
}

function drawGradientPreview(cmapName) {
    const canvas = document.getElementById('gradientPreview');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    for (let x = 0; x < w; x++) {
        const t = x / w;
        const [r, g, b] = sampleCmap(cmapName, t);
        ctx.fillStyle = `rgb(${r*255|0},${g*255|0},${b*255|0})`;
        ctx.fillRect(x, 0, 1, canvas.height);
    }
    // Also draw on top-bar preview canvas
    drawGradientPreviewTB(cmapName);
}
function drawGradientPreviewTB(cmapName) {
    const canvas = document.getElementById('gradientPreviewTB');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    for (let x = 0; x < w; x++) {
        const t = x / w;
        const [r, g, b] = sampleCmap(cmapName, t);
        ctx.fillStyle = `rgb(${r*255|0},${g*255|0},${b*255|0})`;
        ctx.fillRect(x, 0, 1, canvas.height);
    }
}

// ─── Stats ──────────────────────────────────────────────────────────────────
function updateStats(h) {
    const s = h.stats;
    document.getElementById('sMin').textContent = s.min.toFixed(4);
    document.getElementById('sMax').textContent = s.max.toFixed(4);
    document.getElementById('sMean').textContent = s.mean.toFixed(4);
    document.getElementById('sStd').textContent = s.std.toFixed(4);
    document.getElementById('sVerts').textContent = h.n_points.toLocaleString();
    document.getElementById('sTris').textContent = h.n_triangles.toLocaleString();
}

// ─── Camera ─────────────────────────────────────────────────────────────────
function closeTBDrop() {
    document.getElementById('camDropMenu').classList.remove('open');
    document.getElementById('walkDropMenu').classList.remove('open');
    document.getElementById('legendDropMenu').classList.remove('open');
    document.getElementById('exportDropMenu').classList.remove('open');
    document.getElementById('viewportDropMenu').classList.remove('open');
}
function camPreset(view) {
    // Exit walkthrough if active
    if (_walkEnabled) disableWalkthrough();
    closeTBDrop();

    const c = domainCenter, d = domainSize || 1000;
    controls.target.copy(c);
    switch (view) {
        case 'top':   camera.position.set(c.x, c.y, c.z + d * 1.5); break;
        case 'front': camera.position.set(c.x, c.y - d * 1.5, c.z + d * 0.2); break;
        case 'right': camera.position.set(c.x + d * 1.5, c.y, c.z + d * 0.2); break;
        default:      camera.position.set(c.x + d * 0.9, c.y - d * 0.7, c.z + d * 0.5); break;
    }
    controls.update();
    // Hide center marker (orbit center reset to domain center)
    if (_centerMarker) _centerMarker.visible = false;
}

// ─── Utilities ──────────────────────────────────────────────────────────────
function disposeGroup(g) {
    g.traverse(c => {
        if (c.geometry) c.geometry.dispose();
        if (c.material) {
            if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
            else c.material.dispose();
        }
    });
}

function showLoading(msg) {
    document.getElementById('ldMsg').textContent = msg || 'Loading...';
    document.getElementById('loading').style.display = 'flex';
}

function hideLoading() {
    document.getElementById('loading').style.display = 'none';
}

// ─── Stream Tracer ──────────────────────────────────────────────────────────

// Face normals for the 6 box faces (in local coords)
const BOX_FACES = [
    { axis: 'x', dir:  1, name: '+X' },  // right
    { axis: 'x', dir: -1, name: '-X' },  // left
    { axis: 'y', dir:  1, name: '+Y' },  // front
    { axis: 'y', dir: -1, name: '-Y' },  // back
    { axis: 'z', dir:  1, name: '+Z' },  // top
    { axis: 'z', dir: -1, name: '-Z' },  // bottom
];

function getStreamBoxParams() {
    return {
        cx: parseFloat(document.getElementById('sldStreamCX').value),
        cy: parseFloat(document.getElementById('sldStreamCY').value),
        cz: parseFloat(document.getElementById('sldStreamCZ').value),
        sx: parseFloat(document.getElementById('vStreamSX').value),
        sy: parseFloat(document.getElementById('vStreamSY').value),
        sz: parseFloat(document.getElementById('vStreamSZ').value),
    };
}

function setStreamBoxParams(cx, cy, cz, sx, sy, sz) {
    // Allow free positioning — no clamping to domain bounds
    // The streamline API will handle out-of-bounds gracefully
    sx = Math.max(1, sx);
    sy = Math.max(1, sy);
    sz = Math.max(1, sz);
    // Expand slider range if value exceeds current bounds
    ['sldStreamCX', 'sldStreamCY', 'sldStreamCZ'].forEach((id, i) => {
        const sld = document.getElementById(id);
        if (!sld) return;
        const val = [cx, cy, cz][i];
        if (val < parseFloat(sld.min)) sld.min = Math.floor(val - 50);
        if (val > parseFloat(sld.max)) sld.max = Math.ceil(val + 50);
    });
    // Update all controls
    const updates = {
        sldStreamCX: cx, vStreamCX: cx,
        sldStreamCY: cy, vStreamCY: cy,
        sldStreamCZ: cz, vStreamCZ: cz,
        vStreamSX: sx, vStreamSY: sy, vStreamSZ: sz,
    };
    Object.entries(updates).forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el) el.value = Math.round(val * 10) / 10;
    });
}

function updateStreamBox() {
    const { cx, cy, cz, sx, sy, sz } = getStreamBoxParams();

    // Remove old
    if (streamBoxHelper) {
        scene.remove(streamBoxHelper);
        streamBoxHelper.geometry.dispose();
        streamBoxHelper.material.dispose();
        streamBoxHelper = null;
    }
    if (streamBoxMesh) {
        scene.remove(streamBoxMesh);
        streamBoxMesh.geometry.dispose();
        streamBoxMesh.material.dispose();
    }
    streamBoxMesh = null;

    // Wireframe edges (visible)
    const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
    const edges = new THREE.EdgesGeometry(boxGeo);
    streamBoxHelper = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
        color: 0x00ccff, linewidth: 1, transparent: true, opacity: 0.7
    }));
    streamBoxHelper.position.set(cx, cy, cz);
    streamBoxHelper.renderOrder = 5;
    streamBoxHelper.visible = document.getElementById('chkStreamBox').checked;
    scene.add(streamBoxHelper);

    // Thin invisible box for drag-translate (slightly smaller so arrows take priority)
    streamBoxMesh = new THREE.Mesh(
        new THREE.BoxGeometry(sx * 0.9, sy * 0.9, sz * 0.9),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })
    );
    streamBoxMesh.position.set(cx, cy, cz);
    streamBoxMesh.visible = document.getElementById('chkStreamBox').checked;
    scene.add(streamBoxMesh);

    // Arrow handles on each face (outward-pointing cones for resize)
    _faceArrows.forEach(a => { scene.remove(a); a.geometry.dispose(); a.material.dispose(); });
    _faceArrows = [];

    const arrowSize = 1.5;  // small fixed size
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0x00ccff, transparent: true, opacity: 0.85 });
    const faceConfigs = [
        { axis: 'x', dir:  1, pos: [cx + sx/2, cy, cz], rot: [0, 0, -Math.PI/2] },
        { axis: 'x', dir: -1, pos: [cx - sx/2, cy, cz], rot: [0, 0, Math.PI/2] },
        { axis: 'y', dir:  1, pos: [cx, cy + sy/2, cz], rot: [0, 0, 0] },
        { axis: 'y', dir: -1, pos: [cx, cy - sy/2, cz], rot: [Math.PI, 0, 0] },
        { axis: 'z', dir:  1, pos: [cx, cy, cz + sz/2], rot: [Math.PI/2, 0, 0] },
        { axis: 'z', dir: -1, pos: [cx, cy, cz - sz/2], rot: [-Math.PI/2, 0, 0] },
    ];

    const showBox = document.getElementById('chkStreamBox').checked;
    faceConfigs.forEach(fc => {
        const coneGeo = new THREE.ConeGeometry(arrowSize * 0.5, arrowSize, 8);
        const cone = new THREE.Mesh(coneGeo, arrowMat.clone());
        cone.position.set(fc.pos[0], fc.pos[1], fc.pos[2]);
        cone.rotation.set(fc.rot[0], fc.rot[1], fc.rot[2]);
        cone.renderOrder = 6;
        cone.userData = { faceAxis: fc.axis, faceDir: fc.dir };
        cone.visible = showBox;
        scene.add(cone);
        _faceArrows.push(cone);
    });

    boxGeo.dispose();
}

// ─── Interactive Box Drag ───────────────────────────────────────────────────
function initBoxInteraction() {
    const domEl = renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const plane = new THREE.Plane();
    const intersection = new THREE.Vector3();

    function getNDC(e) {
        const rect = domEl.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        return mouse;
    }

    function hitTestArrow(e) {
        if (_faceArrows.length === 0 || !document.getElementById('chkStream').checked) return null;
        getNDC(e);
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(_faceArrows);
        if (hits.length === 0) return null;
        return hits[0];
    }

    function hitTestBox(e) {
        if (!streamBoxMesh || !document.getElementById('chkStream').checked) return null;
        getNDC(e);
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObject(streamBoxMesh);
        if (hits.length === 0) return null;
        return hits[0];
    }

    function determineFace(hit) {
        // Determine which face was hit based on face normal
        const normal = hit.face.normal.clone();
        // Transform normal to world space
        normal.applyQuaternion(streamBoxMesh.quaternion);

        let bestFace = null, bestDot = -1;
        const axes = { x: new THREE.Vector3(1,0,0), y: new THREE.Vector3(0,1,0), z: new THREE.Vector3(0,0,1) };
        for (const f of BOX_FACES) {
            const faceNormal = axes[f.axis].clone().multiplyScalar(f.dir);
            const dot = normal.dot(faceNormal);
            if (dot > bestDot) { bestDot = dot; bestFace = f; }
        }
        return bestFace;
    }

    function getProjectedPoint(e) {
        getNDC(e);
        raycaster.setFromCamera(mouse, camera);
        if (raycaster.ray.intersectPlane(plane, intersection)) {
            return intersection.clone();
        }
        return null;
    }

    // LEFT MOUSE: line seed drawing takes priority, then arrow = resize, click box body = translate
    domEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;

        // Line seed drawing intercepts all left clicks when active
        if (_lineSeedDrawing) {
            handleLineSeedClick(e);
            return;
        }

        if (!document.getElementById('chkStream').checked) return;
        if (!document.getElementById('chkStreamBox').checked) return;

        const params = getStreamBoxParams();

        // Check arrow cones first (resize handles — priority over box body)
        const arrowHit = hitTestArrow(e);
        if (arrowHit) {
            e.preventDefault();
            e.stopPropagation();

            const ud = arrowHit.object.userData;
            const face = { axis: ud.faceAxis, dir: ud.faceDir };
            const axisVec = new THREE.Vector3(
                face.axis === 'x' ? 1 : 0,
                face.axis === 'y' ? 1 : 0,
                face.axis === 'z' ? 1 : 0
            );
            const hitPoint = arrowHit.point.clone();
            const camDir = camera.getWorldDirection(new THREE.Vector3());
            plane.setFromNormalAndCoplanarPoint(camDir, hitPoint);

            _boxDrag = {
                mode: 'resize',
                face: face,
                axisVec: axisVec,
                startPoint: hitPoint,
                startParams: { ...params },
            };
            controls.enabled = false;
            return;
        }

        // Check box body (translate)
        const boxHit = hitTestBox(e);
        if (boxHit) {
            e.preventDefault();
            e.stopPropagation();

            const hitPoint = boxHit.point.clone();
            const camDir = camera.getWorldDirection(new THREE.Vector3());
            plane.setFromNormalAndCoplanarPoint(camDir, hitPoint);

            _boxDrag = {
                mode: 'translate',
                startPoint: hitPoint,
                startParams: { ...params },
            };
            controls.enabled = false;
        }
    }, true);

    domEl.addEventListener('pointermove', (e) => {
        if (!_boxDrag) {
            // Don't override crosshair when picking center
            if (_pickingCenter) return;
            // Hover cursor: arrows = resize, box body = move
            if (document.getElementById('chkStream')?.checked && document.getElementById('chkStreamBox')?.checked) {
                const arrowHit = hitTestArrow(e);
                if (arrowHit) {
                    domEl.style.cursor = 'ew-resize';
                    _faceArrows.forEach(a => a.material.opacity = 0.4);
                    arrowHit.object.material.opacity = 1.0;
                } else {
                    _faceArrows.forEach(a => a.material.opacity = 0.85);
                    const boxHit = hitTestBox(e);
                    domEl.style.cursor = boxHit ? 'move' : '';
                }
            }
            return;
        }

        e.preventDefault();
        e.stopPropagation();

        const current = getProjectedPoint(e);
        if (!current) return;

        const delta = current.clone().sub(_boxDrag.startPoint);
        const sp = _boxDrag.startParams;

        if (_boxDrag.mode === 'translate') {
            setStreamBoxParams(
                sp.cx + delta.x, sp.cy + delta.y, sp.cz + delta.z,
                sp.sx, sp.sy, sp.sz
            );
            updateStreamBox();
        } else if (_boxDrag.mode === 'resize') {
            const face = _boxDrag.face;
            const axisDelta = delta.dot(_boxDrag.axisVec) * face.dir;

            let ncx = sp.cx, ncy = sp.cy, ncz = sp.cz;
            let nsx = sp.sx, nsy = sp.sy, nsz = sp.sz;

            if (face.axis === 'x') {
                nsx = Math.max(10, sp.sx + axisDelta);
                ncx = sp.cx + axisDelta / 2 * face.dir;
            } else if (face.axis === 'y') {
                nsy = Math.max(10, sp.sy + axisDelta);
                ncy = sp.cy + axisDelta / 2 * face.dir;
            } else {
                nsz = Math.max(5, sp.sz + axisDelta);
                ncz = sp.cz + axisDelta / 2 * face.dir;
            }

            setStreamBoxParams(ncx, ncy, ncz, nsx, nsy, nsz);
            updateStreamBox();
        }
    }, true);

    const endDrag = (e) => {
        if (!_boxDrag) return;
        _boxDrag = null;
        controls.enabled = true;
        domEl.style.cursor = '';
    };

    domEl.addEventListener('pointerup', endDrag, true);
    domEl.addEventListener('pointerleave', endDrag, true);
}

// ─── Line Seed Drawing ──────────────────────────────────────────────────────

function startLineSeedDraw() {
    _lineSeedDrawing = true;
    _lineSeedClickCount = 0;
    renderer.domElement.style.cursor = 'crosshair';
    document.getElementById('btnDrawLine').textContent = 'Click point A in viewport...';
    document.getElementById('btnDrawLine').classList.add('active');
}

function stopLineSeedDraw() {
    _lineSeedDrawing = false;
    _lineSeedClickCount = 0;
    renderer.domElement.style.cursor = '';
    const btn = document.getElementById('btnDrawLine');
    btn.innerHTML = '<span class="material-icons" style="font-size:14px;">edit</span> Draw Line';
    btn.classList.remove('active');
}

function handleLineSeedClick(e) {
    if (!_lineSeedDrawing) return false;
    if (e.button !== 0) return false;

    // Raycast against all visible slice meshes and STL to find a 3D point
    const rect = renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, camera);

    // Collect all hittable objects (slices, STL, ground grid)
    const targets = [];
    Object.values(sliceMeshes).forEach(m => { if (m && m.visible) targets.push(m); });
    if (sectionSliceMesh && sectionSliceMesh.visible) targets.push(sectionSliceMesh);
    if (stlMesh && stlMesh.visible) targets.push(stlMesh);
    if (gridHelper && gridHelper.visible) targets.push(gridHelper);

    // Also try a horizontal plane at current Z value as fallback
    let point = null;
    if (targets.length > 0) {
        const hits = raycaster.intersectObjects(targets, true);
        if (hits.length > 0) point = hits[0].point.clone();
    }
    if (!point) {
        // Fallback: intersect with Z plane at current line Z or bounding box center Z
        const zVal = parseFloat(document.getElementById('vLineAZ').value) || parseFloat(document.getElementById('sldStreamCZ').value);
        const zPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -zVal);
        const intersection = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(zPlane, intersection)) {
            point = intersection;
        }
    }
    if (!point) return false;

    if (_lineSeedClickCount === 0) {
        // Set point A
        document.getElementById('vLineAX').value = Math.round(point.x * 10) / 10;
        document.getElementById('vLineAY').value = Math.round(point.y * 10) / 10;
        document.getElementById('vLineAZ').value = Math.round(point.z * 10) / 10;
        _lineSeedClickCount = 1;
        document.getElementById('btnDrawLine').textContent = 'Click point B in viewport...';
    } else {
        // Set point B
        document.getElementById('vLineBX').value = Math.round(point.x * 10) / 10;
        document.getElementById('vLineBY').value = Math.round(point.y * 10) / 10;
        document.getElementById('vLineBZ').value = Math.round(point.z * 10) / 10;
        // Done drawing
        stopLineSeedDraw();
        updateLineSeedVisual();
    }

    e.preventDefault();
    e.stopPropagation();
    return true;
}

function disposeLineSeedVisual() {
    if (_lineSeedLine) {
        scene.remove(_lineSeedLine);
        _lineSeedLine.children.forEach(c => {
            if (c.geometry) c.geometry.dispose();
            if (c.material) c.material.dispose();
        });
        _lineSeedLine = null;
    }
}

function updateLineSeedVisual() {
    disposeLineSeedVisual();

    const ax = parseFloat(document.getElementById('vLineAX').value) || 0;
    const ay = parseFloat(document.getElementById('vLineAY').value) || 0;
    const az = parseFloat(document.getElementById('vLineAZ').value) || 0;
    const bx = parseFloat(document.getElementById('vLineBX').value) || 0;
    const by = parseFloat(document.getElementById('vLineBY').value) || 0;
    const bz = parseFloat(document.getElementById('vLineBZ').value) || 0;

    // Don't draw if A == B
    if (ax === bx && ay === by && az === bz) return;

    const grp = new THREE.Group();
    grp.renderOrder = 10;

    // Line from A to B
    const positions = new Float32Array([ax, ay, az, bx, by, bz]);
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0xff4444, linewidth: 2, depthTest: true });
    const line = new THREE.Line(lineGeom, lineMat);
    line.renderOrder = 10;
    grp.add(line);

    // Endpoint spheres — small, tagged for drag detection
    const sphereGeo = new THREE.SphereGeometry(0.6, 10, 10);
    const sphereA = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    sphereA.position.set(ax, ay, az);
    sphereA.renderOrder = 10;
    sphereA.userData.lineSeedEndpoint = 'A';
    grp.add(sphereA);

    const sphereB = new THREE.Mesh(sphereGeo.clone(), new THREE.MeshBasicMaterial({ color: 0x00ff00 }));
    sphereB.position.set(bx, by, bz);
    sphereB.renderOrder = 10;
    sphereB.userData.lineSeedEndpoint = 'B';
    grp.add(sphereB);

    _lineSeedLine = grp;
    _lineSeedLine.visible = !document.getElementById('chkHideLine').checked;
    scene.add(_lineSeedLine);
}

// ─── Line Seed Endpoint Dragging ────────────────────────────────────────────

function getLineSeedEndpointSpheres() {
    if (!_lineSeedLine) return [];
    return _lineSeedLine.children.filter(c => c.userData && c.userData.lineSeedEndpoint);
}

function initLineSeedDrag() {
    const domEl = renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const dragPlane = new THREE.Plane();
    const intersection = new THREE.Vector3();

    function getNDC(e) {
        const rect = domEl.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    }

    function hitEndpoint(e) {
        const spheres = getLineSeedEndpointSpheres();
        if (spheres.length === 0) return null;
        getNDC(e);
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(spheres);
        return hits.length > 0 ? hits[0] : null;
    }

    domEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (_lineSeedDrawing) return;  // drawing mode takes priority
        if (!_lineSeedLine || !_lineSeedLine.visible) return;
        if (document.getElementById('selSeedMode').value !== 'line') return;

        const hit = hitEndpoint(e);
        if (!hit) return;

        e.preventDefault();
        e.stopPropagation();

        const endpoint = hit.object.userData.lineSeedEndpoint;
        const hitPoint = hit.point.clone();
        const camDir = camera.getWorldDirection(new THREE.Vector3());
        dragPlane.setFromNormalAndCoplanarPoint(camDir, hitPoint);

        _lineSeedDrag = { endpoint, sphere: hit.object };
        controls.enabled = false;
    }, true);

    domEl.addEventListener('pointermove', (e) => {
        // Don't override crosshair when picking center
        if (_pickingCenter && !_lineSeedDrag) return;
        // Hover cursor for endpoints
        if (!_lineSeedDrag && _lineSeedLine && _lineSeedLine.visible && document.getElementById('selSeedMode').value === 'line') {
            const hit = hitEndpoint(e);
            if (hit) {
                domEl.style.cursor = 'grab';
                return;
            }
        }

        if (!_lineSeedDrag) return;

        e.preventDefault();
        e.stopPropagation();
        domEl.style.cursor = 'grabbing';

        getNDC(e);
        raycaster.setFromCamera(mouse, camera);
        if (!raycaster.ray.intersectPlane(dragPlane, intersection)) return;

        const ep = _lineSeedDrag.endpoint;
        const px = Math.round(intersection.x * 10) / 10;
        const py = Math.round(intersection.y * 10) / 10;
        const pz = Math.round(intersection.z * 10) / 10;

        // Update inputs
        if (ep === 'A') {
            document.getElementById('vLineAX').value = px;
            document.getElementById('vLineAY').value = py;
            document.getElementById('vLineAZ').value = pz;
        } else {
            document.getElementById('vLineBX').value = px;
            document.getElementById('vLineBY').value = py;
            document.getElementById('vLineBZ').value = pz;
        }

        // Live update the visual (move sphere + update line positions)
        _lineSeedDrag.sphere.position.set(intersection.x, intersection.y, intersection.z);
        // Update the line geometry
        const lineChild = _lineSeedLine.children.find(c => c.isLine);
        if (lineChild) {
            const pos = lineChild.geometry.attributes.position.array;
            if (ep === 'A') {
                pos[0] = intersection.x; pos[1] = intersection.y; pos[2] = intersection.z;
            } else {
                pos[3] = intersection.x; pos[4] = intersection.y; pos[5] = intersection.z;
            }
            lineChild.geometry.attributes.position.needsUpdate = true;
        }
    }, true);

    const endDrag = (e) => {
        if (!_lineSeedDrag) return;
        _lineSeedDrag = null;
        controls.enabled = true;
        domEl.style.cursor = '';
    };

    domEl.addEventListener('pointerup', endDrag, true);
    domEl.addEventListener('pointerleave', endDrag, true);
}

function removeStreamlines() {
    _streamAnimEnabled = false;
    _streamAnimChains = [];
    _streamAnimAllDone = false;
    _streamAnimHoldTimer = 0;
    _streamRawChains = [];
    _streamCmapInfo = {};
    if (streamGroup) {
        scene.remove(streamGroup);
        disposeGroup(streamGroup);
        streamGroup = null;
    }
}

function parseBinaryStreamlines(buffer) {
    const dv = new DataView(buffer);
    const headerLen = dv.getUint32(0, true);
    const headerStr = new TextDecoder().decode(new Uint8Array(buffer, 4, headerLen));
    const header = JSON.parse(headerStr);

    let offset = 4 + headerLen;

    // Points: n_points * 3 floats
    const ptBytes = header.n_points * 3 * 4;
    const points = new Float32Array(buffer.slice(offset, offset + ptBytes));
    offset += ptBytes;

    // Chain lengths: n_chains uint32s
    const chainLenBytes = header.n_chains * 4;
    const chainLengths = new Uint32Array(buffer.slice(offset, offset + chainLenBytes));
    offset += chainLenBytes;

    // Chain indices: n_indices uint32s (flat array of point indices per chain)
    const chainIdxBytes = header.n_indices * 4;
    const chainIndices = new Uint32Array(buffer.slice(offset, offset + chainIdxBytes));
    offset += chainIdxBytes;

    // Magnitudes: n_points floats (per-vertex for gradient coloring)
    const magBytes = header.n_points * 4;
    const magnitudes = new Float32Array(buffer.slice(offset, offset + magBytes));

    return { header, points, chainLengths, chainIndices, magnitudes };
}

async function applyStreamlines() {
    if (!selectedCase || _loading) return;

    if (!document.getElementById('chkStream').checked) {
        document.getElementById('chkStream').checked = true;
    }

    _loading = true;
    showLoading('Computing streamlines...');

    const cx = parseFloat(document.getElementById('sldStreamCX').value);
    const cy = parseFloat(document.getElementById('sldStreamCY').value);
    const cz = parseFloat(document.getElementById('sldStreamCZ').value);
    const sx = parseFloat(document.getElementById('vStreamSX').value);
    const sy = parseFloat(document.getElementById('vStreamSY').value);
    const sz = parseFloat(document.getElementById('vStreamSZ').value);
    const resolution = parseInt(document.getElementById('sldStreamRes').value);
    const integrator = document.getElementById('selIntegrator').value;
    const maxSteps = parseInt(document.getElementById('vMaxSteps').value) || 2000;
    const ts = document.getElementById('selTs').value;
    const field = document.getElementById('selField').value;

    try {
        const seedMode = document.getElementById('selSeedMode').value;
        const paramObj = {
            case: selectedCase.path, timestep: ts, field: field,
            cx, cy, cz, sx, sy, sz, resolution, integrator, max_steps: maxSteps,
            seed_mode: seedMode,
        };

        // Add line seed params if in line mode
        if (seedMode === 'line') {
            paramObj.line_ax = parseFloat(document.getElementById('vLineAX').value) || 0;
            paramObj.line_ay = parseFloat(document.getElementById('vLineAY').value) || 0;
            paramObj.line_az = parseFloat(document.getElementById('vLineAZ').value) || 0;
            paramObj.line_bx = parseFloat(document.getElementById('vLineBX').value) || 0;
            paramObj.line_by = parseFloat(document.getElementById('vLineBY').value) || 0;
            paramObj.line_bz = parseFloat(document.getElementById('vLineBZ').value) || 0;
            paramObj.line_seeds = parseInt(document.getElementById('vLineSeeds').value) || 20;
            // Update visual line
            updateLineSeedVisual();
        }

        const params = new URLSearchParams(paramObj);
        const resp = await fetch('/api/streamlines?' + params);
        if (!resp.ok) {
            const err = await resp.json().catch(() => ({}));
            console.error('Streamlines failed:', err.error || resp.status);
            _loading = false;
            hideLoading();
            return;
        }

        const buf = await resp.arrayBuffer();
        const data = parseBinaryStreamlines(buf);

        // Remove old streamlines
        removeStreamlines();

        // Build gradient-colored continuous polylines — smooth curves per chain
        const cmap = document.getElementById('selCmap').value;
        const vmin = parseFloat(document.getElementById('inpMin').value) || 0;
        const vmax = parseFloat(document.getElementById('inpMax').value) || 3;
        const rng = (vmax - vmin) || 1;

        streamGroup = new THREE.Group();
        _streamAnimChains = [];
        _streamAnimAllDone = false;
        _streamAnimHoldTimer = 0;
        const mat = new THREE.LineBasicMaterial({ vertexColors: true, linewidth: 1 });

        // ── Pass 1: read all raw chain data & compute dominant flow direction ──
        // Use normalized first-segment direction (= unit velocity at seed) so each
        // chain votes equally regardless of step size
        const rawChains = [];
        let idxOffset = 0;
        let domDx = 0, domDy = 0, domDz = 0; // dominant direction accumulator
        for (let c = 0; c < data.header.n_chains; c++) {
            const len = data.chainLengths[c];
            if (len < 3) { idxOffset += len; continue; }
            const pos = new Float32Array(len * 3);
            const mags = new Float32Array(len);
            for (let j = 0; j < len; j++) {
                const pi = data.chainIndices[idxOffset + j];
                pos[j*3]     = data.points[pi*3];
                pos[j*3 + 1] = data.points[pi*3 + 1];
                pos[j*3 + 2] = data.points[pi*3 + 2];
                mags[j] = data.magnitudes[pi];
            }
            // Normalize first-segment so every chain contributes equally
            let fdx = pos[3]   - pos[0];
            let fdy = pos[3+1] - pos[1];
            let fdz = pos[3+2] - pos[2];
            const fLen = Math.sqrt(fdx*fdx + fdy*fdy + fdz*fdz);
            if (fLen > 1e-9) { fdx /= fLen; fdy /= fLen; fdz /= fLen; }
            domDx += fdx;
            domDy += fdy;
            domDz += fdz;
            rawChains.push({ pos, mags, len });
            idxOffset += len;
        }

        // Safety: if dominant direction is too weak (chains nearly cancel out),
        // skip reversal entirely — use chains as-is
        const domMag = Math.sqrt(domDx*domDx + domDy*domDy + domDz*domDz);
        const canReverse = domMag > rawChains.length * 0.1; // >10% agreement needed

        // ── Pass 2: build each chain with ORIGINAL vertices (no subdivision) ──
        // Reverse chains that oppose dominant flow direction, store raw data for animation
        _streamRawChains = [];
        _streamCmapInfo = { cmap, vmin, vmax, rng };

        for (let c = 0; c < rawChains.length; c++) {
            const { pos: rawPos, mags: rawMags, len } = rawChains[c];

            // Check if chain's first-segment direction aligns with dominant flow
            let needsReverse = false;
            if (canReverse) {
                const dx = rawPos[3]   - rawPos[0];
                const dy = rawPos[3+1] - rawPos[1];
                const dz = rawPos[3+2] - rawPos[2];
                const dot = dx * domDx + dy * domDy + dz * domDz;
                needsReverse = dot < 0;
            }

            // Order vertices in flow direction
            const ordPos = new Float32Array(len * 3);
            const ordMags = new Float32Array(len);
            for (let j = 0; j < len; j++) {
                const src = needsReverse ? (len - 1 - j) : j;
                ordPos[j*3]     = rawPos[src*3];
                ordPos[j*3+1]  = rawPos[src*3+1];
                ordPos[j*3+2]  = rawPos[src*3+2];
                ordMags[j] = rawMags[src];
            }

            // Store raw ordered chain data for animation rebuild
            _streamRawChains.push({ ordPos, ordMags, len });

            // Build geometry with original vertices (no interpolation)
            const colors = new Float32Array(len * 3);
            for (let j = 0; j < len; j++) {
                const tv = Math.max(0, Math.min(1, (ordMags[j] - vmin) / rng));
                const [r, g, b] = sampleCmap(cmap, tv);
                colors[j*3] = r; colors[j*3+1] = g; colors[j*3+2] = b;
            }

            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(ordPos, 3));
            geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            const line = new THREE.Line(geom, mat);
            line.renderOrder = 5;
            streamGroup.add(line);
        }

        scene.add(streamGroup);

        // Update bounding box
        updateStreamBox();

        // Re-enable animation if checkbox is on
        if (document.getElementById('chkStreamAnim').checked) {
            enableStreamAnimation();
        }

        console.log(`Streamlines: ${data.header.n_points} pts, ${data.header.n_chains} chains (${rawChains.length} valid)`);

    } catch (e) {
        console.error('Streamlines error:', e);
    } finally {
        _loading = false;
        hideLoading();
    }
}

// ─── Streamline Animation ────────────────────────────────────────────────────
function updateStreamAnimation() {
    const now = performance.now() / 1000;
    const dt = Math.min(now - _streamAnimLastTime, 0.05); // cap at 50ms for smoothness
    _streamAnimLastTime = now;
    if (dt <= 0) return;

    // If all chains are done, hold then restart all together
    if (_streamAnimAllDone) {
        _streamAnimHoldTimer -= dt;
        if (_streamAnimHoldTimer <= 0) {
            // Restart all chains simultaneously
            _streamAnimAllDone = false;
            _streamAnimHoldTimer = 0;
            for (let i = 0; i < _streamAnimChains.length; i++) {
                _streamAnimChains[i].currentLen = 0;
                _streamAnimChains[i].done = false;
                if (streamGroup.children[i]) {
                    streamGroup.children[i].geometry.setDrawRange(0, 2);
                }
            }
            _streamAnimLastTime = performance.now() / 1000; // reset time base
        }
        return; // keep showing fully-drawn lines during hold
    }

    // Uniform advance amount: baseSpeed * dt * speed multiplier
    const advance = _streamAnimBaseSpeed * dt * _streamAnimSpeed;

    let allDone = true;

    for (let i = 0; i < streamGroup.children.length; i++) {
        const chain = _streamAnimChains[i];
        if (!chain || chain.vertCount < 2) continue;
        const line = streamGroup.children[i];

        // Already finished — keep fully drawn, wait for others
        if (chain.done) {
            line.geometry.setDrawRange(0, chain.vertCount);
            continue;
        }

        allDone = false;

        // Advance uniformly (same speed for all chains)
        chain.currentLen += advance;

        // Check if fully traced
        if (chain.currentLen >= chain.totalLen) {
            chain.currentLen = chain.totalLen;
            chain.done = true;
            line.geometry.setDrawRange(0, chain.vertCount);
            continue;
        }

        // Update draw range via binary search for new position
        let lo2 = 0, hi2 = chain.vertCount - 1;
        while (lo2 < hi2) {
            const mid = (lo2 + hi2 + 1) >> 1;
            if (chain.arcLengths[mid] <= chain.currentLen) lo2 = mid;
            else hi2 = mid - 1;
        }
        const drawCount = Math.max(2, lo2 + 1);
        line.geometry.setDrawRange(0, drawCount);
    }

    // Check if ALL chains are now done
    if (allDone && _streamAnimChains.length > 0) {
        _streamAnimAllDone = true;
        _streamAnimHoldTimer = 0.2; // hold for 0.2 second showing all lines before restart
    }
}

function enableStreamAnimation() {
    if (!streamGroup || streamGroup.children.length === 0 || _streamRawChains.length === 0) return;
    _streamAnimEnabled = true;
    _streamAnimAllDone = false;
    _streamAnimHoldTimer = 0;
    _streamAnimLastTime = performance.now() / 1000;

    const { cmap, vmin, rng } = _streamCmapInfo;
    const SUBDIV = 8;

    // Rebuild each chain geometry with Catmull-Rom subdivision for smooth animation
    _streamAnimChains = [];
    for (let c = 0; c < _streamRawChains.length; c++) {
        const { ordPos, ordMags, len } = _streamRawChains[c];
        const line = streamGroup.children[c];
        if (!line) continue;

        // Catmull-Rom subdivision
        const segments = len - 1;
        const totalPts = segments * SUBDIV + 1;
        const sPos = new Float32Array(totalPts * 3);
        const sMags = new Float32Array(totalPts);

        for (let seg = 0; seg < segments; seg++) {
            const i0 = Math.max(0, seg - 1);
            const i1 = seg;
            const i2 = seg + 1;
            const i3 = Math.min(len - 1, seg + 2);

            for (let sub = 0; sub < SUBDIV; sub++) {
                const t = sub / SUBDIV;
                const t2 = t * t;
                const t3 = t2 * t;
                const b0 = -0.5*t3 + t2 - 0.5*t;
                const b1 =  1.5*t3 - 2.5*t2 + 1;
                const b2 = -1.5*t3 + 2*t2 + 0.5*t;
                const b3 =  0.5*t3 - 0.5*t2;

                const idx = seg * SUBDIV + sub;
                for (let ax = 0; ax < 3; ax++) {
                    sPos[idx*3+ax] = b0*ordPos[i0*3+ax] + b1*ordPos[i1*3+ax] +
                                      b2*ordPos[i2*3+ax] + b3*ordPos[i3*3+ax];
                }
                sMags[idx] = Math.max(0, b0*ordMags[i0] + b1*ordMags[i1] + b2*ordMags[i2] + b3*ordMags[i3]);
            }
        }
        // Last point
        const lastIdx = totalPts - 1;
        sPos[lastIdx*3]   = ordPos[(len-1)*3];
        sPos[lastIdx*3+1] = ordPos[(len-1)*3+1];
        sPos[lastIdx*3+2] = ordPos[(len-1)*3+2];
        sMags[lastIdx] = ordMags[len-1];

        // Colors and arc lengths
        const sColors = new Float32Array(totalPts * 3);
        const sArcLen = new Float32Array(totalPts);
        sArcLen[0] = 0;
        for (let j = 0; j < totalPts; j++) {
            const tv = Math.max(0, Math.min(1, (sMags[j] - vmin) / rng));
            const [r, g, b] = sampleCmap(cmap, tv);
            sColors[j*3] = r; sColors[j*3+1] = g; sColors[j*3+2] = b;
            if (j > 0) {
                const adx = sPos[j*3]   - sPos[(j-1)*3];
                const ady = sPos[j*3+1] - sPos[(j-1)*3+1];
                const adz = sPos[j*3+2] - sPos[(j-1)*3+2];
                sArcLen[j] = sArcLen[j-1] + Math.sqrt(adx*adx + ady*ady + adz*adz);
            }
        }

        // Swap geometry to subdivided version
        line.geometry.dispose();
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(sColors, 3));
        line.geometry = geom;

        _streamAnimChains.push({
            arcLengths: sArcLen,
            magnitudes: sMags,
            totalLen: sArcLen[totalPts - 1] || 1,
            currentLen: 0,
            vertCount: totalPts,
            done: false,
        });

        // Start hidden
        geom.setDrawRange(0, 2);
    }

    // Compute uniform base speed: average chain length / 3s at speed=1
    let totalArcLen = 0, count = 0;
    for (const ch of _streamAnimChains) {
        if (ch.totalLen > 0) { totalArcLen += ch.totalLen; count++; }
    }
    _streamAnimBaseSpeed = count > 0 ? (totalArcLen / count) / 3.0 : 100;

    console.log(`Animation enabled: ${_streamAnimChains.length} chains subdivided ×${SUBDIV}`);
}

function disableStreamAnimation() {
    _streamAnimEnabled = false;
    _streamAnimAllDone = false;
    _streamAnimHoldTimer = 0;
    _streamAnimChains = [];

    // Restore original (non-subdivided) geometry
    if (streamGroup && _streamRawChains.length > 0) {
        const { cmap, vmin, rng } = _streamCmapInfo;
        for (let c = 0; c < _streamRawChains.length; c++) {
            const { ordPos, ordMags, len } = _streamRawChains[c];
            const line = streamGroup.children[c];
            if (!line) continue;

            const colors = new Float32Array(len * 3);
            for (let j = 0; j < len; j++) {
                const tv = Math.max(0, Math.min(1, (ordMags[j] - vmin) / rng));
                const [r, g, b] = sampleCmap(cmap, tv);
                colors[j*3] = r; colors[j*3+1] = g; colors[j*3+2] = b;
            }

            line.geometry.dispose();
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(ordPos, 3));
            geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            line.geometry = geom;
        }
    }
    console.log('Animation disabled: restored original geometry');
}

// ─── Export PNG ──────────────────────────────────────────────────────────────
function updateExportResLabel() {
    const vp = document.getElementById('viewport3d');
    const scale = parseInt(document.getElementById('selExportScale').value) || 2;
    const w = vp.clientWidth * scale;
    const h = vp.clientHeight * scale;
    document.getElementById('exportResLabel').textContent = `Resolution: ${w} × ${h} px`;
}

function exportViewportPNG() {
    const scale = parseInt(document.getElementById('selExportScale').value) || 2;
    const vp = document.getElementById('viewport3d');
    const origW = vp.clientWidth;
    const origH = vp.clientHeight;
    const expW = origW * scale;
    const expH = origH * scale;

    showLoading('Exporting PNG...');

    // Store original renderer size & pixel ratio
    const origPixelRatio = renderer.getPixelRatio();
    const origSize = new THREE.Vector2();
    renderer.getSize(origSize);

    // Resize renderer to export resolution
    renderer.setPixelRatio(1);
    renderer.setSize(expW, expH, false);
    camera.aspect = expW / expH;
    camera.updateProjectionMatrix();

    // Render one frame at high resolution
    renderer.render(scene, camera);

    // Grab the canvas as a data URL
    const dataURL = renderer.domElement.toDataURL('image/png');

    // Restore original renderer size
    renderer.setPixelRatio(origPixelRatio);
    renderer.setSize(origSize.x, origSize.y, false);
    camera.aspect = origSize.x / origSize.y;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);

    // Composite: draw 3D render, then overlay colorbar & stats bar
    const img = new Image();
    img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = expW;
        canvas.height = expH;
        const ctx = canvas.getContext('2d');

        // Draw the 3D viewport
        ctx.drawImage(img, 0, 0, expW, expH);

        // Draw colorbar if visible
        const colorbar = document.getElementById('colorbar');
        if (colorbar && colorbar.style.display !== 'none') {
            drawColorbarOnCanvas(ctx, expW, expH, scale);
        }

        // Draw stats bar at bottom
        drawStatsBarOnCanvas(ctx, expW, expH, scale);

        // Download
        const link = document.createElement('a');
        const ts = selectedCase ? selectedCase.path.split(/[\\/]/).pop() : 'viewport';
        const field = document.getElementById('selField').value || 'field';
        link.download = `${ts}_${field}_${expW}x${expH}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        hideLoading();
    };
    img.src = dataURL;
}

function drawColorbarOnCanvas(ctx, W, H, scale) {
    const cbW = 30 * scale;
    const cbH = 280 * scale;
    const margin = 16 * scale;
    const x0 = W - cbW - margin - 60 * scale;
    const y0 = margin;

    // Draw colorbar gradient
    const cmap = document.getElementById('selCmap').value;
    for (let y = 0; y < cbH; y++) {
        const t = 1 - y / cbH;
        const [r, g, b] = sampleCmap(cmap, t);
        ctx.fillStyle = `rgb(${r*255|0},${g*255|0},${b*255|0})`;
        ctx.fillRect(x0, y0 + y, cbW, 1);
    }

    // Border
    ctx.strokeStyle = '#666';
    ctx.lineWidth = scale;
    ctx.strokeRect(x0, y0, cbW, cbH);

    // Labels
    const vmin = parseFloat(document.getElementById('inpMin').value) || 0;
    const vmax = parseFloat(document.getElementById('inpMax').value) || 3;
    const vmid = ((vmin + vmax) / 2).toFixed(2);
    const fontSize = 11 * scale;
    ctx.font = `600 ${fontSize}px Inter, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const lx = x0 + cbW + 6 * scale;
    ctx.fillText(vmax.toFixed(2), lx, y0 + 4 * scale);
    ctx.fillText(vmid, lx, y0 + cbH / 2);
    ctx.fillText(vmin.toFixed(2), lx, y0 + cbH - 4 * scale);

    // Title
    const title = document.getElementById('cbTitle').textContent || 'Field';
    ctx.font = `500 ${10 * scale}px Inter, sans-serif`;
    ctx.fillStyle = '#cccccc';
    ctx.textAlign = 'center';
    ctx.fillText(title, x0 + cbW / 2 + 30 * scale, y0 + cbH + 14 * scale);
}

function drawStatsBarOnCanvas(ctx, W, H, scale) {
    const barH = 22 * scale;
    const y = H - barH;

    // Background
    ctx.fillStyle = 'rgba(30, 32, 38, 0.85)';
    ctx.fillRect(0, y, W, barH);

    // Text
    const fontSize = 10 * scale;
    ctx.font = `400 ${fontSize}px Inter, sans-serif`;
    ctx.fillStyle = '#cccccc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const parts = [];
    const sMin = document.getElementById('sMin').textContent;
    const sMax = document.getElementById('sMax').textContent;
    const sMean = document.getElementById('sMean').textContent;
    const sStd = document.getElementById('sStd').textContent;
    const sVerts = document.getElementById('sVerts').textContent;
    const sTris = document.getElementById('sTris').textContent;
    if (sMin !== '--') parts.push(`Min: ${sMin}`);
    if (sMax !== '--') parts.push(`Max: ${sMax}`);
    if (sMean !== '--') parts.push(`Mean: ${sMean}`);
    if (sStd !== '--') parts.push(`Std: ${sStd}`);
    if (sVerts !== '--') parts.push(`Vertices: ${sVerts}`);
    if (sTris !== '--') parts.push(`Triangles: ${sTris}`);

    const text = parts.join('    ');
    ctx.fillText(text, 12 * scale, y + barH / 2);
}

// ─── Walkthrough (First-Person) ─────────────────────────────────────────────

function initWalkthrough() {
    const chk = document.getElementById('chkWalk');
    const domEl = renderer.domElement;
    _walkRaycaster = new THREE.Raycaster();

    chk.addEventListener('change', () => {
        if (chk.checked) {
            enableWalkthrough();
        } else {
            disableWalkthrough();
        }
    });

    // Right-click drag for mouse look (no pointer lock)
    domEl.addEventListener('pointerdown', (e) => {
        if (!_walkEnabled) return;
        if (e.button === 2) {  // RMB
            _walkRMB = true;
            _walkLastMouseX = e.clientX;
            _walkLastMouseY = e.clientY;
            e.preventDefault();
            e.stopPropagation();
            domEl.style.cursor = 'crosshair';
        }
    }, true);

    domEl.addEventListener('pointermove', (e) => {
        if (!_walkEnabled || !_walkRMB) return;
        const sensitivity = 0.003;
        const dx = e.clientX - _walkLastMouseX;
        const dy = e.clientY - _walkLastMouseY;
        _walkLastMouseX = e.clientX;
        _walkLastMouseY = e.clientY;

        _walkYaw -= dx * sensitivity;
        _walkPitch -= dy * sensitivity;
        // Clamp pitch to ±85 degrees
        _walkPitch = Math.max(-Math.PI * 85 / 180, Math.min(Math.PI * 85 / 180, _walkPitch));

        e.preventDefault();
        e.stopPropagation();
    }, true);

    const endLook = (e) => {
        if (!_walkEnabled || !_walkRMB) return;
        if (e.button === 2) {
            _walkRMB = false;
            domEl.style.cursor = '';
            e.preventDefault();
            e.stopPropagation();
        }
    };
    domEl.addEventListener('pointerup', endLook, true);
    domEl.addEventListener('pointerleave', (e) => {
        if (_walkRMB) { _walkRMB = false; domEl.style.cursor = ''; }
    }, true);

    // Prevent context menu when right-clicking in walk mode
    domEl.addEventListener('contextmenu', (e) => {
        if (_walkEnabled) e.preventDefault();
    });

    // WASD key handlers
    document.addEventListener('keydown', (e) => {
        if (!_walkEnabled) return;
        // Don't capture keys when typing in inputs
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
        const key = e.key.toLowerCase();
        if (key === 'w') _walkKeys.w = true;
        if (key === 'a') _walkKeys.a = true;
        if (key === 's') _walkKeys.s = true;
        if (key === 'd') _walkKeys.d = true;
        if (key === 'shift' || e.shiftKey) _walkKeys.shift = true;
        if (['w','a','s','d'].includes(key)) e.preventDefault();
    });

    document.addEventListener('keyup', (e) => {
        if (!_walkEnabled) return;
        const key = e.key.toLowerCase();
        if (key === 'w') _walkKeys.w = false;
        if (key === 'a') _walkKeys.a = false;
        if (key === 's') _walkKeys.s = false;
        if (key === 'd') _walkKeys.d = false;
        if (key === 'shift' || !e.shiftKey) _walkKeys.shift = false;
    });
}

/** Raycast downward from a position to find the surface Z below */
function getGroundZ(x, y, currentZ) {
    // Cast ray downward from high above the position
    const origin = new THREE.Vector3(x, y, currentZ + 5000);
    const direction = new THREE.Vector3(0, 0, -1);
    _walkRaycaster.set(origin, direction);

    // Collect all meshes in scene to test against (slices, STL, etc.)
    const meshes = [];
    scene.traverse((obj) => {
        if (obj.isMesh && obj.visible && obj !== streamBoxMesh) {
            meshes.push(obj);
        }
    });

    if (meshes.length === 0) return 0;

    const hits = _walkRaycaster.intersectObjects(meshes, false);
    if (hits.length > 0) {
        // Find the highest surface that is below the camera's current approximate position
        // (i.e., the one you'd be standing on)
        for (let i = 0; i < hits.length; i++) {
            if (hits[i].point.z <= currentZ + 1) {
                return hits[i].point.z;
            }
        }
        // If all hits are above, use the lowest one
        return hits[hits.length - 1].point.z;
    }
    return _walkGroundZ;  // keep previous ground Z if no hit
}

function enableWalkthrough() {
    _walkEnabled = true;
    _walkLastTime = performance.now();
    _walkRMB = false;

    // Disable orbit controls
    controls.enabled = false;

    // Compute initial yaw/pitch from current camera direction
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    _walkYaw = Math.atan2(dir.y, dir.x);
    _walkPitch = Math.asin(Math.max(-1, Math.min(1, dir.z)));

    // Find ground below current camera position
    const eyeH = parseFloat(document.getElementById('vWalkHeight').value) || 1.5;
    _walkGroundZ = getGroundZ(camera.position.x, camera.position.y, camera.position.z);
    camera.position.z = _walkGroundZ + eyeH;

    // Switch camera up to Z-up and set a narrow near plane for human scale
    camera.up.set(0, 0, 1);
    camera.near = 0.1;
    camera.updateProjectionMatrix();

    // Show hint
    document.getElementById('walkHint').style.display = 'block';
}

function disableWalkthrough() {
    _walkEnabled = false;
    _walkRMB = false;
    _walkKeys = { w: false, a: false, s: false, d: false, shift: false };

    // Re-enable orbit controls
    controls.enabled = true;

    // Point controls target to where camera is looking
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    controls.target.copy(camera.position).addScaledVector(dir, domainSize * 0.5);
    controls.update();

    // Hide hint
    document.getElementById('walkHint').style.display = 'none';

    // Uncheck
    document.getElementById('chkWalk').checked = false;
    renderer.domElement.style.cursor = '';
    // Update top-bar button state
    document.getElementById('btnWalkDrop').classList.remove('tb-active');
    document.getElementById('lblWalkToggle').textContent = 'Enable Walkthrough';
}

function updateWalkthrough() {
    const now = performance.now();
    const dt = Math.min((now - _walkLastTime) / 1000, 0.1);  // cap at 100ms
    _walkLastTime = now;

    const speed = parseFloat(document.getElementById('vWalkSpeed').value) || 5;
    const moveSpeed = _walkKeys.shift ? speed * 3 : speed;
    const eyeH = parseFloat(document.getElementById('vWalkHeight').value) || 1.5;

    // Forward direction (horizontal only, along yaw)
    const fwdX = Math.cos(_walkYaw);
    const fwdY = Math.sin(_walkYaw);

    // Right direction (perpendicular to forward, horizontal)
    const rightX = Math.cos(_walkYaw - Math.PI / 2);
    const rightY = Math.sin(_walkYaw - Math.PI / 2);

    // Compute movement
    let dx = 0, dy = 0;
    if (_walkKeys.w) { dx += fwdX; dy += fwdY; }
    if (_walkKeys.s) { dx -= fwdX; dy -= fwdY; }
    if (_walkKeys.d) { dx += rightX; dy += rightY; }
    if (_walkKeys.a) { dx -= rightX; dy -= rightY; }

    // Normalize diagonal movement
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 0) {
        dx = (dx / len) * moveSpeed * dt;
        dy = (dy / len) * moveSpeed * dt;
    }

    // Update horizontal position
    camera.position.x += dx;
    camera.position.y += dy;

    // Raycast downward to find ground/surface below camera
    const groundZ = getGroundZ(camera.position.x, camera.position.y, camera.position.z);
    // Smooth transition to new ground height (lerp to avoid jarring jumps)
    _walkGroundZ += (groundZ - _walkGroundZ) * Math.min(1, dt * 8);
    camera.position.z = _walkGroundZ + eyeH;

    // Update camera look direction from yaw + pitch
    const lookX = Math.cos(_walkPitch) * Math.cos(_walkYaw);
    const lookY = Math.cos(_walkPitch) * Math.sin(_walkYaw);
    const lookZ = Math.sin(_walkPitch);

    const target = new THREE.Vector3(
        camera.position.x + lookX,
        camera.position.y + lookY,
        camera.position.z + lookZ
    );
    camera.lookAt(target);
}

// ─── North Arrow ─────────────────────────────────────────────────────────────
function updateNorthArrow() {
    const svg = document.querySelector('#northArrow svg');
    if (!svg || !camera) return;
    // Project north direction onto screen to get rotation angle
    // Camera look direction projected to XY plane
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    // We want the angle of the camera's "up-projected-north" in screen space
    // Use camera matrix to project north direction to 2D
    const north3 = _northDirection.clone();
    const camRight = new THREE.Vector3();
    const camUp = new THREE.Vector3();
    camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
    // Project north onto camera's right and up axes
    const screenX = north3.dot(camRight);
    const screenY = north3.dot(camUp);
    // atan2(x,y) gives angle from +Y axis; CSS rotate positive = clockwise
    // When north projects to the right on screen (screenX > 0), needle should
    // tilt clockwise (positive angle). atan2(screenX, screenY) gives this directly.
    const angle = Math.atan2(screenX, screenY) * (180 / Math.PI);
    svg.style.transform = `rotate(${angle}deg)`;
}

// ─── Scale Bar ───────────────────────────────────────────────────────────────
let _lastScaleBarUpdate = 0;
function updateScaleBar() {
    const now = performance.now();
    if (now - _lastScaleBarUpdate < 250) return; // throttle to 4 fps
    _lastScaleBarUpdate = now;

    const container = document.getElementById('viewport3d');
    if (!container || !camera) return;

    // Compute world units per pixel at the camera target distance
    const dist = camera.position.distanceTo(controls.target);
    const vFov = camera.fov * Math.PI / 180;
    const worldHeightAtTarget = 2 * dist * Math.tan(vFov / 2);
    const pixelHeight = container.clientHeight;
    const worldPerPixel = worldHeightAtTarget / pixelHeight;

    // Desired bar width in pixels: 80-150px
    const targetPixels = 100;
    const rawWorldWidth = worldPerPixel * targetPixels;

    // Round to a nice number
    const niceValues = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
    let niceWorld = niceValues[0];
    for (const nv of niceValues) {
        if (nv <= rawWorldWidth * 1.5) niceWorld = nv;
        else break;
    }

    const barPixels = niceWorld / worldPerPixel;
    const barEl = document.getElementById('scaleBarLine');
    const labelEl = document.getElementById('scaleBarLabel');
    if (barEl && labelEl) {
        barEl.style.width = Math.round(barPixels) + 'px';
        labelEl.textContent = niceWorld >= 1 ? niceWorld + ' m' : (niceWorld * 100).toFixed(0) + ' cm';
    }
}

// ─── Threshold Filter ────────────────────────────────────────────────────────
function applyThreshold() {
    const enabled = document.getElementById('chkThreshold').checked;
    _thresholdEnabled = enabled;

    const mode = document.getElementById('selThresholdMode').value;
    const tMin = parseFloat(document.getElementById('inpThreshMin').value);
    const tMax = parseFloat(document.getElementById('inpThreshMax').value);
    const outsideOpacity = parseFloat(document.getElementById('sldThreshOp').value);

    Object.entries(sliceData).forEach(([key, data]) => {
        if (!data.magnitudes || !sliceMeshes[key]) return;
        const mesh = sliceMeshes[key];
        const mags = data.magnitudes;
        const n = mags.length;

        if (!enabled) {
            // Restore full opacity
            const colorAttr = mesh.geometry.getAttribute('color');
            if (colorAttr) {
                const cmap = document.getElementById('selCmap').value;
                const vmin = parseFloat(document.getElementById('inpMin').value);
                const vmax = parseFloat(document.getElementById('inpMax').value);
                const newColors = recolorMagnitudes(mags, vmin, vmax, cmap);
                colorAttr.array.set(newColors);
                colorAttr.needsUpdate = true;
            }
            mesh.material.transparent = mesh.material.opacity < 1;
            return;
        }

        // Get current colormap colors
        const cmap = document.getElementById('selCmap').value;
        const vmin = parseFloat(document.getElementById('inpMin').value);
        const vmax = parseFloat(document.getElementById('inpMax').value);
        const baseColors = recolorMagnitudes(mags, vmin, vmax, cmap);

        // Apply threshold by dimming outside-threshold vertices
        const colors = new Float32Array(baseColors.length);
        for (let i = 0; i < n; i++) {
            const v = mags[i];
            let inside = false;
            if (mode === 'above') inside = v >= tMin;
            else if (mode === 'below') inside = v <= tMax;
            else inside = v >= tMin && v <= tMax; // between

            if (inside) {
                colors[i*3] = baseColors[i*3];
                colors[i*3+1] = baseColors[i*3+1];
                colors[i*3+2] = baseColors[i*3+2];
            } else {
                // Dim out-of-range: blend toward grey
                const grey = 0.35;
                const a = outsideOpacity;
                colors[i*3] = baseColors[i*3] * a + grey * (1 - a);
                colors[i*3+1] = baseColors[i*3+1] * a + grey * (1 - a);
                colors[i*3+2] = baseColors[i*3+2] * a + grey * (1 - a);
            }
        }

        const colorAttr = mesh.geometry.getAttribute('color');
        colorAttr.array.set(colors);
        colorAttr.needsUpdate = true;
    });
}

// ─── Probe / Point Query ─────────────────────────────────────────────────────
function startProbe() {
    _probing = true;
    renderer.domElement.style.cursor = 'crosshair';
    document.getElementById('btnProbe').innerHTML = '<span class="material-icons">gps_fixed</span> Click on surface...';
}

function handleProbeClick(e) {
    if (!_probing) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const rc = new THREE.Raycaster();
    rc.setFromCamera(mouse, camera);

    // Only intersect slice meshes
    const targets = [];
    Object.values(sliceMeshes).forEach(m => { if (m && m.visible) targets.push(m); });
    if (sectionSliceMesh && sectionSliceMesh.visible) targets.push(sectionSliceMesh);

    const hits = rc.intersectObjects(targets, false);
    if (hits.length === 0) return;

    const pt = hits[0].point;
    _probing = false;
    renderer.domElement.style.cursor = '';
    document.getElementById('btnProbe').innerHTML = '<span class="material-icons">gps_fixed</span> Probe Point';

    // Querying indicator (sidebar only)

    // Call server for interpolated value
    if (!selectedCase) return;
    const params = new URLSearchParams({
        case: selectedCase.path,
        timestep: document.getElementById('selTs').value,
        field: document.getElementById('selField').value,
        x: pt.x.toFixed(3),
        y: pt.y.toFixed(3),
        z: pt.z.toFixed(3),
    });

    fetch('/api/probe?' + params)
        .then(r => r.json())
        .then(data => {
            if (data.error) { console.warn('Probe error:', data.error); return; }

            const speed = data.mag_U.toFixed(2);
            const vel = `(${data.U[0].toFixed(2)}, ${data.U[1].toFixed(2)}, ${data.U[2].toFixed(2)})`;

            // Show in sidebar
            document.getElementById('probeResult').style.display = 'block';
            document.getElementById('probePos').textContent = `(${data.x.toFixed(1)}, ${data.y.toFixed(1)}, ${data.z.toFixed(1)})`;
            document.getElementById('probeSpeed').textContent = speed + ' m/s';
            document.getElementById('probeVel').textContent = vel;

            // Pin marker if checkbox is on
            if (document.getElementById('chkProbePin').checked) {
                addProbeMarker(pt, speed);
            }
        })
        .catch(err => {
            console.warn('Probe fetch failed:', err.message);
        });
}

function addProbeMarker(pt, label) {
    // Sphere marker (unit geometry, scaled each frame)
    const geo = new THREE.SphereGeometry(1, 12, 12);
    const mat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, transparent: true, opacity: 0.9 });
    const marker = new THREE.Mesh(geo, mat);
    marker.position.copy(pt);
    marker.renderOrder = 9999;
    marker.userData._isProbePin = true;
    marker.userData._worldPos = pt.clone();
    scene.add(marker);

    // Text sprite for the label (high-res canvas for crisp text)
    const canvas = document.createElement('canvas');
    const text = label + ' m/s';
    const fontSize = 48;
    canvas.height = 96;
    const tmpCtx = canvas.getContext('2d');
    tmpCtx.font = `bold ${fontSize}px Inter, sans-serif`;
    const tw = tmpCtx.measureText(text).width;
    canvas.width = Math.ceil(tw + 24);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(26,29,36,0.85)';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 10);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${fontSize}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.copy(pt);
    sprite.renderOrder = 10000;
    sprite.userData._isProbeLabel = true;
    sprite.userData._worldPos = pt.clone();
    sprite.userData._aspect = canvas.width / canvas.height;
    scene.add(sprite);

    _probeMarkers.push(marker, sprite);

    // Initial scale
    updateProbeMarkerScales();
}

// Keep probe pins + labels at constant screen size regardless of zoom
function updateProbeMarkerScales() {
    if (!camera || _probeMarkers.length === 0) return;
    for (const obj of _probeMarkers) {
        if (!obj.userData._worldPos) continue;
        const dist = camera.position.distanceTo(obj.userData._worldPos);
        const s = Math.max(0.8, dist * 0.008);
        if (obj.userData._isProbePin) {
            const ps = s * 0.4;
            obj.scale.set(ps, ps, ps);
        } else if (obj.userData._isProbeLabel) {
            const aspect = obj.userData._aspect || 4;
            const labelH = s * 3;
            obj.scale.set(labelH * aspect, labelH, 1);
            // Offset label above the pin
            obj.position.copy(obj.userData._worldPos);
            obj.position.z += s * 2.5;
        }
    }
}

function clearProbeMarkers() {
    _probeMarkers.forEach(m => {
        scene.remove(m);
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
            if (m.material.map) m.material.map.dispose();
            m.material.dispose();
        }
    });
    _probeMarkers = [];
}

// ─── Pedestrian Wind Comfort (Lawson LDDC) ───────────────────────────────────
const LAWSON_THRESHOLDS = [
    { max: 2.5,  color: [0.102, 0.588, 0.255], label: 'Sitting long' },
    { max: 4.0,  color: [0.651, 0.851, 0.416], label: 'Sitting short' },
    { max: 6.0,  color: [1.000, 1.000, 0.749], label: 'Standing' },
    { max: 8.0,  color: [0.992, 0.682, 0.380], label: 'Walking leisure' },
    { max: 10.0, color: [0.957, 0.427, 0.263], label: 'Walking fast' },
    { max: 15.0, color: [0.843, 0.188, 0.153], label: 'Uncomfortable' },
    { max: Infinity, color: [0.404, 0.000, 0.122], label: 'Dangerous' },
];

function applyComfortMap(enabled) {
    _comfortEnabled = enabled;
    // Show/hide Lawson legend in viewport (bottom-right)
    document.getElementById('comfortLegend').style.display = enabled ? 'block' : 'none';
    // Hide/show normal colorbar (top-right) — mutually exclusive
    document.getElementById('colorbar').style.display = enabled ? 'none' : '';

    Object.entries(sliceData).forEach(([key, data]) => {
        if (!data.magnitudes || !sliceMeshes[key]) return;
        const mesh = sliceMeshes[key];
        const mags = data.magnitudes;
        const n = mags.length;

        if (!enabled) {
            // Restore original colormap colors
            const cmap = document.getElementById('selCmap').value;
            const vmin = parseFloat(document.getElementById('inpMin').value);
            const vmax = parseFloat(document.getElementById('inpMax').value);
            const origColors = recolorMagnitudes(mags, vmin, vmax, cmap);
            const colorAttr = mesh.geometry.getAttribute('color');
            colorAttr.array.set(origColors);
            colorAttr.needsUpdate = true;
            return;
        }

        // Categorical recoloring using Lawson thresholds
        const colors = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            const v = mags[i];
            let col = LAWSON_THRESHOLDS[LAWSON_THRESHOLDS.length - 1].color;
            for (const t of LAWSON_THRESHOLDS) {
                if (v < t.max) { col = t.color; break; }
            }
            colors[i*3] = col[0];
            colors[i*3+1] = col[1];
            colors[i*3+2] = col[2];
        }

        const colorAttr = mesh.geometry.getAttribute('color');
        colorAttr.array.set(colors);
        colorAttr.needsUpdate = true;
    });

    // Also apply to section slice if present
    if (sectionSliceMesh && enabled) {
        // Section uses its own data — we handle via the same sliceData dict
    }
}

// ─── Area Comfort Statistics ─────────────────────────────────────────────────

function startAreaDraw() {
    // Cancel other drawing modes
    _probing = false;
    _linePlotDrawing = false;
    renderer.domElement.style.cursor = 'crosshair';

    // Clear previous polygon
    clearAreaPolygonVisual();
    _areaPolygonPts = [];
    _areaDrawing = true;

    document.getElementById('btnAreaDraw').innerHTML = '<span class="material-icons">pentagon</span> Drawing...';
    document.getElementById('areaDrawHint').style.display = 'block';
    document.getElementById('areaDrawHint').textContent = 'Click on the slice to add polygon vertices. Double-click or press "Close & Compute" to finish.';
    document.getElementById('areaDrawActions').style.display = 'block';
    document.getElementById('btnAreaUpdate').style.display = 'none';
    document.getElementById('areaStatsPanel').style.display = 'none';
}

function cancelAreaDraw() {
    _areaDrawing = false;
    renderer.domElement.style.cursor = '';
    clearAreaPolygonVisual();
    _areaPolygonPts = [];
    document.getElementById('btnAreaDraw').innerHTML = '<span class="material-icons">pentagon</span> Draw Zone';
    document.getElementById('areaDrawHint').style.display = 'none';
    document.getElementById('areaDrawActions').style.display = 'none';
    document.getElementById('btnAreaUpdate').style.display = 'none';
}

function clearAreaPolygonVisual() {
    if (_areaPolygonGroup) {
        scene.remove(_areaPolygonGroup);
        disposeGroup(_areaPolygonGroup);
        _areaPolygonGroup = null;
    }
    if (_areaClosingLine) {
        scene.remove(_areaClosingLine);
        _areaClosingLine.geometry.dispose();
        _areaClosingLine.material.dispose();
        _areaClosingLine = null;
    }
}

function handleAreaClick(e) {
    if (!_areaDrawing) return;

    const rect = renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(mouse, camera);

    const targets = Object.values(sliceMeshes).filter(m => m && m.visible);
    const hits = ray.intersectObjects(targets);
    if (hits.length === 0) return;

    e.preventDefault();
    e.stopPropagation();

    const pt = hits[0].point.clone();
    _areaPolygonPts.push(pt);
    updateAreaPolygonVisual();

    document.getElementById('areaDrawHint').textContent =
        _areaPolygonPts.length + ' point' + (_areaPolygonPts.length > 1 ? 's' : '') +
        ' — ' + (_areaPolygonPts.length >= 3 ? 'double-click or "Close & Compute" to finish' : 'add more points');
}

function undoAreaPoint() {
    if (_areaPolygonPts.length > 0) {
        _areaPolygonPts.pop();
        updateAreaPolygonVisual();
        document.getElementById('areaDrawHint').textContent =
            _areaPolygonPts.length + ' point' + (_areaPolygonPts.length !== 1 ? 's' : '') + ' placed';
    }
}

function updateAreaPolygonVisual() {
    clearAreaPolygonVisual();
    if (_areaPolygonPts.length === 0) return;

    _areaPolygonGroup = new THREE.Group();
    _areaPolygonGroup.renderOrder = 10;

    // Vertex markers
    const dotGeo = new THREE.SphereGeometry(1.5, 8, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false });
    for (const p of _areaPolygonPts) {
        const dot = new THREE.Mesh(dotGeo, dotMat);
        dot.position.copy(p);
        dot.position.z += 0.3;
        _areaPolygonGroup.add(dot);
    }

    // Edge lines
    if (_areaPolygonPts.length >= 2) {
        const lineVerts = [];
        for (const p of _areaPolygonPts) lineVerts.push(p.x, p.y, p.z + 0.3);
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
        const lineMat = new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: false, linewidth: 2 });
        _areaPolygonGroup.add(new THREE.Line(lineGeo, lineMat));
    }

    // Dashed closing line (last → first) preview
    if (_areaPolygonPts.length >= 3) {
        const first = _areaPolygonPts[0];
        const last = _areaPolygonPts[_areaPolygonPts.length - 1];
        const cGeo = new THREE.BufferGeometry();
        cGeo.setAttribute('position', new THREE.Float32BufferAttribute([
            last.x, last.y, last.z + 0.3, first.x, first.y, first.z + 0.3
        ], 3));
        const cMat = new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 3, gapSize: 2, depthTest: false });
        const cLine = new THREE.Line(cGeo, cMat);
        cLine.computeLineDistances();
        _areaClosingLine = cLine;
        scene.add(_areaClosingLine);
    }

    scene.add(_areaPolygonGroup);
}

function closeAreaPolygon() {
    if (_areaPolygonPts.length < 3) return;
    _areaDrawing = false;
    renderer.domElement.style.cursor = '';

    document.getElementById('btnAreaDraw').innerHTML = '<span class="material-icons">pentagon</span> Draw Zone';
    document.getElementById('areaDrawHint').style.display = 'none';
    document.getElementById('areaDrawActions').style.display = 'none';
    document.getElementById('btnAreaUpdate').style.display = 'block';

    // Draw closed polygon with fill
    clearAreaPolygonVisual();
    _areaPolygonGroup = new THREE.Group();
    _areaPolygonGroup.renderOrder = 10;

    const z = _areaPolygonPts[0].z + 0.3;

    // Closed outline
    const loopVerts = [];
    for (const p of _areaPolygonPts) loopVerts.push(p.x, p.y, z);
    loopVerts.push(_areaPolygonPts[0].x, _areaPolygonPts[0].y, z);
    const loopGeo = new THREE.BufferGeometry();
    loopGeo.setAttribute('position', new THREE.Float32BufferAttribute(loopVerts, 3));
    const loopMat = new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: false, linewidth: 2 });
    _areaPolygonGroup.add(new THREE.Line(loopGeo, loopMat));

    // Semi-transparent fill
    const shape = new THREE.Shape();
    shape.moveTo(_areaPolygonPts[0].x, _areaPolygonPts[0].y);
    for (let i = 1; i < _areaPolygonPts.length; i++) {
        shape.lineTo(_areaPolygonPts[i].x, _areaPolygonPts[i].y);
    }
    shape.closePath();
    const fillGeo = new THREE.ShapeGeometry(shape);
    fillGeo.translate(0, 0, z);
    const fillMat = new THREE.MeshBasicMaterial({
        color: 0x2563eb, opacity: 0.12, transparent: true,
        depthTest: false, side: THREE.DoubleSide
    });
    _areaPolygonGroup.add(new THREE.Mesh(fillGeo, fillMat));

    // Vertex dots
    const dotGeo = new THREE.SphereGeometry(1.5, 8, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false });
    for (const p of _areaPolygonPts) {
        const dot = new THREE.Mesh(dotGeo, dotMat);
        dot.position.set(p.x, p.y, z);
        _areaPolygonGroup.add(dot);
    }

    scene.add(_areaPolygonGroup);

    // Compute stats
    computeAreaStats();
}

function pointInPolygon2D(px, py, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const xi = polygon[i].x, yi = polygon[i].y;
        const xj = polygon[j].x, yj = polygon[j].y;
        if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}

function computeAreaStats() {
    // Build 2D polygon from picked points
    const poly2D = _areaPolygonPts.map(p => ({ x: p.x, y: p.y }));

    // Collect data from all visible XY slices
    let insideMags = [];
    let insideAreas = [];  // parallel: area contribution per inside vertex
    let totalArea = 0;

    Object.entries(sliceData).forEach(([key, data]) => {
        if (!data.magnitudes || !data.positions || !data.indices) return;
        if (!sliceMeshes[key] || !sliceMeshes[key].visible) return;

        const pos = data.positions;
        const mags = data.magnitudes;
        const idx = data.indices;
        const nVerts = mags.length;
        const nTris = idx.length / 3;

        // Tag which vertices are inside the polygon
        const isInside = new Uint8Array(nVerts);
        for (let i = 0; i < nVerts; i++) {
            const vx = pos[i * 3];
            const vy = pos[i * 3 + 1];
            if (pointInPolygon2D(vx, vy, poly2D)) isInside[i] = 1;
        }

        // Accumulate vertex area weights (Voronoi-style: 1/3 of each triangle's area)
        const vertArea = new Float64Array(nVerts);
        for (let t = 0; t < nTris; t++) {
            const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
            // Triangle area from XY coords
            const ax = pos[i1 * 3] - pos[i0 * 3], ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1];
            const bx = pos[i2 * 3] - pos[i0 * 3], by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1];
            const triArea = Math.abs(ax * by - ay * bx) * 0.5;

            // Count inside vertices for this triangle
            const nIn = isInside[i0] + isInside[i1] + isInside[i2];
            if (nIn === 0) continue;

            // Proportional area contribution
            const frac = nIn / 3;
            const areaContrib = triArea * frac;
            totalArea += areaContrib;

            // Distribute area to inside vertices
            if (isInside[i0]) vertArea[i0] += triArea / 3;
            if (isInside[i1]) vertArea[i1] += triArea / 3;
            if (isInside[i2]) vertArea[i2] += triArea / 3;
        }

        // Collect inside vertex magnitudes and area weights
        for (let i = 0; i < nVerts; i++) {
            if (isInside[i]) {
                insideMags.push(mags[i]);
                insideAreas.push(vertArea[i]);
            }
        }
    });

    if (insideMags.length === 0) {
        document.getElementById('asSummary').innerHTML = '<div class="area-stat-item" style="grid-column:1/-1;">No data points inside the polygon. Try drawing on a visible slice.</div>';
        document.getElementById('asBarChart').innerHTML = '';
        document.getElementById('asVerdict').innerHTML = '';
        document.getElementById('areaStatsPanel').style.display = 'block';
        return;
    }

    // Basic stats
    const sorted = [...insideMags].sort((a, b) => a - b);
    const n = sorted.length;
    const mean = insideMags.reduce((s, v) => s + v, 0) / n;
    const max = sorted[n - 1];
    const p95 = sorted[Math.floor(n * 0.95)];

    // Area-weighted Lawson category percentages
    const catAreas = LAWSON_THRESHOLDS.map(() => 0);
    const totalVertArea = insideAreas.reduce((s, v) => s + v, 0);

    for (let i = 0; i < insideMags.length; i++) {
        const v = insideMags[i];
        const w = insideAreas[i];
        for (let c = 0; c < LAWSON_THRESHOLDS.length; c++) {
            if (v < LAWSON_THRESHOLDS[c].max) {
                catAreas[c] += w;
                break;
            }
        }
    }

    const catPcts = catAreas.map(a => totalVertArea > 0 ? (a / totalVertArea * 100) : 0);

    // Lawson hex colors for bars
    const LAWSON_HEX = ['#1a9641', '#a6d96a', '#ffffbf', '#fdae61', '#f46d43', '#d73027', '#67001f'];

    // Render summary
    const areaStr = totalArea >= 10000 ? (totalArea / 10000).toFixed(2) + ' ha' : totalArea.toFixed(0) + ' m²';
    document.getElementById('asSummary').innerHTML =
        `<div class="area-stat-item">Area<b>${areaStr}</b></div>` +
        `<div class="area-stat-item">Mean<b>${mean.toFixed(2)} m/s</b></div>` +
        `<div class="area-stat-item">Max<b>${max.toFixed(2)} m/s</b></div>` +
        `<div class="area-stat-item">95th Percentile<b>${p95.toFixed(2)} m/s</b></div>`;

    // Render bar chart
    let barsHtml = '';
    for (let c = 0; c < LAWSON_THRESHOLDS.length; c++) {
        const t = LAWSON_THRESHOLDS[c];
        const pct = catPcts[c];
        barsHtml += `<div class="area-bar-row">
            <span class="comfort-swatch" style="background:${LAWSON_HEX[c]};${c === 2 ? 'border:1px solid #ddd;' : ''}"></span>
            <span class="area-bar-label">${t.label}</span>
            <div class="area-bar-track"><div class="area-bar-fill" style="width:${pct}%;background:${LAWSON_HEX[c]};"></div></div>
            <span class="area-bar-pct">${pct.toFixed(1)}%</span>
        </div>`;
    }
    document.getElementById('asBarChart').innerHTML = barsHtml;

    // Pass/fail verdict
    const targetMax = parseFloat(document.getElementById('selAreaTarget').value);
    const passPct = parseFloat(document.getElementById('inpAreaPassPct').value);
    // Sum % of area at or below target category
    let comfortPct = 0;
    for (let c = 0; c < LAWSON_THRESHOLDS.length; c++) {
        if (LAWSON_THRESHOLDS[c].max <= targetMax) comfortPct += catPcts[c];
        else break;
    }
    const targetLabel = LAWSON_THRESHOLDS.find(t => t.max === targetMax)?.label || '';
    const passed = comfortPct >= passPct;
    document.getElementById('asVerdict').className = 'area-stats-verdict ' + (passed ? 'area-verdict-pass' : 'area-verdict-fail');
    document.getElementById('asVerdict').innerHTML = (passed ? '✓ PASS' : '✗ FAIL') +
        ` — ${comfortPct.toFixed(1)}% ≤ ${targetLabel} (target: ${passPct}%)`;

    document.getElementById('areaStatsPanel').style.display = 'block';
}

function initAreaStatsDrag() {
    const panel = document.getElementById('areaStatsPanel');
    const header = panel?.querySelector('.area-stats-header');
    if (!header) return;
    let dragging = false, ox = 0, oy = 0;
    header.addEventListener('mousedown', e => {
        dragging = true;
        ox = e.clientX - panel.offsetLeft;
        oy = e.clientY - panel.offsetTop;
        e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
        if (!dragging) return;
        panel.style.left = (e.clientX - ox) + 'px';
        panel.style.top = (e.clientY - oy) + 'px';
        panel.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => dragging = false);
}

// ─── Line Plot Extraction ────────────────────────────────────────────────────
// Store picked XY for line plot
let _linePlotPickedX = null;
let _linePlotPickedY = null;

function startLinePlotDraw() {
    _linePlotDrawing = true;
    _linePlotClickCount = 0;
    renderer.domElement.style.cursor = 'crosshair';
    document.getElementById('btnLinePlotDraw').innerHTML = '<span class="material-icons">edit</span> Click on slice...';
}

function handleLinePlotClick(e) {
    if (!_linePlotDrawing) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const rc = new THREE.Raycaster();
    rc.setFromCamera(mouse, camera);

    const targets = [];
    Object.values(sliceMeshes).forEach(m => { if (m && m.visible) targets.push(m); });
    if (sectionSliceMesh && sectionSliceMesh.visible) targets.push(sectionSliceMesh);

    const hits = rc.intersectObjects(targets, false);
    if (hits.length === 0) return;

    const pt = hits[0].point;

    // Single click — pick XY, vertical line from zMin to zMax
    _linePlotPickedX = pt.x;
    _linePlotPickedY = pt.y;

    const zMin = parseFloat(document.getElementById('vPlotZMin').value) || 0;
    const zMax = parseFloat(document.getElementById('vPlotZMax').value) || 15;

    // Create vertical line visual
    if (_linePlotLine) { scene.remove(_linePlotLine); }
    _linePlotLine = new THREE.Group();

    const ptA = new THREE.Vector3(pt.x, pt.y, zMin);
    const ptB = new THREE.Vector3(pt.x, pt.y, zMax);

    // Bottom sphere (blue)
    const sphereGeo = new THREE.SphereGeometry(2, 12, 12);
    const matA = new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false });
    const mA = new THREE.Mesh(sphereGeo, matA);
    mA.position.copy(ptA);
    mA.renderOrder = 9998;
    _linePlotLine.add(mA);

    // Top sphere (red)
    const matB = new THREE.MeshBasicMaterial({ color: 0xdc2626, depthTest: false });
    const mB = new THREE.Mesh(sphereGeo, matB);
    mB.position.copy(ptB);
    mB.renderOrder = 9998;
    _linePlotLine.add(mB);

    // Vertical line
    const lineGeo = new THREE.BufferGeometry().setFromPoints([ptA, ptB]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x2563eb, linewidth: 2, depthTest: false });
    const line = new THREE.Line(lineGeo, lineMat);
    line.renderOrder = 9997;
    _linePlotLine.add(line);

    scene.add(_linePlotLine);

    // Done picking
    _linePlotDrawing = false;
    renderer.domElement.style.cursor = '';
    document.getElementById('btnLinePlotDraw').innerHTML = '<span class="material-icons">edit</span> Pick Point';
    document.getElementById('linePlotPickInfo').textContent =
        'Location: X=' + pt.x.toFixed(1) + ', Y=' + pt.y.toFixed(1) + '  |  Z: ' + zMin + ' → ' + zMax;
    document.getElementById('linePlotCoords').style.display = 'block';
}

async function fetchLinePlot() {
    if (!selectedCase || _linePlotPickedX === null) {
        alert('Pick a point on the viewport first.');
        return;
    }

    const zMin = parseFloat(document.getElementById('vPlotZMin').value) || 0;
    const zMax = parseFloat(document.getElementById('vPlotZMax').value) || 15;

    const params = new URLSearchParams({
        case: selectedCase.path,
        timestep: document.getElementById('selTs').value,
        field: document.getElementById('selField').value,
        ax: _linePlotPickedX.toFixed(2),
        ay: _linePlotPickedY.toFixed(2),
        az: zMin.toFixed(2),
        bx: _linePlotPickedX.toFixed(2),
        by: _linePlotPickedY.toFixed(2),
        bz: zMax.toFixed(2),
        samples: document.getElementById('vPlotSamples').value,
    });

    try {
        const resp = await fetch('/api/line_plot?' + params);
        const data = await resp.json();
        if (data.error) { alert('Line plot error: ' + data.error); return; }
        showLinePlot(data);
    } catch (err) {
        alert('Line plot fetch failed: ' + err.message);
    }
}

function showLinePlot(data) {
    const panel = document.getElementById('linePlotPanel');
    panel.style.display = 'block';

    const canvas = document.getElementById('linePlotCanvas');
    const ctx = canvas.getContext('2d');

    if (_linePlotChart) { _linePlotChart.destroy(); }

    const fieldLabel = FIELD_LABELS[data.field] || data.field;

    _linePlotChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: data.distances,
            datasets: [{
                label: fieldLabel,
                data: data.values,
                borderColor: '#2563eb',
                backgroundColor: 'rgba(37,99,235,0.1)',
                fill: true,
                pointRadius: 0,
                borderWidth: 1.5,
                tension: 0.2,
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                title: {
                    display: true,
                    text: fieldLabel + ' — vertical profile (' + data.total_length.toFixed(1) + ' m)',
                    font: { size: 11, weight: '600', family: 'Inter' },
                    color: '#5a6070',
                }
            },
            scales: {
                x: {
                    type: 'linear',
                    title: { display: true, text: 'Height (m)', font: { size: 10, family: 'Inter' }, color: '#8c92a4' },
                    ticks: { font: { size: 9 }, color: '#8c92a4', maxTicksLimit: 8 },
                    grid: { color: 'rgba(0,0,0,0.06)' },
                },
                y: {
                    title: { display: true, text: fieldLabel, font: { size: 10, family: 'Inter' }, color: '#8c92a4' },
                    ticks: { font: { size: 9 }, color: '#8c92a4', maxTicksLimit: 6 },
                    grid: { color: 'rgba(0,0,0,0.06)' },
                }
            },
            interaction: {
                intersect: false,
                mode: 'index',
            },
        }
    });
}

// ─── Line Plot Panel Drag ────────────────────────────────────────────────────
function initLinePlotDrag() {
    const panel = document.getElementById('linePlotPanel');
    const header = panel.querySelector('.line-plot-header');
    let dragging = false, offsetX = 0, offsetY = 0;

    header.addEventListener('mousedown', (e) => {
        dragging = true;
        offsetX = e.clientX - panel.offsetLeft;
        offsetY = e.clientY - panel.offsetTop;
        e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        panel.style.left = (e.clientX - offsetX) + 'px';
        panel.style.top = (e.clientY - offsetY) + 'px';
        panel.style.transform = 'none';
        panel.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
}

// ─── Start ──────────────────────────────────────────────────────────────────
init();
