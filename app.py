"""
Terraviridis Para Viewer - Server
VTK/PyVista engine with maximum performance.
Browse filesystem, validate cases, arbitrary sections, uniform glyphs.
"""

import os
import re
import struct
import time
import json
import string
import numpy as np
import pyvista as pv
import vtk
from flask import Flask, render_template, jsonify, request, send_file, Response
from flask_compress import Compress
import threading

pv.global_theme.allow_empty_mesh = True

app = Flask(__name__)
app.config['TEMPLATES_AUTO_RELOAD'] = True
# Gzip/Brotli compression for all responses (big speedup for binary data)
app.config['COMPRESS_ALGORITHM'] = ['br', 'gzip']
app.config['COMPRESS_MIN_SIZE'] = 500
Compress(app)

# ─── Caches ───────────────────────────────────────────────────────────────────

_mesh_cache = {}          # (case_path, timestep) -> pyvista mesh
_slice_mesh_cache = {}    # hash(case,ts,normal,origin) -> (sliced_mesh, mesh_bounds)
_response_cache = {}      # hash(all_params) -> binary_data
_stl_cache = {}           # stl_path -> pyvista mesh
_stl_cut_cache = {}       # hash(stl+normal+origin) -> bytes
_stream_cache = {}        # hash(case+ts+field+box+res) -> binary
_mesh_locks = {}          # key -> threading.Lock (prevent double reads)
_mesh_locks_lock = threading.Lock()  # protects _mesh_locks dict itself
CACHE_MAX = 80
VTU_CACHE_DIR = os.path.join(os.path.dirname(__file__), '.vtu_cache')


# ─── Filesystem Browse ────────────────────────────────────────────────────────

@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/clear_cache')
def api_clear_cache():
    """Clear all in-memory and disk caches."""
    import shutil
    _mesh_cache.clear()
    _slice_mesh_cache.clear()
    _response_cache.clear()
    _stl_cache.clear()
    _stl_cut_cache.clear()
    _stream_cache.clear()
    removed = 0
    if os.path.isdir(VTU_CACHE_DIR):
        removed = len(os.listdir(VTU_CACHE_DIR))
        shutil.rmtree(VTU_CACHE_DIR, ignore_errors=True)
    print(f"  All caches cleared ({removed} VTU files removed)", flush=True)
    return jsonify({'status': 'ok', 'vtu_files_removed': removed})


@app.route('/api/browse_special')
def api_browse_special():
    """Return special folder paths (Desktop, Documents, Home)."""
    home = os.path.expanduser('~')
    result = {'home': home}
    desktop = os.path.join(home, 'Desktop')
    if os.path.isdir(desktop):
        result['desktop'] = desktop
    documents = os.path.join(home, 'Documents')
    if os.path.isdir(documents):
        result['documents'] = documents
    return jsonify(result)


@app.route('/api/browse')
def api_browse():
    """Browse filesystem for folder selection."""
    path = request.args.get('path', '')

    if not path:
        # Return drives on Windows
        drives = []
        for letter in string.ascii_uppercase:
            drive = f"{letter}:\\"
            if os.path.exists(drive):
                drives.append({'name': f"{letter}:", 'path': drive, 'type': 'drive'})
        return jsonify({'items': drives, 'path': '', 'parent': ''})

    path = os.path.normpath(path)
    if not os.path.isdir(path):
        return jsonify({'error': 'Not a directory'}), 400

    items = []
    try:
        for name in sorted(os.listdir(path)):
            full = os.path.join(path, name)
            if os.path.isdir(full):
                items.append({'name': name, 'path': full, 'type': 'dir'})
    except PermissionError:
        return jsonify({'error': 'Permission denied'}), 403

    parent = os.path.dirname(path)
    return jsonify({'items': items, 'path': path, 'parent': parent})


@app.route('/api/validate_case')
def api_validate_case():
    """Check if path is valid OpenFOAM case, return metadata."""
    path = request.args.get('path', '')
    if not path or not os.path.isdir(path):
        return jsonify({'valid': False, 'error': 'Invalid path'}), 400

    path = os.path.normpath(path)
    control = os.path.join(path, 'system', 'controlDict')
    if not os.path.isfile(control):
        return jsonify({'valid': False, 'error': 'No system/controlDict found'})

    case_name = os.path.basename(path)
    foam_file = os.path.join(path, case_name + '.foam')
    if not os.path.isfile(foam_file):
        open(foam_file, 'w').close()

    # Timesteps
    timesteps = []
    for d in os.listdir(path):
        try:
            t = float(d)
            if t > 0:
                timesteps.append(t)
        except ValueError:
            continue

    # Fields from latest timestep
    fields = []
    if timesteps:
        ts_dir = os.path.join(path, str(int(max(timesteps))))
        if os.path.isdir(ts_dir):
            for f in os.listdir(ts_dir):
                if os.path.isfile(os.path.join(ts_dir, f)) and not f.startswith('.'):
                    fields.append(f)
            if 'U' in fields:
                fields.append('mag(U)')

    # STL files
    stl_files = []
    tri_dir = os.path.join(path, 'constant', 'triSurface')
    if os.path.isdir(tri_dir):
        for f in os.listdir(tri_dir):
            if f.lower().endswith('.stl'):
                stl_files.append(os.path.join(tri_dir, f))

    # ABL conditions
    abl = {}
    abl_path = os.path.join(path, '0', 'ABLConditions')
    if os.path.isfile(abl_path):
        with open(abl_path, 'r', errors='replace') as fh:
            txt = fh.read()
        m = re.search(r'Uref\s+([\d.]+)', txt)
        if m: abl['Uref'] = float(m.group(1))
        m = re.search(r'Zref\s+([\d.]+)', txt)
        if m: abl['Zref'] = float(m.group(1))
        m = re.search(r'flowDir\s+\(([^)]+)\)', txt)
        if m: abl['flowDir'] = [float(x) for x in m.group(1).split()]

    # Bounds from polyMesh
    bounds = get_bounds_fast(path)

    result = {
        'valid': True,
        'name': case_name,
        'path': path,
        'foam_file': foam_file,
        'timesteps': sorted(timesteps),
        'fields': sorted(fields),
        'stl_files': stl_files,
        'abl': abl,
        'bounds': bounds,
    }

    # Background cache warming: pre-load mesh for latest timestep
    if timesteps:
        latest_ts = max(timesteps)
        def _warm():
            try:
                get_mesh(path, latest_ts)
                print(f"  Cache warm: mesh pre-loaded for t={latest_ts}", flush=True)
            except Exception as e:
                print(f"  Cache warm failed: {e}", flush=True)
        threading.Thread(target=_warm, daemon=True).start()

    return jsonify(result)


