# FOAMViewer

An architect-friendly viewer for OpenFOAM results, designed for quick, intuitive airflow visualization and streamline tracing to study cross and stack ventilation. Built with Flask, PyVista/VTK and Three.js.

## Features

- Browse OpenFOAM cases and timesteps.
- View STL buildings, slices, velocity glyphs and streamlines.
- Seed streamlines using a box or a line drawn between two points.
- Explore probe, profile and other analysis tools.
- Reuse binary VTU mesh caches for subsequent loads.

## Run locally

Tested with Python 3.10 on Windows. From the project folder:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

Open http://localhost:5000 and select an OpenFOAM case folder. Case data is supplied separately and is not included in this repository. The frontend loads fonts and JavaScript libraries from external CDNs.

`start.bat` can also launch the app when the required packages are installed in the active Python environment.

## Caching and performance

The first load reads the simulation mesh and can take time for large cases. Loaded timesteps are cached in memory and as standard binary `.vtu` files in `.vtu_cache/` beside `app.py`. This folder is generated locally and excluded from Git, along with logs, Python environments and local settings.

The disk cache does not automatically detect changes to simulation files at the same case path and timestep. Clear the application cache after replacing those results.

Streamlines use a cell locator and explicit cell-length integration steps to avoid the incorrect straight paths observed with the default point locator on the tested mesh.

## Local use

The Flask development server binds to all network interfaces on port 5000 and includes local filesystem browsing. Run it on a trusted machine/network; it is not configured as an authenticated public service.

