/**
 * WindView - Butterfly/OpenFOAM Wind Visualization Dashboard
 * Interactive 3D visualization engine using Plotly.js
 */

// ─── State ───────────────────────────────────────────────────────────────────

const state = {
    cases: [],
    selectedCase: null,
    selectedTimestep: null,
    selectedField: 'U',
    selectedView: '3d',
    colorScale: 'Jet',
    pointSize: 2,
    sampleRate: 80,
    currentData: null,
    loading: false,
};

const FIELD_LABELS = {
    'U': 'Velocity (m/s)',
    'p': 'Pressure (m²/s²)',
    'k': 'Turbulent KE (m²/s²)',
    'epsilon': 'Dissipation Rate (m²/s³)',
    'nut': 'Eddy Viscosity (m²/s)',
    'mag(U)': 'Velocity Magnitude (m/s)',
};

const FIELD_UNITS = {
    'U': 'm/s', 'p': 'm²/s²', 'k': 'm²/s²',
    'epsilon': 'm²/s³', 'nut': 'm²/s', 'mag(U)': 'm/s',
};

const DARK_LAYOUT = {
    paper_bgcolor: '#0f1117',
    plot_bgcolor: '#0f1117',
    font: { family: 'Inter, sans-serif', color: '#9ca3b8', size: 11 },
    margin: { l: 50, r: 20, t: 40, b: 50 },
    scene: {
        bgcolor: '#0f1117',
        xaxis: { gridcolor: '#1c1f2e', zerolinecolor: '#2a2d42', title: { font: { size: 11 } } },
        yaxis: { gridcolor: '#1c1f2e', zerolinecolor: '#2a2d42', title: { font: { size: 11 } } },
        zaxis: { gridcolor: '#1c1f2e', zerolinecolor: '#2a2d42', title: { font: { size: 11 } } },
    },
    xaxis: { gridcolor: '#1c1f2e', zerolinecolor: '#2a2d42' },
    yaxis: { gridcolor: '#1c1f2e', zerolinecolor: '#2a2d42' },
    coloraxis: {
        colorbar: {
            tickfont: { color: '#9ca3b8', size: 10 },
            titlefont: { color: '#9ca3b8', size: 11 },
            thickness: 15,
            len: 0.8,
            outlinewidth: 0,
            bgcolor: 'rgba(0,0,0,0)',
        }
    }
};

// ─── Initialization ──────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
    loadCases();
    setupEventListeners();
    showWelcomeScreen();
});

async function loadCases() {
    try {
        const resp = await fetch('/api/cases');
        state.cases = await resp.json();
        populateCaseSelect();
    } catch (e) {
        console.error('Failed to load cases:', e);
    }
}

function populateCaseSelect() {
    const select = document.getElementById('caseSelect');
    select.innerHTML = '';

    if (state.cases.length === 0) {
        select.innerHTML = '<option value="">No cases found</option>';
        return;
    }

    state.cases.forEach((c, i) => {
        const opt = document.createElement('option');
        opt.value = c.path;
        const dir = c.abl?.flowDir;
        const dirLabel = dir ? getWindDirLabel(dir) : '';
        opt.textContent = `${c.name}${dirLabel ? ' (' + dirLabel + ')' : ''}`;
        select.appendChild(opt);
    });

    // Auto-select first case
    select.dispatchEvent(new Event('change'));
}

function getWindDirLabel(flowDir) {
    const [x, y] = flowDir;
    if (Math.abs(x) > Math.abs(y)) {
        return x > 0 ? 'North' : 'South';
    }
    return y > 0 ? 'East' : 'West';
}