def get_bounds_fast(case_dir):
    """Read mesh bounds from polyMesh/points without PyVista."""
    points_file = os.path.join(case_dir, 'constant', 'polyMesh', 'points')
    if not os.path.isfile(points_file):
        return []
    try:
        with open(points_file, 'r', errors='replace') as f:
            txt = f.read(200000)
        idx = txt.find('(')
        if idx < 0:
            return []
        sample = txt[idx+1:idx+100000]
        xs, ys, zs = [], [], []
        for line in sample.split('\n'):
            line = line.strip().strip('(').strip(')')
            parts = line.split()
            if len(parts) == 3:
                try:
                    xs.append(float(parts[0]))
                    ys.append(float(parts[1]))
                    zs.append(float(parts[2]))
                except ValueError:
                    continue
        if xs:
            return [min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)]
    except Exception:
        pass
    return []


# ─── Mesh Loading ─────────────────────────────────────────────────────────────

def _vtu_cache_path(case_path, timestep):
    """Get path to binary .vtu cache file for fast reload."""
    import hashlib
    h = hashlib.md5(f"v4|{case_path}|{timestep}".encode()).hexdigest()[:12]
    return os.path.join(VTU_CACHE_DIR, f"{h}.vtu")


def _get_lock(key):
    """Get or create a per-key lock to prevent duplicate reads."""
    with _mesh_locks_lock:
        if key not in _mesh_locks:
            _mesh_locks[key] = threading.Lock()
        return _mesh_locks[key]


def _load_foam(case_path, timestep, fields):
    """Read specific fields from OpenFOAM case."""
    case_name = os.path.basename(case_path)
    foam_file = os.path.join(case_path, case_name + '.foam')
    reader = pv.OpenFOAMReader(foam_file)
    reader.set_active_time_value(float(timestep))
    try:
        vtk_reader = reader.reader
        vtk_reader.DisableAllCellArrays()
        vtk_reader.DisableAllPointArrays()
        for f in fields:
            vtk_reader.SetCellArrayStatus(f, 1)
            vtk_reader.SetPointArrayStatus(f, 1)
    except Exception as e:
        print(f"  Selective load failed ({e}), loading all fields", flush=True)
    multiblock = reader.read()
    return multiblock['internalMesh']


def get_mesh(case_path, timestep):
    """Load mesh with U + mag(U). Memory cache -> .vtu disk cache -> OpenFOAM.
    Skips all other fields (p, k, phi, nut, etc.) for speed."""
    key = (case_path, float(timestep))
    if key in _mesh_cache:
        return _mesh_cache[key]

    lock = _get_lock(key)
    with lock:
        if key in _mesh_cache:
            return _mesh_cache[key]

        t0 = time.time()
        case_name = os.path.basename(case_path)
        vtu_path = _vtu_cache_path(case_path, timestep)

        # Try binary .vtu disk cache first (much faster than ASCII OpenFOAM)
        if os.path.isfile(vtu_path):
            try:
                internal = pv.read(vtu_path)
                dt = time.time() - t0
                print(f"  VTU cache hit: {case_name} t={timestep} | "
                      f"{internal.n_points:,} pts in {dt:.1f}s", flush=True)
                _mesh_cache[key] = internal
                return internal
            except Exception as e:
                print(f"  VTU cache read failed: {e}, falling back", flush=True)

        # Load U only — mag(U) computed from U, skip all other fields
        print(f"  Reading OpenFOAM: {case_name}, t={timestep} [U only]...", flush=True)
        internal = _load_foam(case_path, timestep, ['U'])
        dt = time.time() - t0
        print(f"  Loaded in {dt:.1f}s: {internal.n_points:,} pts, {internal.n_cells:,} cells", flush=True)

        # Save as binary .vtu for instant reload next time
        try:
            os.makedirs(VTU_CACHE_DIR, exist_ok=True)
            internal.save(vtu_path)
            vtu_size = os.path.getsize(vtu_path) / 1024 / 1024
            print(f"  Saved VTU cache: {vtu_size:.0f}MB -> next load will be instant", flush=True)
        except Exception as e:
            print(f"  VTU cache save failed: {e}", flush=True)

        _mesh_cache[key] = internal
        return internal


def get_stl(stl_path):
    if stl_path in _stl_cache:
        return _stl_cache[stl_path]
    stl_mesh = pv.read(stl_path)
    _stl_cache[stl_path] = stl_mesh
    return stl_mesh


# ─── VTK Slice ────────────────────────────────────────────────────────────────

def fast_slice(mesh, normal, origin):
    """Use vtkPlaneCutter for fast slicing."""
    plane = vtk.vtkPlane()
    plane.SetNormal(*normal)
    plane.SetOrigin(*origin)

    cutter = vtk.vtkPlaneCutter()
    cutter.SetInputData(mesh)
    cutter.SetPlane(plane)
    cutter.SetComputeNormals(False)
    cutter.BuildTreeOff()
    cutter.BuildHierarchyOff()
    cutter.Update()

    output = cutter.GetOutput()
    if output.IsA('vtkPartitionedDataSet'):
        append = vtk.vtkAppendPolyData()
        for i in range(output.GetNumberOfPartitions()):
            part = output.GetPartition(i)
            if part and part.GetNumberOfPoints() > 0:
                append.AddInputData(part)
        if append.GetNumberOfInputConnections(0) > 0:
            append.Update()
            return pv.wrap(append.GetOutput())
        return pv.PolyData()
    elif output.IsA('vtkMultiBlockDataSet'):
        parts = []
        for i in range(output.GetNumberOfBlocks()):
            blk = output.GetBlock(i)
            if blk and blk.GetNumberOfPoints() > 0:
                parts.append(pv.wrap(blk))
        if parts:
            return parts[0] if len(parts) == 1 else parts[0].merge(parts[1:])
        return pv.PolyData()
    return pv.wrap(output)


