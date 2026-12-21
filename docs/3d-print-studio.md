# Jarvis 3D Print Studio — Architecture & Slicer ADR

## 1. Slicer Engine Decision & Licensing Considerations (ADR)

### Options Evaluated
1. **PrusaSlicer CLI (`prusa-slicer-console.exe` / `prusa-slicer`)** — AGPL-3.0, C++ desktop CLI + GUI, official Windows/macOS/Linux binaries, rich `.ini` parameter overrides, deterministic `--export-gcode` headless execution, stdout stage & percentage progress reporting, standard `; estimated printing time` and `; filament used` header comments.
2. **OrcaSlicer CLI (`orca-slicer.exe` / `orca-slicer`)** — AGPL-3.0, C++ PrusaSlicer/Bambu Studio derivative with Windows/macOS/Linux releases, CLI `--slice` / `--outputdir` support. Supports modern organic/tree supports and calibration workflows.
3. **CuraEngine (`CuraEngine`)** — AGPL-3.0, standalone C++ engine requiring complex nested JSON definition trees per printer + material + quality hierarchy.
4. **Slic3r (Legacy)** — AGPL-3.0, unmaintained upstream, lacks modern organic supports and modern extrusion/flow math.
5. **Custom JavaScript Slicer** — Out of scope; infill generation, thin-wall perimeter offsetting, overhang tree supports, scarf seams, and thermal flow planning require years of computational geometry hardening.

### Selected Architecture
- **Primary Slicer Engine:** **PrusaSlicer CLI** invoked exclusively as an external child process (`node:child_process` `spawn` with `shell: false`).
- **Secondary Supported CLI Engine:** **OrcaSlicer CLI** (optional selector per Printer Hardware Profile).
- **Zero Copied AGPL Code:** Jarvis contains **zero copied or derivative code** from PrusaSlicer, OrcaSlicer, Bambu Studio, or Creality Print.
- **Process & License Boundary:** Slicing runs outside the Electron renderer and outside the Jarvis Node bundle as a separate user-installed OS binary. No AGPL binary is statically linked into Jarvis or shipped inside the MIT codebase; users install PrusaSlicer or OrcaSlicer independently or configure a local binary path.

---

## 2. Subsystem Modules

### Shared (`src/shared/`)
- `printStudioTypes.ts`: Data contracts for `StudioModelAsset`, `CatalogModelItem`, `PrinterHardwareProfile`, `MaterialProfile`, `SlicingSettings`, `BuildPlateObject`, `SliceJobRecord`, `GcodeToolpathPreview`, `PrintStudioProject`, and `PrintDispatchPreflight`.
- `printStudioMath.ts`: Client/server layout geometry helpers (`computeTransformedExtent`, `validateBuildPlateLayout` for bounds/floating/AABB collisions, `autoArrangeBuildPlateObjects`, `QUALITY_PRESETS`).

### Backend (`server/print-studio/`)
- `geometry.ts`: Zero-dependency parsers & validators for binary/ASCII `.stl`, Wavefront `.obj`, `.3mf` (`node:zlib` ZIP parser + XML triangle extraction with Zip-slip and decompression-bomb limits), and `.gcode`/`.gco`. Includes multi-object transformed composite binary STL generation (`composeBuildPlateBinaryStl`), real G-code toolpath layer parser (`parseGcodeToolpathPreview`), and offline parametric STL generator (`generateParametricStl`).
- `catalog.ts`: `CatalogProviderRegistry` implementing `Printables` (GraphQL), `Thingiverse` (REST v2 with encrypted token in `SecretStore`), and `MyMiniFactory` (REST v2 with encrypted key in `SecretStore`), protected by HTTPS-only host allowlists (`validateCatalogUrl`).
- `profiles.ts`: Generic built-in printer hardware & filament material presets, input validators, nozzle/temperature/speed safety compatibility evaluator, and PrusaSlicer `.ini` configuration serializer (`buildPrusaSlicerIni`).
- `slicer.ts`: `detectSlicerEngines` (Windows/macOS/Linux binary probing + shell-safe custom path validation) and `SlicerJobManager` (async subprocess execution, progress parsing, live `SIGTERM`->`SIGKILL` cancellation + temp cleanup, honest `'engine_unavailable'` when absent, post-slice G-code verification).
- `manager.ts`: `PrintStudioManager` managing local file confinement inside `STORAGE_LAYOUT.root/print-studio/`, project CRUD/duplication, profile cloning/import/export, and capability + confirmation-gated dispatch to `PrinterManager`.
- `routes.ts`: Express router mounted at `/api/print-studio` enforcing `requireOwnerOrDesktop` and Level-2 permission checks.

### Printer Capabilities Extension (`server/printers/`)
- `CrealityStockAdapter` remains strictly read-only (`uploadGcode: false`).
- `MoonrakerAdapter` (`/server/files/upload`) and `OctoPrintAdapter` (`/api/files/local`) implement capability-gated `uploadGcodeFile(...)` enabled only when `!readOnlyMode`, paired with explicit Level-2 confirmation and Emergency Stop lockouts in `server/printers/security.ts`.

### Frontend (`src/components/print-studio/`)
- `BuildPlateViewport.tsx`: Interactive Three.js WebGL stage (`OrbitControls`, `TransformControls`, `STLLoader`, `OBJLoader`, `ThreeMFLoader`, `RoomEnvironment`, software-GL detection, coalesced `requestRender()`, clean disposal, build volume cage, and G-code layer toolpath rendering).
- `PrintStudioView.tsx`, `CatalogDiscoveryTab.tsx`, `ModelsLibraryTab.tsx`, `ProfilesAndSlicingTab.tsx`, and `PrintPreviewAndDispatchTab.tsx`.