function setupEventListeners() {
    // Case selection
    document.getElementById('caseSelect').addEventListener('change', (e) => {
        const casePath = e.target.value;
        state.selectedCase = state.cases.find(c => c.path === casePath);
        if (state.selectedCase) {
            updateTimesteps();
            updateCaseInfo();
            updateSliderBounds();
        }
    });

    // Field buttons
    document.querySelectorAll('.field-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.field-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.selectedField = btn.dataset.field;
        });
    });

    // View tabs
    document.querySelectorAll('.view-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.view-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            state.selectedView = tab.dataset.view;
            updateViewControls();
            updateViewTitle();
        });
    });

    // Sliders
    document.getElementById('zSlider').addEventListener('input', (e) => {
        document.getElementById('zValue').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('xSlider').addEventListener('input', (e) => {
        document.getElementById('xValue').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('ySlider').addEventListener('input', (e) => {
        document.getElementById('yValue').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('heatmapSliceSlider').addEventListener('input', (e) => {
        document.getElementById('heatmapSliceVal').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('profileXSlider').addEventListener('input', (e) => {
        document.getElementById('profileXVal').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('profileYSlider').addEventListener('input', (e) => {
        document.getElementById('profileYVal').textContent = parseFloat(e.target.value).toFixed(1);
    });
    document.getElementById('pointSize').addEventListener('input', (e) => {
        document.getElementById('ptSizeVal').textContent = e.target.value;
        state.pointSize = parseFloat(e.target.value);
    });
    document.getElementById('sampleRate').addEventListener('input', (e) => {
        document.getElementById('sampleVal').textContent = e.target.value;
        state.sampleRate = parseInt(e.target.value);
    });
    document.getElementById('colorScale').addEventListener('change', (e) => {
        state.colorScale = e.target.value;
    });

    // Keyboard shortcut: Enter to load
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !state.loading) {
            loadVisualization();
        }
    });
}

function updateTimesteps() {
    const select = document.getElementById('timestepSelect');
    select.innerHTML = '';
    if (!state.selectedCase) return;

    state.selectedCase.timesteps.forEach(t => {
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = `t = ${t}`;
        select.appendChild(opt);
    });

    // Select latest timestep
    if (state.selectedCase.timesteps.length > 0) {
        select.value = Math.max(...state.selectedCase.timesteps);
        state.selectedTimestep = select.value;
    }

    select.addEventListener('change', (e) => {
        state.selectedTimestep = e.target.value;
    });
}

function updateCaseInfo() {
    const div = document.getElementById('caseInfo');
    if (!state.selectedCase) { div.innerHTML = ''; return; }

    const c = state.selectedCase;
    const abl = c.abl || {};
    const bnd = c.boundary || {};
    const buildingFaces = bnd.FKS?.nFaces || 'N/A';

    div.innerHTML = `
        <div class="info-row"><span>Wind Speed:</span><span class="info-value">${abl.Uref || '?'} m/s</span></div>
        <div class="info-row"><span>Ref Height:</span><span class="info-value">${abl.Zref || '?'} m</span></div>
        <div class="info-row"><span>Roughness z0:</span><span class="info-value">${abl.z0 || '?'} m</span></div>
        <div class="info-row"><span>Building faces:</span><span class="info-value">${buildingFaces.toLocaleString()}</span></div>
        <div class="info-row"><span>Fields:</span><span class="info-value">${c.fields.length}</span></div>
    `;
}

function updateSliderBounds() {
    // We'll update these properly once data is loaded
    const abl = state.selectedCase?.abl;
    if (abl) {
        const zGround = abl.zGround || -8;
        document.getElementById('zSlider').min = Math.floor(zGround);
        document.getElementById('zSlider').value = Math.round(zGround + 3);
        document.getElementById('zValue').textContent = Math.round(zGround + 3).toFixed(1);
    }
}

function updateViewControls() {
    const v = state.selectedView;
    document.getElementById('sliceControls').style.display =
        ['horizontal', 'vertical_x', 'vertical_y'].includes(v) ? 'block' : 'none';
    document.getElementById('zSliderGroup').style.display = v === 'horizontal' ? 'block' : 'none';
    document.getElementById('xSliderGroup').style.display = v === 'vertical_x' ? 'block' : 'none';
    document.getElementById('ySliderGroup').style.display = v === 'vertical_y' ? 'block' : 'none';
    document.getElementById('heatmapControls').style.display = v === 'heatmap' ? 'block' : 'none';
    document.getElementById('profileControls').style.display = v === 'profile' ? 'block' : 'none';
}

function updateViewTitle() {
    const titles = {
        '3d': '3D Wind Field Visualization',
        'horizontal': 'Horizontal Plan View (XY Plane)',
        'vertical_x': 'Vertical Section (YZ Plane)',
        'vertical_y': 'Vertical Section (XZ Plane)',
        'heatmap': 'Interpolated Heatmap',
        'profile': 'Vertical Wind Profile',
        'comparison': 'Multi-Case Comparison',
    };
    document.getElementById('viewTitle').textContent = titles[state.selectedView] || '3D View';
}

// ─── Visualization Loading ───────────────────────────────────────────────────

async function loadVisualization() {
    if (state.loading || !state.selectedCase) return;

    state.loading = true;
    const btn = document.getElementById('loadBtn');
    btn.disabled = true;
    showLoading(true);

    try {
        const view = state.selectedView;

        if (view === 'comparison') {
            await loadComparison();
        } else if (view === 'heatmap') {
            await loadHeatmap();
        } else if (view === 'profile') {
            await loadProfile();
        } else {
            await loadScatterView();
        }
    } catch (e) {
        console.error('Visualization error:', e);
        alert('Error loading data: ' + e.message);
    } finally {
        state.loading = false;
        btn.disabled = false;
        showLoading(false);
    }
}

async function loadScatterView() {
    const params = new URLSearchParams({
        case: state.selectedCase.path,
        timestep: document.getElementById('timestepSelect').value,
        field: state.selectedField,
        view: state.selectedView,
        sample_rate: state.sampleRate,
    });

    if (state.selectedView === 'horizontal') {
        params.set('z_level', document.getElementById('zSlider').value);
    } else if (state.selectedView === 'vertical_x') {
        params.set('x_value', document.getElementById('xSlider').value);
    } else if (state.selectedView === 'vertical_y') {
        params.set('y_value', document.getElementById('ySlider').value);
    }

    const resp = await fetch(`/api/data?${params}`);
    if (!resp.ok) {
        const err = await resp.json();
        throw new Error(err.error || 'Server error');
    }
    const data = await resp.json();
    state.currentData = data;

    updateStats(data);

    if (state.selectedView === '3d') {
        render3DScatter(data);
    } else {
        render2DScatter(data);
    }
}

async function loadHeatmap() {
    const plane = document.getElementById('heatmapPlane').value;
    const sliceValue = document.getElementById('heatmapSliceSlider').value;
    const resolution = document.getElementById('heatmapRes').value;

    const params = new URLSearchParams({
        case: state.selectedCase.path,
        timestep: document.getElementById('timestepSelect').value,
        field: state.selectedField,
        plane: plane,
        slice_value: sliceValue,
        resolution: resolution,
        sample_rate: Math.min(state.sampleRate, 40),
    });

    const resp = await fetch(`/api/griddata?${params}`);
    if (!resp.ok) {
        const err = await resp.json();
        throw new Error(err.error || 'Server error');
    }
    const data = await resp.json();
    renderHeatmap(data);
}

async function loadProfile() {
    const params = new URLSearchParams({
        case: state.selectedCase.path,
        timestep: document.getElementById('timestepSelect').value,
        field: state.selectedField,
        x: document.getElementById('profileXSlider').value,
        y: document.getElementById('profileYSlider').value,
        sample_rate: Math.min(state.sampleRate, 30),
    });

    const resp = await fetch(`/api/profile?${params}`);
    if (!resp.ok) {
        const err = await resp.json();
        throw new Error(err.error || 'Server error');
    }
    const data = await resp.json();
    renderProfile(data);
}

async function loadComparison() {
    const params = new URLSearchParams({ field: state.selectedField });
    const resp = await fetch(`/api/comparison?${params}`);
    const data = await resp.json();
    renderComparison(data);
}

// ─── Renderers ───────────────────────────────────────────────────────────────

function render3DScatter(data) {
    const fieldLabel = FIELD_LABELS[data.field_name] || data.field_name;

    const trace = {
        type: 'scatter3d',
        mode: 'markers',
        x: data.x,
        y: data.y,
        z: data.z,
        marker: {
            size: state.pointSize,
            color: data.magnitude,
            colorscale: state.colorScale,
            colorbar: {
                title: { text: fieldLabel, font: { size: 11, color: '#9ca3b8' } },
                tickfont: { size: 10, color: '#9ca3b8' },
                thickness: 15,
                len: 0.8,
                outlinewidth: 0,
            },
            opacity: 0.8,
            line: { width: 0 },
        },
        hovertemplate:
            `X: %{x:.1f} m<br>Y: %{y:.1f} m<br>Z: %{z:.1f} m<br>${fieldLabel}: %{marker.color:.4f}<extra></extra>`,
    };

    const layout = {
        ...DARK_LAYOUT,
        title: {
            text: `${state.selectedCase.name} — ${fieldLabel} — t=${document.getElementById('timestepSelect').value}`,
            font: { size: 14, color: '#e8eaf0' },
        },
        scene: {
            ...DARK_LAYOUT.scene,
            xaxis: { ...DARK_LAYOUT.scene.xaxis, title: 'X (m)' },
            yaxis: { ...DARK_LAYOUT.scene.yaxis, title: 'Y (m)' },
            zaxis: { ...DARK_LAYOUT.scene.zaxis, title: 'Z (m)' },
            aspectmode: 'data',
            camera: {
                eye: { x: 1.5, y: 1.5, z: 0.8 },
            },
        },
    };

    Plotly.newPlot('mainPlot', [trace], layout, {
        responsive: true,
        displayModeBar: true,
        modeBarButtonsToRemove: ['toImage'],
        displaylogo: false,
    });
}

function render2DScatter(data) {
    const fieldLabel = FIELD_LABELS[data.field_name] || data.field_name;
    const view = state.selectedView;
    let xData, yData, xLabel, yLabel;

    if (view === 'horizontal') {
        xData = data.x; yData = data.y;
        xLabel = 'X (m)'; yLabel = 'Y (m)';
    } else if (view === 'vertical_x') {
        xData = data.y; yData = data.z;
        xLabel = 'Y (m)'; yLabel = 'Z (m)';
    } else {
        xData = data.x; yData = data.z;
        xLabel = 'X (m)'; yLabel = 'Z (m)';
    }

    const traces = [{
        type: 'scatter',
        mode: 'markers',
        x: xData,
        y: yData,
        marker: {
            size: state.pointSize + 1,
            color: data.magnitude,
            colorscale: state.colorScale,
            colorbar: {
                title: { text: fieldLabel, font: { size: 11, color: '#9ca3b8' } },
                tickfont: { size: 10, color: '#9ca3b8' },
                thickness: 15,
                outlinewidth: 0,
            },
            opacity: 0.7,
        },
        hovertemplate: `${xLabel}: %{x:.1f}<br>${yLabel}: %{y:.1f}<br>${fieldLabel}: %{marker.color:.4f}<extra></extra>`,
    }];

    // Add vector arrows for velocity field
    if (data.is_vector && data.u && data.v) {
        const step = Math.max(1, Math.floor(data.x.length / 400));
        const arrowX = [], arrowY = [], arrowU = [], arrowV = [];

        for (let i = 0; i < data.x.length; i += step) {
            arrowX.push(xData[i]);
            arrowY.push(yData[i]);
            if (view === 'horizontal') {
                arrowU.push(data.u[i]);
                arrowV.push(data.v[i]);
            } else if (view === 'vertical_x') {
                arrowU.push(data.v[i]);
                arrowV.push(data.w[i]);
            } else {
                arrowU.push(data.u[i]);
                arrowV.push(data.w[i]);
            }
        }

        // Normalize arrows
        const maxMag = Math.max(...arrowU.map((u, i) => Math.sqrt(u * u + arrowV[i] * arrowV[i]))) || 1;
        const xRange = Math.max(...xData) - Math.min(...xData) || 1;
        const scale = xRange * 0.03 / maxMag;

        // Create arrow annotations
        const annotations = [];
        for (let i = 0; i < arrowX.length; i++) {
            annotations.push({
                x: arrowX[i] + arrowU[i] * scale,
                y: arrowY[i] + arrowV[i] * scale,
                ax: arrowX[i],
                ay: arrowY[i],
                xref: 'x', yref: 'y', axref: 'x', ayref: 'y',
                showarrow: true,
                arrowhead: 2,
                arrowsize: 1,
                arrowwidth: 1.2,
                arrowcolor: 'rgba(255,255,255,0.3)',
            });
        }

        const layout = {
            ...DARK_LAYOUT,
            title: {
                text: `${state.selectedCase.name} — ${fieldLabel} — ${view === 'horizontal' ? 'Z=' + document.getElementById('zSlider').value + 'm' : 'Section'}`,
                font: { size: 14, color: '#e8eaf0' },
            },
            xaxis: { ...DARK_LAYOUT.xaxis, title: xLabel, scaleanchor: 'y' },
            yaxis: { ...DARK_LAYOUT.yaxis, title: yLabel },
            annotations: annotations,
        };

        Plotly.newPlot('mainPlot', traces, layout, { responsive: true, displaylogo: false });
        return;
    }

    const layout = {
        ...DARK_LAYOUT,
        title: {
            text: `${state.selectedCase.name} — ${fieldLabel}`,
            font: { size: 14, color: '#e8eaf0' },
        },
        xaxis: { ...DARK_LAYOUT.xaxis, title: xLabel, scaleanchor: 'y' },
        yaxis: { ...DARK_LAYOUT.yaxis, title: yLabel },
    };

    Plotly.newPlot('mainPlot', traces, layout, { responsive: true, displaylogo: false });
}

function renderHeatmap(data) {
    const fieldLabel = FIELD_LABELS[state.selectedField] || state.selectedField;
    const [ax1Label, ax2Label] = data.ax_labels.map(l => l.toUpperCase() + ' (m)');

    const traces = [{
        type: 'heatmap',
        z: data.grid_values,
        x: data.x_range,
        y: data.y_range,
        colorscale: state.colorScale,
        colorbar: {
            title: { text: fieldLabel, font: { size: 11, color: '#9ca3b8' } },
            tickfont: { size: 10, color: '#9ca3b8' },
            thickness: 15,
            outlinewidth: 0,
        },
        hovertemplate: `${ax1Label}: %{x:.1f}<br>${ax2Label}: %{y:.1f}<br>${fieldLabel}: %{z:.4f}<extra></extra>`,
        zsmooth: 'best',
    }];

    // Add contour lines
    traces.push({
        type: 'contour',
        z: data.grid_values,
        x: data.x_range,
        y: data.y_range,
        contours: {
            coloring: 'none',
            showlabels: true,
            labelfont: { size: 9, color: 'white' },
        },
        line: { color: 'rgba(255,255,255,0.2)', width: 0.5 },
        showscale: false,
        hoverinfo: 'skip',
    });

    // Add vector arrows if available
    if (data.arrow_x) {
        const maxMag = Math.max(...data.arrow_u.map((u, i) =>
            Math.sqrt(u * u + data.arrow_v[i] * data.arrow_v[i]))) || 1;
        const xRange = Math.max(...data.x_range) - Math.min(...data.x_range) || 1;
        const scale = xRange * 0.04 / maxMag;

        const annotations = [];
        for (let i = 0; i < data.arrow_x.length; i++) {
            const u = data.arrow_u[i], v = data.arrow_v[i];
            if (Math.abs(u) < 0.001 && Math.abs(v) < 0.001) continue;
            annotations.push({
                x: data.arrow_x[i] + u * scale,
                y: data.arrow_y[i] + v * scale,
                ax: data.arrow_x[i],
                ay: data.arrow_y[i],
                xref: 'x', yref: 'y', axref: 'x', ayref: 'y',
                showarrow: true,
                arrowhead: 2,
                arrowsize: 1.2,
                arrowwidth: 1.5,
                arrowcolor: 'rgba(255,255,255,0.5)',
            });
        }

        const layout = {
            ...DARK_LAYOUT,
            title: {
                text: `${state.selectedCase.name} — ${fieldLabel} — ${data.plane.toUpperCase()} plane at ${data.slice_value}m (${data.n_source_points} points interpolated)`,
                font: { size: 13, color: '#e8eaf0' },
            },
            xaxis: { ...DARK_LAYOUT.xaxis, title: ax1Label, scaleanchor: 'y' },
            yaxis: { ...DARK_LAYOUT.yaxis, title: ax2Label },
            annotations: annotations,
        };

        Plotly.newPlot('mainPlot', traces, layout, { responsive: true, displaylogo: false });
        updateHeatmapStats(data);
        return;
    }

    const layout = {
        ...DARK_LAYOUT,
        title: {
            text: `${state.selectedCase.name} — ${fieldLabel} — ${data.plane.toUpperCase()} plane at ${data.slice_value}m`,
            font: { size: 13, color: '#e8eaf0' },
        },
        xaxis: { ...DARK_LAYOUT.xaxis, title: ax1Label, scaleanchor: 'y' },
        yaxis: { ...DARK_LAYOUT.yaxis, title: ax2Label },
    };

    Plotly.newPlot('mainPlot', traces, layout, { responsive: true, displaylogo: false });
    updateHeatmapStats(data);
}

function renderProfile(data) {
    const fieldLabel = FIELD_LABELS[state.selectedField] || state.selectedField;

    const trace = {
        type: 'scatter',
        x: data.magnitude,
        y: data.z,
        mode: 'lines+markers',
        line: { color: '#4f8cff', width: 2 },
        marker: { size: 4, color: '#4f8cff' },
        hovertemplate: `${fieldLabel}: %{x:.4f}<br>Z: %{y:.1f} m<extra></extra>`,
    };

    const layout = {
        ...DARK_LAYOUT,
        title: {
            text: `Vertical Profile — ${fieldLabel} at X=${data.x_pos}, Y=${data.y_pos}`,
            font: { size: 14, color: '#e8eaf0' },
        },
        xaxis: { ...DARK_LAYOUT.xaxis, title: fieldLabel },
        yaxis: { ...DARK_LAYOUT.yaxis, title: 'Height Z (m)' },
        showlegend: false,
    };

    Plotly.newPlot('mainPlot', [trace], layout, { responsive: true, displaylogo: false });

    // Update stats
    document.getElementById('statMin').textContent = data.magnitude.length > 0 ? Math.min(...data.magnitude).toFixed(4) : '--';
    document.getElementById('statMax').textContent = data.magnitude.length > 0 ? Math.max(...data.magnitude).toFixed(4) : '--';
    const mean = data.magnitude.reduce((a, b) => a + b, 0) / data.magnitude.length;
    document.getElementById('statMeanCard').textContent = mean.toFixed(4);
    document.getElementById('statSampled').textContent = data.n_points.toLocaleString();
    document.getElementById('statPoints').querySelector('span:last-child').textContent = `${data.n_points} points`;
}

function renderComparison(data) {
    const fieldLabel = FIELD_LABELS[state.selectedField] || state.selectedField;
    const container = document.getElementById('mainPlot');

    if (data.length === 0) {
        container.innerHTML = '<div class="welcome-screen"><p>No comparison data available</p></div>';
        return;
    }

    // Create bar chart comparison
    const names = data.map(d => d.name);
    const means = data.map(d => d.stats.mean);
    const maxs = data.map(d => d.stats.max);
    const mins = data.map(d => d.stats.min);
    const stds = data.map(d => d.stats.std);

    const traces = [
        {
            type: 'bar', name: 'Mean', x: names, y: means,
            marker: { color: '#4f8cff' },
            error_y: { type: 'data', array: stds, visible: true, color: '#6ba0ff' },
        },
        {
            type: 'bar', name: 'Max', x: names, y: maxs,
            marker: { color: '#34d399' },
        },
        {
            type: 'bar', name: 'Min', x: names, y: mins,
            marker: { color: '#fb923c' },
        },
    ];

    const layout = {
        ...DARK_LAYOUT,
        title: {
            text: `Case Comparison — ${fieldLabel}`,
            font: { size: 14, color: '#e8eaf0' },
        },
        barmode: 'group',
        xaxis: { ...DARK_LAYOUT.xaxis, title: 'Simulation Case' },
        yaxis: { ...DARK_LAYOUT.yaxis, title: fieldLabel },
        legend: { font: { color: '#9ca3b8', size: 11 }, bgcolor: 'rgba(0,0,0,0)' },
    };

    Plotly.newPlot('mainPlot', traces, layout, { responsive: true, displaylogo: false });

    // Update stats with first case
    if (data.length > 0) {
        const d = data[0];
        document.getElementById('statMin').textContent = d.stats.min.toFixed(4);
        document.getElementById('statMax').textContent = d.stats.max.toFixed(4);
        document.getElementById('statMeanCard').textContent = d.stats.mean.toFixed(4);
        document.getElementById('statStd').textContent = d.stats.std.toFixed(4);
        document.getElementById('statSampled').textContent = `${data.length} cases`;
        document.getElementById('statTotal').textContent = '--';
    }
}

// ─── UI Helpers ──────────────────────────────────────────────────────────────

function updateStats(data) {
    const s = data.stats;
    const unit = FIELD_UNITS[data.field_name] || '';

    document.getElementById('statMin').textContent = s.min.toFixed(4);
    document.getElementById('statMax').textContent = s.max.toFixed(4);
    document.getElementById('statMeanCard').textContent = s.mean.toFixed(4);
    document.getElementById('statStd').textContent = s.std.toFixed(4);
    document.getElementById('statSampled').textContent = data.n_points.toLocaleString();
    document.getElementById('statTotal').textContent = data.n_total.toLocaleString();

    document.getElementById('statPoints').querySelector('span:last-child').textContent =
        `${data.n_points.toLocaleString()} points`;
    document.getElementById('statRange').querySelector('span:last-child').textContent =
        `${s.min.toFixed(2)} - ${s.max.toFixed(2)} ${unit}`;
    document.getElementById('statMean').querySelector('span:last-child').textContent =
        `Mean: ${s.mean.toFixed(3)} ${unit}`;

    // Update slider bounds based on loaded data
    if (data.bounds) {
        const b = data.bounds;
        const zSlider = document.getElementById('zSlider');
        zSlider.min = Math.floor(b.z_min);
        zSlider.max = Math.ceil(b.z_max);

        const xSlider = document.getElementById('xSlider');
        xSlider.min = Math.floor(b.x_min);
        xSlider.max = Math.ceil(b.x_max);

        const ySlider = document.getElementById('ySlider');
        ySlider.min = Math.floor(b.y_min);
        ySlider.max = Math.ceil(b.y_max);

        // Also update heatmap and profile sliders
        document.getElementById('heatmapSliceSlider').min = Math.floor(b.z_min);
        document.getElementById('heatmapSliceSlider').max = Math.ceil(b.z_max);
        document.getElementById('profileXSlider').min = Math.floor(b.x_min);
        document.getElementById('profileXSlider').max = Math.ceil(b.x_max);
        document.getElementById('profileYSlider').min = Math.floor(b.y_min);
        document.getElementById('profileYSlider').max = Math.ceil(b.y_max);
    }
}

function updateHeatmapStats(data) {
    const s = data.stats;
    document.getElementById('statMin').textContent = s.min.toFixed(4);
    document.getElementById('statMax').textContent = s.max.toFixed(4);
    document.getElementById('statMeanCard').textContent = s.mean.toFixed(4);
    document.getElementById('statStd').textContent = '--';
    document.getElementById('statSampled').textContent = data.n_source_points.toLocaleString();
    document.getElementById('statTotal').textContent = '--';
    document.getElementById('statPoints').querySelector('span:last-child').textContent =
        `${data.n_source_points} source pts`;
}

function showLoading(show) {
    document.getElementById('loadingOverlay').style.display = show ? 'flex' : 'none';
}

function showWelcomeScreen() {
    const plot = document.getElementById('mainPlot');
    plot.innerHTML = `
        <div class="welcome-screen">
            <span class="material-icons">air</span>
            <h2>Welcome to WindView</h2>
            <p>Butterfly/OpenFOAM Wind Simulation Visualization Dashboard</p>
            <div class="steps">
                <div class="step">
                    <span class="step-num">1</span>
                    <span>Select a simulation case from the sidebar</span>
                </div>
                <div class="step">
                    <span class="step-num">2</span>
                    <span>Choose a time step and field variable</span>
                </div>
                <div class="step">
                    <span class="step-num">3</span>
                    <span>Pick a view mode (3D, Plan, Section, Heatmap)</span>
                </div>
                <div class="step">
                    <span class="step-num">4</span>
                    <span>Click "Load Visualization" or press Enter</span>
                </div>
            </div>
        </div>
    `;
}

function toggleSidebar() {
    document.getElementById('sidebar').classList.toggle('collapsed');
    // Trigger plotly resize after transition
    setTimeout(() => {
        const plot = document.getElementById('mainPlot');
        if (plot && plot.data) {
            Plotly.Plots.resize(plot);
        }
    }, 350);
}