def parse_normal(normal_param, origin_val, mesh):
    """Parse normal parameter: 'z', 'y', 'x' or 'nx,ny,nz'."""
    cx = (mesh.bounds[0] + mesh.bounds[1]) / 2
    cy = (mesh.bounds[2] + mesh.bounds[3]) / 2
    cz = (mesh.bounds[4] + mesh.bounds[5]) / 2

    if ',' in normal_param:
        parts = [float(x) for x in normal_param.split(',')]
        n_vec = parts[:3]
        return n_vec
    else:
        normals_map = {
            'z': [0, 0, 1],
            'y': [0, 1, 0],
            'x': [1, 0, 0],
        }
        return normals_map.get(normal_param, [0, 0, 1])


def parse_origin(normal_param, origin_val, mesh, ox=None, oy=None, oz=None):
    """Parse origin for slice plane."""
    if ox is not None and oy is not None and oz is not None:
        return [ox, oy, oz]

    cx = (mesh.bounds[0] + mesh.bounds[1]) / 2
    cy = (mesh.bounds[2] + mesh.bounds[3]) / 2
    cz = (mesh.bounds[4] + mesh.bounds[5]) / 2

    if ',' in normal_param:
        # For arbitrary normal, origin is domain center + offset along normal
        n = [float(x) for x in normal_param.split(',')]
        mag = max(np.sqrt(n[0]**2 + n[1]**2 + n[2]**2), 1e-10)
        return [cx + n[0]/mag * origin_val, cy + n[1]/mag * origin_val, cz + n[2]/mag * origin_val]
    else:
        origins_map = {
            'z': [cx, cy, origin_val],
            'y': [cx, origin_val, cz],
            'x': [origin_val, cy, cz],
        }
        return origins_map.get(normal_param, [cx, cy, origin_val])


# ─── Triangle Extraction ─────────────────────────────────────────────────────

def extract_triangles_numpy(faces):
    """Extract triangle indices from VTK faces using numpy fast paths."""
    fa = np.asarray(faces)
    if len(fa) == 0:
        return np.array([], dtype=np.uint32)

    # Fast path: all triangles
    if len(fa) % 4 == 0:
        reshaped = fa.reshape(-1, 4)
        if np.all(reshaped[:, 0] == 3):
            return reshaped[:, 1:4].ravel().astype(np.uint32)

    # Fast path: all quads
    if len(fa) % 5 == 0:
        reshaped = fa.reshape(-1, 5)
        if np.all(reshaped[:, 0] == 4):
            tri1 = reshaped[:, [1, 2, 3]]
            tri2 = reshaped[:, [1, 3, 4]]
            return np.column_stack([tri1, tri2]).reshape(-1).astype(np.uint32)

    # General case
    triangles = []
    i = 0
    while i < len(fa):
        n = fa[i]
        if n == 3:
            triangles.extend([fa[i+1], fa[i+2], fa[i+3]])
        elif n == 4:
            triangles.extend([fa[i+1], fa[i+2], fa[i+3], fa[i+1], fa[i+3], fa[i+4]])
        elif n > 4:
            for j in range(1, n - 1):
                triangles.extend([fa[i+1], fa[i+1+j], fa[i+2+j]])
        i += n + 1
    return np.array(triangles, dtype=np.uint32)


# ─── Uniform Glyph Sampling ──────────────────────────────────────────────────

def extract_glyphs_uniform(slice_mesh, field_name, n_glyphs=500):
    """
    Uniform spatial distribution of glyphs (like ParaView).
    Grid-based sampling with n_glyphs controlling the grid density.
    Returns positions, directions (unit vectors), magnitudes.
    """
    if slice_mesh.n_points == 0 or field_name not in slice_mesh.point_data:
        return None
    field = slice_mesh.point_data[field_name]
    if field.ndim != 2 or field.shape[1] != 3:
        return None

    magnitude = np.linalg.norm(field, axis=1).astype(np.float32)
    max_mag = magnitude.max()
    if max_mag < 1e-10:
        return None

    pts = slice_mesh.points
    bounds = slice_mesh.bounds

    # Compute cell size from desired glyph count
    ranges = np.array([bounds[1]-bounds[0], bounds[3]-bounds[2], bounds[5]-bounds[4]])
    # Use the two largest dimensions (slice is flat in one dim)
    sorted_ranges = np.sort(ranges)[::-1]
    area = max(sorted_ranges[0] * sorted_ranges[1], 1.0)
    cell_size = max(np.sqrt(area / max(n_glyphs, 1)), 0.1)

    # Grid cell assignment (vectorized)
    gx = ((pts[:, 0] - bounds[0]) / max(cell_size, 0.1)).astype(np.int32)
    gy = ((pts[:, 1] - bounds[2]) / max(cell_size, 0.1)).astype(np.int32)
    gz = ((pts[:, 2] - bounds[4]) / max(cell_size, 0.1)).astype(np.int32)

    # Filter low-magnitude
    valid = magnitude >= max_mag * 0.005
    valid_idx = np.where(valid)[0]
    if len(valid_idx) == 0:
        return None

    # Encode grid cell as single int
    cell_keys = gx[valid_idx].astype(np.int64) * 1000003 + \
                gy[valid_idx].astype(np.int64) * 1009 + \
                gz[valid_idx].astype(np.int64)

    # For each cell, pick point closest to cell center (most representative)
    sort_order = np.lexsort((-magnitude[valid_idx], cell_keys))
    sorted_keys = cell_keys[sort_order]
    sorted_idx = valid_idx[sort_order]
    unique_mask = np.concatenate([[True], sorted_keys[1:] != sorted_keys[:-1]])
    selected = sorted_idx[unique_mask]

    if len(selected) > n_glyphs * 2:
        selected = np.random.choice(selected, n_glyphs * 2, replace=False)

    positions = pts[selected].astype(np.float32)
    # Normalized directions (unit vectors)
    dirs = field[selected].astype(np.float32)
    mags = magnitude[selected]
    # Normalize
    norms = np.linalg.norm(dirs, axis=1, keepdims=True)
    norms[norms < 1e-10] = 1.0
    directions = (dirs / norms).astype(np.float32)

    return {
        'positions': positions,
        'directions': directions,
        'magnitudes': mags,
        'max_magnitude': float(max_mag),
        'n_glyphs': len(selected),
    }


# ─── Colormap ─────────────────────────────────────────────────────────────────

def apply_colormap(values, vmin, vmax, cmap_name='jet'):
    CMAPS = {
        'jet': np.array([
            [0.00, 0.0, 0.0, 0.56], [0.11, 0.0, 0.0, 1.0],
            [0.25, 0.0, 0.49, 1.0], [0.36, 0.0, 1.0, 1.0],
            [0.50, 0.49, 1.0, 0.47], [0.64, 1.0, 1.0, 0.0],
            [0.75, 1.0, 0.49, 0.0], [0.89, 1.0, 0.0, 0.0],
            [1.00, 0.56, 0.0, 0.0],
        ], dtype=np.float32),
        'turbo': np.array([
            [0, 0.19, 0.07, 0.23], [0.13, 0.13, 0.37, 0.83],
            [0.25, 0.12, 0.64, 0.95], [0.38, 0.28, 0.87, 0.66],
            [0.50, 0.63, 0.99, 0.34], [0.63, 0.93, 0.86, 0.18],
            [0.75, 0.99, 0.56, 0.08], [0.88, 0.89, 0.25, 0.10],
            [1, 0.48, 0.01, 0.01],
        ], dtype=np.float32),
        'coolwarm': np.array([
            [0, 0.23, 0.30, 0.75], [0.25, 0.55, 0.65, 0.96],
            [0.5, 0.87, 0.87, 0.87], [0.75, 0.96, 0.55, 0.40],
            [1, 0.70, 0.10, 0.15],
        ], dtype=np.float32),
    }
    cmap = CMAPS.get(cmap_name, CMAPS['jet'])
    rng = vmax - vmin
    if rng < 1e-10: rng = 1.0
    t = np.clip((values - vmin) / rng, 0, 1).astype(np.float32)
    colors = np.zeros((len(t), 3), dtype=np.float32)
    for i in range(len(cmap) - 1):
        t0, r0, g0, b0 = cmap[i]
        t1, r1, g1, b1 = cmap[i + 1]
        mask = (t >= t0) & (t <= t1)
        if not mask.any(): continue
        f = (t[mask] - t0) / (t1 - t0)
        colors[mask, 0] = r0 + (r1 - r0) * f
        colors[mask, 1] = g0 + (g1 - g0) * f
        colors[mask, 2] = b0 + (b1 - b0) * f
    return colors


# ─── Binary Packing ──────────────────────────────────────────────────────────

def pack_slice_binary(poly_data, field_name, colormap, vmin, vmax,
                      glyphs_data=None, bounds=None, normal=None, origin=None):
    """Pack slice into binary: header + positions + indices + colors + magnitudes + glyphs."""
    if poly_data.n_points == 0:
        return None

    pts = poly_data.points.astype(np.float32)

    if field_name in poly_data.point_data:
        field = poly_data.point_data[field_name]
    elif field_name in poly_data.cell_data:
        poly_data = poly_data.cell_data_to_point_data()
        field = poly_data.point_data[field_name]
    elif field_name == 'mag(U)' and 'U' in poly_data.point_data:
        field = poly_data.point_data['U']
    elif field_name == 'mag(U)' and 'U' in poly_data.cell_data:
        poly_data = poly_data.cell_data_to_point_data()
        field = poly_data.point_data['U']
    else:
        field = np.zeros(poly_data.n_points, dtype=np.float32)

    # For vectors (U or mag(U)), compute magnitude; for scalars, use as-is
    if field.ndim == 2:
        magnitude = np.linalg.norm(field, axis=1).astype(np.float32)
    else:
        magnitude = field.astype(np.float32)

    if vmin is None: vmin = float(np.min(magnitude))
    if vmax is None: vmax = float(np.max(magnitude))

    indices = extract_triangles_numpy(poly_data.faces)
    colors = apply_colormap(magnitude, vmin, vmax, colormap)
    colors_u8 = (np.clip(colors, 0, 1) * 255).astype(np.uint8)

    stats = {
        'min': round(float(np.min(magnitude)), 6),
        'max': round(float(np.max(magnitude)), 6),
        'mean': round(float(np.mean(magnitude)), 6),
        'std': round(float(np.std(magnitude)), 6),
    }

    header = {
        'n_points': int(poly_data.n_points),
        'n_triangles': len(indices) // 3,
        'vmin': round(float(vmin), 6),
        'vmax': round(float(vmax), 6),
        'stats': stats,
        'field': field_name,
        'has_magnitudes': True,
    }
    if bounds is not None:
        header['bounds'] = list(bounds)
    if normal is not None:
        header['normal'] = normal
    if origin is not None:
        header['origin'] = origin

    # Glyph data
    glyph_bytes = b''
    if glyphs_data is not None:
        header['n_glyphs'] = glyphs_data['n_glyphs']
        header['max_magnitude'] = glyphs_data['max_magnitude']
        glyph_bytes = (
            glyphs_data['positions'].tobytes() +
            glyphs_data['directions'].tobytes() +
            glyphs_data['magnitudes'].tobytes()
        )

    header_json = json.dumps(header).encode('utf-8')
    header_len = struct.pack('<I', len(header_json))

    # Include per-vertex magnitudes for client-side recoloring
    mag_bytes = magnitude.astype(np.float32).tobytes()

    return (header_len + header_json + pts.tobytes() +
            indices.tobytes() + colors_u8.tobytes() + mag_bytes + glyph_bytes)


# ─── Flask Routes ─────────────────────────────────────────────────────────────

@app.route('/api/stl')
def api_stl():
    path = request.args.get('path', '')
    if not path or not os.path.isfile(path) or not path.lower().endswith('.stl'):
        return jsonify({'error': 'Invalid STL path'}), 404
    return send_file(path, mimetype='application/octet-stream')


@app.route('/api/slice')
def api_slice():
    """Compute VTK slice. Two-level cache: mesh slice + response."""
    case_path = request.args.get('case', '')
    timestep = float(request.args.get('timestep', '500'))
    field = request.args.get('field', 'U')
    normal_param = request.args.get('normal', 'z')
    origin_val = float(request.args.get('origin', '1.5'))
    colormap = request.args.get('colormap', 'jet')
    vmin = request.args.get('vmin')
    vmax = request.args.get('vmax')
    glyph_enabled = request.args.get('glyphs', 'false') == 'true'
    glyph_count = int(request.args.get('glyph_count', '500'))
    ox = request.args.get('ox')
    oy = request.args.get('oy')
    oz = request.args.get('oz')

    if vmin is not None and vmin != '': vmin = float(vmin)
    else: vmin = None
    if vmax is not None and vmax != '': vmax = float(vmax)
    else: vmax = None
    if ox is not None: ox = float(ox)
    if oy is not None: oy = float(oy)
    if oz is not None: oz = float(oz)

    if not case_path or not os.path.isdir(case_path):
        return jsonify({'error': 'Invalid case path'}), 400

    t_total = time.time()

    # Level 1: Full response cache
    resp_key = f"{case_path}|{timestep}|{field}|{normal_param}|{origin_val}|{colormap}|{vmin}|{vmax}|{glyph_enabled}|{glyph_count}|{ox}|{oy}|{oz}"
    if resp_key in _response_cache:
        print(f"  Response cache hit ({time.time()-t_total:.3f}s)", flush=True)
        return Response(_response_cache[resp_key], mimetype='application/octet-stream')

    # Load mesh
    try:
        mesh = get_mesh(case_path, timestep)
    except Exception as e:
        return jsonify({'error': f'Failed to read mesh: {str(e)}'}), 500

    # Level 2: Slice mesh cache
    mesh_key = f"{case_path}|{timestep}|{normal_param}|{origin_val}|{ox}|{oy}|{oz}"
    if mesh_key in _slice_mesh_cache:
        sliced, mesh_bounds = _slice_mesh_cache[mesh_key]
        t_slice = 0.0
    else:
        n_vec = parse_normal(normal_param, origin_val, mesh)
        origin = parse_origin(normal_param, origin_val, mesh, ox, oy, oz)

        t0 = time.time()
        try:
            sliced = fast_slice(mesh, n_vec, origin)
        except Exception:
            try:
                sliced = mesh.slice(normal=n_vec, origin=origin)
            except Exception as e2:
                return jsonify({'error': f'Slice failed: {str(e2)}'}), 500
        t_slice = time.time() - t0

        if sliced.n_points == 0:
            return jsonify({'error': 'Empty slice'}), 400

        mesh_bounds = list(mesh.bounds)
        if len(_slice_mesh_cache) >= CACHE_MAX:
            oldest = next(iter(_slice_mesh_cache))
            del _slice_mesh_cache[oldest]
        _slice_mesh_cache[mesh_key] = (sliced, mesh_bounds)

    # Glyphs - always use vector field 'U' for direction/magnitude
    t0 = time.time()
    glyphs = None
    if glyph_enabled:
        # Glyphs need a vector field — mag(U) and scalars use U
        glyph_field = 'U' if field in ('mag(U)',) else field
        if glyph_field in sliced.point_data and sliced.point_data[glyph_field].ndim != 2:
            glyph_field = 'U'
        glyphs = extract_glyphs_uniform(sliced, glyph_field, n_glyphs=glyph_count)
    t_glyph = time.time() - t0

    # Pack binary (reuse already-parsed normal/origin)
    t0 = time.time()
    n_vec_resolved = parse_normal(normal_param, origin_val, mesh)
    origin_resolved = parse_origin(normal_param, origin_val, mesh, ox, oy, oz) if mesh_key not in _slice_mesh_cache else parse_origin(normal_param, origin_val, mesh, ox, oy, oz)
    binary_data = pack_slice_binary(
        sliced, field, colormap, vmin, vmax, glyphs,
        bounds=mesh_bounds, normal=normal_param, origin=origin_resolved
    )
    t_pack = time.time() - t0

    if binary_data is None:
        return jsonify({'error': 'Failed to pack data'}), 500

    # Cache response
    if len(_response_cache) >= CACHE_MAX:
        oldest = next(iter(_response_cache))
        del _response_cache[oldest]
    _response_cache[resp_key] = binary_data

    t_total = time.time() - t_total
    header_len = struct.unpack('<I', binary_data[:4])[0]
    header = json.loads(binary_data[4:4+header_len])
    size_mb = len(binary_data) / 1024 / 1024
    print(f"  Slice: {header['n_points']:,} pts, {header['n_triangles']:,} tri | "
          f"vtk={t_slice:.2f}s glyph={t_glyph:.2f}s pack={t_pack:.2f}s total={t_total:.2f}s | "
          f"{size_mb:.1f}MB", flush=True)

    return Response(binary_data, mimetype='application/octet-stream')


@app.route('/api/streamlines')
def api_streamlines():
    """
    Compute streamlines ONLY within a bounding box region.
    Pipeline: extract sub-mesh -> seed -> integrate -> filter -> pack.
    Never copies or processes the full project mesh.
    """
    try:
        case_path = request.args.get('case', '')
        timestep = float(request.args.get('timestep', '500'))
        field = request.args.get('field', 'U')
        cx = float(request.args.get('cx', '0'))
        cy = float(request.args.get('cy', '0'))
        cz = float(request.args.get('cz', '50'))
        sx = float(request.args.get('sx', '200'))
        sy = float(request.args.get('sy', '200'))
        sz = float(request.args.get('sz', '100'))
        resolution = int(request.args.get('resolution', '10'))
        integrator = request.args.get('integrator', '45')
        max_steps = int(request.args.get('max_steps', '2000'))
        seed_mode = request.args.get('seed_mode', 'box')

        # Line seed parameters
        line_ax = float(request.args.get('line_ax', '0'))
        line_ay = float(request.args.get('line_ay', '0'))
        line_az = float(request.args.get('line_az', '0'))
        line_bx = float(request.args.get('line_bx', '100'))
        line_by = float(request.args.get('line_by', '0'))
        line_bz = float(request.args.get('line_bz', '0'))
        line_seeds = int(request.args.get('line_seeds', '20'))

        if not case_path or not os.path.isdir(case_path):
            return jsonify({'error': 'Invalid case path'}), 400

        t0 = time.time()

        # ── Cache check ──
        line_key = f"|{line_ax}|{line_ay}|{line_az}|{line_bx}|{line_by}|{line_bz}|{line_seeds}" if seed_mode == 'line' else ''
        cache_key = f"{case_path}|{timestep}|{field}|{cx}|{cy}|{cz}|{sx}|{sy}|{sz}|{resolution}|{integrator}|{max_steps}|{seed_mode}{line_key}"
        if cache_key in _stream_cache:
            print(f"  * Streamlines cache hit ({time.time()-t0:.3f}s)", flush=True)
            return Response(_stream_cache[cache_key], mimetype='application/octet-stream')

        mesh = get_mesh(case_path, timestep)

        # ── Determine vector field ──
        vec_field = 'U'  # streamlines always need a vector field
        if vec_field not in mesh.point_data and vec_field not in mesh.cell_data:
            return jsonify({'error': 'No U (velocity) field found'}), 400

        # ── Step 1: Extract ONLY the sub-mesh inside the box (+ small padding) ──
        # This is the key optimization: extract first, THEN set vectors on the tiny sub-mesh.
        # No full-mesh copy. Padding = 1.5x so streamlines have upstream flow context.
        t1 = time.time()
        pad = 1.5
        box_fn = vtk.vtkBox()
        box_fn.SetBounds(
            cx - sx/2 * pad, cx + sx/2 * pad,
            cy - sy/2 * pad, cy + sy/2 * pad,
            cz - sz/2 * pad, cz + sz/2 * pad,
        )
        extractor = vtk.vtkExtractGeometry()
        extractor.SetInputData(mesh)
        extractor.SetImplicitFunction(box_fn)
        extractor.ExtractInsideOn()
        extractor.ExtractBoundaryCellsOn()
        extractor.Update()
        sub_mesh = pv.wrap(extractor.GetOutput())
        print(f"  [1] Extract: {mesh.n_points:,} -> {sub_mesh.n_points:,} pts ({time.time()-t1:.1f}s)", flush=True)

        if sub_mesh.n_points < 10:
            return jsonify({'error': 'Too few points in region - try a larger box'}), 400

        # ── Step 2: Prepare vector field on sub-mesh only ──
        t2 = time.time()
        if vec_field in sub_mesh.cell_data and vec_field not in sub_mesh.point_data:
            sub_mesh = sub_mesh.cell_data_to_point_data()
        if vec_field not in sub_mesh.point_data:
            return jsonify({'error': 'Velocity field lost during extraction'}), 400
        sub_mesh.set_active_vectors(vec_field)
        print(f"  [2] Vectors: set on sub-mesh ({time.time()-t2:.1f}s)", flush=True)

        # ── Step 3: Create seed points ──
        if seed_mode == 'line':
            # Line seed: distribute seeds evenly along line A→B
            n_seeds = max(2, min(line_seeds, 200))
            t_vals = np.linspace(0, 1, n_seeds)
            grid = np.column_stack([
                line_ax + (line_bx - line_ax) * t_vals,
                line_ay + (line_by - line_ay) * t_vals,
                line_az + (line_bz - line_az) * t_vals,
            ])
            print(f"  [3] Line seeds: {n_seeds} pts from ({line_ax:.0f},{line_ay:.0f},{line_az:.0f}) to ({line_bx:.0f},{line_by:.0f},{line_bz:.0f})", flush=True)
        else:
            # Box seed: random points inside the box (no visible grid pattern)
            res = max(2, min(resolution, 25))
            n_seeds = res * res * max(2, res // 2)
            rng = np.random.RandomState(42)  # fixed seed for reproducibility
            grid = np.column_stack([
                rng.uniform(cx - sx/2, cx + sx/2, n_seeds),
                rng.uniform(cy - sy/2, cy + sy/2, n_seeds),
                rng.uniform(cz - sz/2, cz + sz/2, n_seeds),
            ])
            print(f"  [3] Box seeds: {n_seeds} random pts", flush=True)
        seeds = pv.PolyData(grid.astype(np.float64))

        # ── Step 4: Integrate streamlines on sub-mesh ONLY ──
        t4 = time.time()
        # Keep integration steps relative to local cells, independent of box size.
        # The cell locator avoids incorrect straight paths on this OpenFOAM mesh.
        int_type = 45 if integrator == '45' else 2  # RK45 or RK2
        streamlines = sub_mesh.streamlines_from_source(
            seeds,
            vectors=vec_field,
            integration_direction='both',
            integrator_type=int_type,
            interpolator_type='cell',
            step_unit='cl',
            initial_step_length=0.2,
            min_step_length=0.01,
            max_step_length=0.5,
            max_steps=max_steps,
            terminal_speed=0.05,
        )
        print(f"  [4] Integrate: {streamlines.n_points:,} pts, {streamlines.n_cells} lines ({time.time()-t4:.1f}s)", flush=True)

        if streamlines.n_points == 0:
            return jsonify({'error': 'No streamlines generated - try moving/enlarging the box'}), 400

        # ── Step 5: Extract line segments + filter to exact box ──
        t5 = time.time()
        all_pts = streamlines.points.astype(np.float32)

        # Velocity magnitudes for gradient coloring
        if vec_field in streamlines.point_data:
            vf = streamlines.point_data[vec_field]
            mags = np.linalg.norm(vf, axis=1).astype(np.float32) if vf.ndim == 2 else vf.astype(np.float32)
        else:
            mags = np.zeros(len(all_pts), dtype=np.float32)

        # Parse VTK line connectivity
        lines_raw = None
        if hasattr(streamlines, 'lines') and streamlines.lines is not None and len(streamlines.lines) > 0:
            lines_raw = np.asarray(streamlines.lines)
        elif hasattr(streamlines, 'cells') and streamlines.cells is not None:
            lines_raw = np.asarray(streamlines.cells)

        if lines_raw is None or len(lines_raw) == 0:
            return jsonify({'error': 'No line connectivity'}), 400

        # Extract polyline chains from VTK connectivity
        chains = []
        i = 0
        while i < len(lines_raw):
            n = int(lines_raw[i])
            if n < 1 or n > 100000: break
            if n > 1:
                chains.append(lines_raw[i+1:i+1+n].astype(np.int64))
            i += n + 1

        if not chains:
            return jsonify({'error': 'No chains parsed'}), 400

        # Filter: clip each chain to points inside the exact box
        xmin, xmax = cx - sx/2, cx + sx/2
        ymin, ymax = cy - sy/2, cy + sy/2
        zmin, zmax = cz - sz/2, cz + sz/2

        pts3 = all_pts.reshape(-1, 3)
        clipped_chains = []
        for chain in chains:
            pts_c = pts3[chain]
            inside = ((pts_c[:, 0] >= xmin) & (pts_c[:, 0] <= xmax) &
                      (pts_c[:, 1] >= ymin) & (pts_c[:, 1] <= ymax) &
                      (pts_c[:, 2] >= zmin) & (pts_c[:, 2] <= zmax))
            # Split chain at gaps where points go outside the box
            sub_chain = []
            for j, idx in enumerate(chain):
                if inside[j]:
                    sub_chain.append(idx)
                else:
                    if len(sub_chain) >= 2:
                        clipped_chains.append(np.array(sub_chain, dtype=np.int64))
                    sub_chain = []
            if len(sub_chain) >= 2:
                clipped_chains.append(np.array(sub_chain, dtype=np.int64))

        if not clipped_chains:
            return jsonify({'error': 'No streamlines inside the box - try enlarging it'}), 400

        # ── Step 6: Compact - remap to only used points ──
        all_chain_idx = np.concatenate(clipped_chains)
        used_idx = np.unique(all_chain_idx)
        remap = np.full(len(pts3), -1, dtype=np.int64)
        remap[used_idx] = np.arange(len(used_idx))

        compact_pts = pts3[used_idx].ravel()
        compact_mags = mags[used_idx]

        # Build chain_lengths and flat chain_indices (remapped)
        chain_lengths = np.array([len(c) for c in clipped_chains], dtype=np.uint32)
        chain_indices = remap[all_chain_idx].astype(np.uint32)
        n_chains = len(clipped_chains)
        total_indices = len(chain_indices)

        print(f"  [5-6] Filter+compact: {n_chains:,} chains, {len(used_idx):,} pts ({time.time()-t5:.1f}s)", flush=True)

        # ── Step 7: Pack binary ──
        # Format: header | points | chain_lengths | chain_indices | magnitudes
        exact_bounds = [xmin, xmax, ymin, ymax, zmin, zmax]
        header = {
            'n_points': int(len(used_idx)),
            'n_chains': n_chains,
            'n_indices': total_indices,
            'vmin': round(float(compact_mags.min()), 6),
            'vmax': round(float(compact_mags.max()), 6),
            'bounds': exact_bounds,
            'format': 'chains',
        }
        header_json = json.dumps(header).encode('utf-8')
        header_len_bytes = struct.pack('<I', len(header_json))

        binary = (header_len_bytes + header_json +
                  compact_pts.astype(np.float32).tobytes() +
                  chain_lengths.tobytes() +
                  chain_indices.tobytes() +
                  compact_mags.astype(np.float32).tobytes())

        # Cache
        if len(_stream_cache) >= CACHE_MAX:
            del _stream_cache[next(iter(_stream_cache))]
        _stream_cache[cache_key] = binary

        dt = time.time() - t0
        size_kb = len(binary) / 1024
        print(f"  OK Streamlines: {len(used_idx):,} pts, {n_chains:,} chains | "
              f"{dt:.1f}s total | {size_kb:.0f}KB", flush=True)

        return Response(binary, mimetype='application/octet-stream')

    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'error': f'Streamline error: {str(e)}'}), 500


@app.route('/api/stl_cut')
def api_stl_cut():
    """Cut STL with plane for building outlines."""
    stl_path = request.args.get('stl', '')
    normal_param = request.args.get('normal', 'z')
    origin_val = float(request.args.get('origin', '1.5'))

    if not stl_path or not os.path.isfile(stl_path):
        return jsonify({'error': 'STL not found'}), 404

    cache_key = f"{stl_path}|{normal_param}|{origin_val}"
    if cache_key in _stl_cut_cache:
        return Response(_stl_cut_cache[cache_key], mimetype='application/octet-stream')

    stl_mesh = get_stl(stl_path)

    # Parse normal
    if ',' in normal_param:
        n_vec = [float(x) for x in normal_param.split(',')]
    else:
        n_vec = {'z': [0,0,1], 'y': [0,1,0], 'x': [1,0,0]}.get(normal_param, [0,0,1])

    cx = (stl_mesh.bounds[0] + stl_mesh.bounds[1]) / 2
    cy = (stl_mesh.bounds[2] + stl_mesh.bounds[3]) / 2
    cz = (stl_mesh.bounds[4] + stl_mesh.bounds[5]) / 2

    if ',' in normal_param:
        mag = max(np.sqrt(n_vec[0]**2 + n_vec[1]**2 + n_vec[2]**2), 1e-10)
        origin = [cx + n_vec[0]/mag*origin_val, cy + n_vec[1]/mag*origin_val, cz + n_vec[2]/mag*origin_val]
    else:
        origin = {'z': [cx,cy,origin_val], 'y': [cx,origin_val,cz], 'x': [origin_val,cy,cz]}.get(normal_param, [cx,cy,origin_val])

    try:
        outline = stl_mesh.slice(normal=n_vec, origin=origin)
    except Exception as e:
        return jsonify({'error': f'STL cut failed: {str(e)}'}), 500

    if outline.n_points == 0:
        empty = struct.pack('<II', 0, 0)
        return Response(empty, mimetype='application/octet-stream')

    pts = outline.points.astype(np.float32)
    lines_data = outline.lines
    segments = []
    i = 0
    while i < len(lines_data):
        n = lines_data[i]
        for j in range(n - 1):
            segments.append(int(lines_data[i + 1 + j]))
            segments.append(int(lines_data[i + 2 + j]))
        i += n + 1

    n_points = len(pts)
    n_segs = len(segments) // 2
    header = struct.pack('<II', n_points, n_segs)
    binary = header + pts.tobytes() + np.array(segments, dtype=np.uint32).tobytes()

    _stl_cut_cache[cache_key] = binary
    return Response(binary, mimetype='application/octet-stream')


# ─── Probe (point query) ─────────────────────────────────────────────────────

@app.route('/api/probe')
def api_probe():
    """Sample field at a single 3D point via PyVista interpolation."""
    case_path = request.args.get('case', '')
    timestep = float(request.args.get('timestep', '500'))
    field = request.args.get('field', 'mag(U)')
    px = float(request.args.get('x', '0'))
    py = float(request.args.get('y', '0'))
    pz = float(request.args.get('z', '0'))

    if not case_path or not os.path.isdir(case_path):
        return jsonify({'error': 'Invalid case path'}), 400

    try:
        mesh = get_mesh(case_path, timestep)
        probe_pt = pv.PolyData(np.array([[px, py, pz]], dtype=np.float64))
        result = probe_pt.sample(mesh)

        if result.n_points == 0:
            return jsonify({'error': 'Probe point outside domain'}), 400

        out = {'x': round(px, 3), 'y': round(py, 3), 'z': round(pz, 3)}

        # Get velocity vector U
        if 'U' in result.point_data:
            u_vec = result.point_data['U'][0]
            mag = float(np.linalg.norm(u_vec))
            out['U'] = [round(float(u_vec[0]), 4), round(float(u_vec[1]), 4), round(float(u_vec[2]), 4)]
            out['mag_U'] = round(mag, 4)
        else:
            out['mag_U'] = 0.0
            out['U'] = [0, 0, 0]

        return jsonify(out)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ─── Line Plot (sample over line) ────────────────────────────────────────────

@app.route('/api/line_plot')
def api_line_plot():
    """Sample field values along a line between two points."""
    case_path = request.args.get('case', '')
    timestep = float(request.args.get('timestep', '500'))
    field = request.args.get('field', 'mag(U)')
    ax = float(request.args.get('ax', '0'))
    ay = float(request.args.get('ay', '0'))
    az = float(request.args.get('az', '0'))
    bx = float(request.args.get('bx', '100'))
    by = float(request.args.get('by', '0'))
    bz = float(request.args.get('bz', '0'))
    n_samples = int(request.args.get('samples', '200'))
    n_samples = max(10, min(n_samples, 2000))

    if not case_path or not os.path.isdir(case_path):
        return jsonify({'error': 'Invalid case path'}), 400

    try:
        mesh = get_mesh(case_path, timestep)

        # Create line from A to B and sample
        line = pv.Line([ax, ay, az], [bx, by, bz], resolution=n_samples - 1)
        sampled = line.sample(mesh)

        if sampled.n_points == 0:
            return jsonify({'error': 'Line outside domain'}), 400

        # Compute distance along line
        pts = sampled.points
        diffs = np.diff(pts, axis=0)
        segment_lengths = np.linalg.norm(diffs, axis=1)
        distances = np.zeros(len(pts))
        distances[1:] = np.cumsum(segment_lengths)

        # Get field values
        if field == 'mag(U)' and 'U' in sampled.point_data:
            values = np.linalg.norm(sampled.point_data['U'], axis=1)
        elif field in sampled.point_data:
            f = sampled.point_data[field]
            if f.ndim == 2:
                values = np.linalg.norm(f, axis=1)
            else:
                values = f
        else:
            values = np.zeros(len(pts))

        return jsonify({
            'distances': [round(float(d), 3) for d in distances],
            'values': [round(float(v), 4) for v in values],
            'field': field,
            'total_length': round(float(distances[-1]), 3),
            'a': [ax, ay, az],
            'b': [bx, by, bz],
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ─── Main ─────────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    print("\n" + "=" * 60)
    print("  Terraviridis Para Viewer - Server")
    print("  VTK PlaneCutter | Numpy vectorized | Binary transfers")
    print("  Two-level caching | Uniform glyphs | Arbitrary sections")
    print("=" * 60)
    print(f"\n  Open http://localhost:5000")
    print("=" * 60 + "\n")

    app.run(debug=False, host='0.0.0.0', port=5000, threaded=True)
