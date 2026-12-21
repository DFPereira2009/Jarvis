import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls, type TransformControlsMode } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import {
  ArrowDownToLine,
  Box,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Grid2x2,
  Magnet,
  Move,
  RotateCcw,
  RotateCw,
  Scale3d,
} from 'lucide-react';
import type {
  BuildPlateObject,
  BuildPlateValidationResult,
  GcodeToolpathPreview,
  PrinterHardwareProfile,
  StudioModelAsset,
} from '../../shared/printStudioTypes';
import { apiFetch } from '../../utils/apiClient';

export type ViewportTransformMode = 'select' | 'translate' | 'rotate' | 'scale';

interface BuildPlateViewportProps {
  mode: 'plate' | 'toolpath';
  printerProfile: PrinterHardwareProfile;
  materialColorHex: string;
  objects: BuildPlateObject[];
  assets: StudioModelAsset[];
  selectedInstanceId: string | null;
  validation: BuildPlateValidationResult;
  toolpathPreview?: GcodeToolpathPreview | null;
  toolpathMaxLayer?: number;
  showTravelMoves?: boolean;
  onSelectObject: (instanceId: string | null) => void;
  onUpdateObject: (instanceId: string, patch: Partial<BuildPlateObject>) => void;
  onDropSelectedToBed?: () => void;
  onCenterSelected?: () => void;
  onAutoArrange?: () => void;
  onResetSelectedTransform?: () => void;
}

interface LoadedMeshRecord {
  geometry: THREE.BufferGeometry;
  baseDimensions: { x: number; y: number; z: number };
}

function createBuildPlateTexture(widthMm: number, depthMm: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0f1722';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const stepX = (10 / Math.max(10, widthMm)) * canvas.width;
    const stepY = (10 / Math.max(10, depthMm)) * canvas.height;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    for (let x = 0; x <= canvas.width; x += stepX) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let y = 0; y <= canvas.height; y += stepY) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    const majorX = stepX * 5;
    const majorY = stepY * 5;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    for (let x = 0; x <= canvas.width; x += majorX) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let y = 0; y <= canvas.height; y += majorY) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function mergeObjectGeometriesToSingleBuffer(root: THREE.Object3D): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  root.updateMatrixWorld(true);
  root.traverse((child) => {
    if (child instanceof THREE.Mesh && child.geometry instanceof THREE.BufferGeometry) {
      const cloned = child.geometry.clone();
      cloned.applyMatrix4(child.matrixWorld);
      const nonIndexed = cloned.index ? cloned.toNonIndexed() : cloned;
      if (nonIndexed !== cloned) cloned.dispose();
      if (!nonIndexed.getAttribute('normal')) {
        nonIndexed.computeVertexNormals();
      }
      parts.push(nonIndexed);
    }
  });

  if (parts.length === 0) {
    return new THREE.BoxGeometry(20, 20, 20);
  }

  let totalVertices = 0;
  for (const g of parts) {
    totalVertices += g.getAttribute('position').count;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  let offset = 0;

  for (const g of parts) {
    const posAttr = g.getAttribute('position');
    const normAttr = g.getAttribute('normal');
    for (let i = 0; i < posAttr.count; i++) {
      const dst = (offset + i) * 3;
      positions[dst] = posAttr.getX(i);
      positions[dst + 1] = posAttr.getY(i);
      positions[dst + 2] = posAttr.getZ(i);
      if (normAttr) {
        normals[dst] = normAttr.getX(i);
        normals[dst + 1] = normAttr.getY(i);
        normals[dst + 2] = normAttr.getZ(i);
      }
    }
    offset += posAttr.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

function normalizeZUpGeometryForViewport(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  // Convert printer Z-up (x, y, z) to Three.js Y-up (x, z, -y) and center laterally around (0, yMin=0, 0)
  geometry.rotateX(-Math.PI / 2);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box) {
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    const minY = box.min.y;
    geometry.translate(-cx, -minY, -cz);
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function disposeObjectTree(obj: THREE.Object3D): void {
  obj.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.LineSegments) {
      node.geometry?.dispose();
      const mat = node.material;
      if (Array.isArray(mat)) {
        for (const m of mat) m.dispose();
      } else if (mat) {
        mat.dispose();
      }
    }
  });
}

export function BuildPlateViewport({
  mode,
  printerProfile,
  materialColorHex,
  objects,
  assets,
  selectedInstanceId,
  validation,
  toolpathPreview,
  toolpathMaxLayer,
  showTravelMoves = false,
  onSelectObject,
  onUpdateObject,
  onDropSelectedToBed,
  onCenterSelected,
  onAutoArrange,
  onResetSelectedTransform,
}: BuildPlateViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [transformMode, setTransformMode] = useState<ViewportTransformMode>('translate');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [loadingCount, setLoadingCount] = useState(0);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orbitRef = useRef<OrbitControls | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const plateGroupRef = useRef<THREE.Group | null>(null);
  const meshRootRef = useRef<THREE.Group | null>(null);
  const toolpathGroupRef = useRef<THREE.Group | null>(null);

  const meshCacheRef = useRef<Map<string, LoadedMeshRecord>>(new Map());
  const inFlightCacheRef = useRef<Map<string, Promise<LoadedMeshRecord>>>(new Map());
  const instanceGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
  const renderRafRef = useRef<number | null>(null);
  const isSoftwareGlRef = useRef(false);

  const onSelectRef = useRef(onSelectObject);
  onSelectRef.current = onSelectObject;
  const onUpdateRef = useRef(onUpdateObject);
  onUpdateRef.current = onUpdateObject;
  const objectsRef = useRef(objects);
  objectsRef.current = objects;

  const requestRender = useCallback(() => {
    if (renderRafRef.current !== null) return;
    renderRafRef.current = window.requestAnimationFrame(() => {
      renderRafRef.current = null;
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      if (renderer && scene && camera) {
        renderer.render(scene, camera);
      }
    });
  }, []);

  const setCameraPreset = useCallback(
    (preset: 'iso' | 'top' | 'front') => {
      const camera = cameraRef.current;
      const orbit = orbitRef.current;
      if (!camera || !orbit) return;
      const span = Math.max(printerProfile.buildVolumeMm.x, printerProfile.buildVolumeMm.y, 180);
      const midZ = printerProfile.buildVolumeMm.z * 0.18;
      orbit.target.set(0, midZ, 0);

      if (preset === 'top') {
        camera.position.set(0, span * 1.45, 0.01);
      } else if (preset === 'front') {
        camera.position.set(0, span * 0.35, span * 1.3);
      } else {
        camera.position.set(span * 0.92, span * 0.78, span * 0.92);
      }
      orbit.update();
      requestRender();
    },
    [printerProfile.buildVolumeMm.x, printerProfile.buildVolumeMm.y, printerProfile.buildVolumeMm.z, requestRender]
  );

  // Initialize Three.js WebGL stage cleanly
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    container.appendChild(canvas);

    let isSoftwareGl = false;
    try {
      const probeGl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (probeGl) {
        const rendererStr = String(probeGl.getParameter(probeGl.RENDERER) || '');
        const dbg = probeGl.getExtension('WEBGL_debug_renderer_info');
        const unmasked = dbg ? String(probeGl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
        isSoftwareGl = /SwiftShader|llvmpipe|Mesa Offscreen|ANGLE.*Direct3D.*Software/i.test(
          `${rendererStr} ${unmasked}`
        );
      }
    } catch {
      isSoftwareGl = false;
    }
    isSoftwareGlRef.current = isSoftwareGl;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isSoftwareGl,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#09101a');
    sceneRef.current = scene;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 260);
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 4000);
    camera.position.set(210, 175, 210);
    cameraRef.current = camera;
    renderer.setSize(width, height, false);

    // Three-point studio lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.65);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
    keyLight.position.set(240, 380, 220);
    keyLight.castShadow = !isSoftwareGl;
    if (!isSoftwareGl) {
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 20;
      keyLight.shadow.camera.far = 1100;
      keyLight.shadow.camera.left = -260;
      keyLight.shadow.camera.right = 260;
      keyLight.shadow.camera.top = 260;
      keyLight.shadow.camera.bottom = -260;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
    rimLight.position.set(-240, 180, -200);
    scene.add(rimLight);

    const plateGroup = new THREE.Group();
    const meshRoot = new THREE.Group();
    const toolpathGroup = new THREE.Group();
    scene.add(plateGroup);
    scene.add(meshRoot);
    scene.add(toolpathGroup);
    plateGroupRef.current = plateGroup;
    meshRootRef.current = meshRoot;
    toolpathGroupRef.current = toolpathGroup;

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    orbit.minDistance = 40;
    orbit.maxDistance = 1200;
    orbit.maxPolarAngle = Math.PI * 0.495;
    orbit.target.set(0, 30, 0);
    orbit.addEventListener('change', requestRender);
    orbitRef.current = orbit;

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.75);
    const transformHelper = transform.getHelper();
    scene.add(transformHelper);
    transformRef.current = transform;

    let draggingGizmo = false;
    transform.addEventListener('dragging-changed', (ev) => {
      const val = Boolean((ev as { value?: unknown }).value);
      draggingGizmo = val;
      orbit.enabled = !val;
      requestRender();
    });

    const syncTransformBack = () => {
      const attached = transform.object;
      if (!attached) return;
      const instanceId = attached.userData.instanceId as string | undefined;
      if (!instanceId) return;

      // Read Three.js Y-up transform back into printer Z-up mm/deg
      const existing = objectsRef.current.find((o) => o.instanceId === instanceId);
      if (!existing) return;

      const rad2deg = 180 / Math.PI;
      const rx = Number((attached.rotation.x * rad2deg).toFixed(1));
      const ry = Number((attached.rotation.z * rad2deg).toFixed(1));
      const rz = Number((-attached.rotation.y * rad2deg).toFixed(1));

      const sx = Number(Math.max(0.05, Math.min(20, attached.scale.x)).toFixed(3));
      const sy = Number(Math.max(0.05, Math.min(20, attached.scale.z)).toFixed(3));
      const sz = Number(Math.max(0.05, Math.min(20, attached.scale.y)).toFixed(3));

      // Compute lowest world vertex Y to reflect Z bed elevation cleanly
      attached.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(attached);
      const zLift = Number(Math.max(0, box.min.y).toFixed(2));

      onUpdateRef.current(instanceId, {
        positionMm: {
          x: Number(attached.position.x.toFixed(2)),
          y: Number((-attached.position.z).toFixed(2)),
          z: zLift,
        },
        rotationDeg: { x: rx, y: ry, z: rz },
        scale: { x: sx, y: sy, z: sz },
      });
      requestRender();
    };

    transform.addEventListener('change', requestRender);
    transform.addEventListener('mouseUp', syncTransformBack);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;

    const handlePointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0 || draggingGizmo) return;
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };

    const handlePointerUp = (ev: PointerEvent) => {
      if (ev.button !== 0 || !pointerDownPos || draggingGizmo) return;
      const dist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (dist > 5) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects(meshRoot.children, true);
      if (hits.length > 0) {
        let cur: THREE.Object3D | null = hits[0].object;
        while (cur && cur.parent !== meshRoot) {
          cur = cur.parent;
        }
        const id = cur?.userData.instanceId as string | undefined;
        if (id) {
          onSelectRef.current(id);
        }
      } else {
        onSelectRef.current(null);
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      requestRender();
    };
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(240, Math.floor(entry.contentRect.width));
      const h = Math.max(220, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      requestRender();
    });
    ro.observe(container);

    requestRender();

    return () => {
      ro.disconnect();
      if (renderRafRef.current !== null) {
        window.cancelAnimationFrame(renderRafRef.current);
        renderRafRef.current = null;
      }
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);

      transform.detach();
      transform.dispose();
      transformHelper.dispose();
      orbit.dispose();

      disposeObjectTree(plateGroup);
      disposeObjectTree(meshRoot);
      disposeObjectTree(toolpathGroup);
      for (const rec of meshCacheRef.current.values()) {
        rec.geometry.dispose();
      }
      meshCacheRef.current.clear();
      instanceGroupsRef.current.clear();

      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    };
  }, [requestRender]);

  // Rebuild printer build volume plate & wireframe cage when selected printer hardware changes
  useEffect(() => {
    const plateGroup = plateGroupRef.current;
    if (!plateGroup) return;

    while (plateGroup.children.length > 0) {
      const child = plateGroup.children[0];
      plateGroup.remove(child);
      disposeObjectTree(child);
    }

    const bx = printerProfile.buildVolumeMm.x;
    const by = printerProfile.buildVolumeMm.y;
    const bz = printerProfile.buildVolumeMm.z;

    const bedGeo = new THREE.BoxGeometry(bx, 3, by);
    const bedTexture = createBuildPlateTexture(bx, by);
    const bedTopMat = new THREE.MeshStandardMaterial({
      map: bedTexture,
      roughness: 0.72,
      metalness: 0.15,
    });
    const bedEdgeMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.6,
      metalness: 0.35,
    });
    const bedMesh = new THREE.Mesh(bedGeo, [
      bedEdgeMat,
      bedEdgeMat,
      bedTopMat,
      bedEdgeMat,
      bedEdgeMat,
      bedEdgeMat,
    ]);
    bedMesh.position.set(0, -1.55, 0);
    bedMesh.receiveShadow = !isSoftwareGlRef.current;
    plateGroup.add(bedMesh);

    // Wireframe printable build volume cage
    const cageBox = new THREE.BoxGeometry(bx, bz, by);
    const edgesGeo = new THREE.EdgesGeometry(cageBox);
    cageBox.dispose();
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.25,
    });
    const cageLines = new THREE.LineSegments(edgesGeo, edgesMat);
    cageLines.position.set(0, bz / 2, 0);
    plateGroup.add(cageLines);

    // Origin triad indicator at front-left or center depending on printer profile
    const originX = printerProfile.originMode === 'front-left' ? -bx / 2 : 0;
    const originZ = printerProfile.originMode === 'front-left' ? by / 2 : 0;
    const axes = new THREE.AxesHelper(24);
    axes.position.set(originX, 0.35, originZ);
    plateGroup.add(axes);

    requestRender();
  }, [
    printerProfile.buildVolumeMm.x,
    printerProfile.buildVolumeMm.y,
    printerProfile.buildVolumeMm.z,
    printerProfile.originMode,
    requestRender,
  ]);

  // Load 3D geometry buffers once per model assetId and cache cleanly
  const loadAssetGeometry = useCallback(
    async (asset: StudioModelAsset): Promise<LoadedMeshRecord> => {
      const existing = meshCacheRef.current.get(asset.id);
      if (existing) return existing;

      const pending = inFlightCacheRef.current.get(asset.id);
      if (pending) return pending;

      const jobPromise = (async (): Promise<LoadedMeshRecord> => {
        setLoadingCount((c) => c + 1);
        try {
          const resp = await apiFetch(`/api/print-studio/models/${asset.id}/file`);
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`);
          }
          const arrayBuffer = await resp.arrayBuffer();
          let geo: THREE.BufferGeometry;

          if (asset.format === 'stl') {
            geo = new STLLoader().parse(arrayBuffer);
          } else if (asset.format === 'obj') {
            const text = new TextDecoder().decode(arrayBuffer);
            const objGroup = new OBJLoader().parse(text);
            geo = mergeObjectGeometriesToSingleBuffer(objGroup);
            disposeObjectTree(objGroup);
          } else if (asset.format === '3mf') {
            const group = new ThreeMFLoader().parse(arrayBuffer);
            geo = mergeObjectGeometriesToSingleBuffer(group);
            disposeObjectTree(group);
          } else {
            geo = new THREE.BoxGeometry(
              asset.dimensionsMm.x || 20,
              asset.dimensionsMm.z || 20,
              asset.dimensionsMm.y || 20
            );
          }

          normalizeZUpGeometryForViewport(geo);
          geo.computeBoundingBox();
          const b = geo.boundingBox;
          const record: LoadedMeshRecord = {
            geometry: geo,
            baseDimensions: b
              ? {
                  x: Math.max(0.1, b.max.x - b.min.x),
                  y: Math.max(0.1, b.max.z - b.min.z),
                  z: Math.max(0.1, b.max.y - b.min.y),
                }
              : { x: 20, y: 20, z: 20 },
          };
          meshCacheRef.current.set(asset.id, record);
          return record;
        } finally {
          setLoadingCount((c) => Math.max(0, c - 1));
          inFlightCacheRef.current.delete(asset.id);
        }
      })();

      inFlightCacheRef.current.set(asset.id, jobPromise);
      return jobPromise;
    },
    []
  );

  // Sync Build Plate 3D Objects when objects, selection, material color, or validation changes
  const collisionIds = useMemo(() => {
    const set = new Set<string>();
    for (const pair of validation.collisions) {
      set.add(pair.aId);
      set.add(pair.bId);
    }
    return set;
  }, [validation.collisions]);

  const outOfBoundsSet = useMemo(() => new Set(validation.outOfBoundsIds), [validation.outOfBoundsIds]);

  useEffect(() => {
    const meshRoot = meshRootRef.current;
    const transform = transformRef.current;
    if (!meshRoot) return;

    meshRoot.visible = mode === 'plate';
    if (mode !== 'plate') {
      transform?.detach();
      requestRender();
      return;
    }

    let cancelled = false;
    const activeIds = new Set(objects.map((o) => o.instanceId));

    // Remove deleted instances cleanly
    for (const [id, group] of instanceGroupsRef.current.entries()) {
      if (!activeIds.has(id)) {
        if (transform?.object === group) {
          transform.detach();
        }
        meshRoot.remove(group);
        disposeObjectTree(group);
        instanceGroupsRef.current.delete(id);
      }
    }

    const syncInstances = async () => {
      for (const obj of objects) {
        const asset = assets.find((a) => a.id === obj.assetId);
        if (!asset) continue;

        let loaded: LoadedMeshRecord;
        try {
          loaded = await loadAssetGeometry(asset);
        } catch {
          continue;
        }
        if (cancelled) return;

        let group = instanceGroupsRef.current.get(obj.instanceId);
        const isSelected = obj.instanceId === selectedInstanceId;
        const hasIssue = outOfBoundsSet.has(obj.instanceId) || collisionIds.has(obj.instanceId);

        if (!group) {
          group = new THREE.Group();
          group.userData.instanceId = obj.instanceId;
          const mat = new THREE.MeshStandardMaterial({
            color: hasIssue ? 0xf43f5e : materialColorHex,
            roughness: 0.42,
            metalness: 0.08,
          });
          const mesh = new THREE.Mesh(loaded.geometry.clone(), mat);
          mesh.castShadow = !isSoftwareGlRef.current;
          mesh.receiveShadow = !isSoftwareGlRef.current;
          group.add(mesh);
          meshRoot.add(group);
          instanceGroupsRef.current.set(obj.instanceId, group);
        } else {
          const mesh = group.children[0];
          if (mesh instanceof THREE.Mesh && mesh.material instanceof THREE.MeshStandardMaterial) {
            mesh.material.color.set(hasIssue ? '#f43f5e' : materialColorHex);
            mesh.material.emissive.set(isSelected ? '#0284c7' : hasIssue ? '#7f1d1d' : '#000000');
            mesh.material.emissiveIntensity = isSelected ? 0.25 : hasIssue ? 0.35 : 0;
          }
        }

        group.visible = obj.visible;
        const deg2rad = Math.PI / 180;
        group.rotation.set(
          obj.rotationDeg.x * deg2rad,
          -obj.rotationDeg.z * deg2rad,
          obj.rotationDeg.y * deg2rad
        );
        group.scale.set(obj.scale.x, obj.scale.z, obj.scale.y);

        // Compute rotated/scaled minY so positionMm.z corresponds accurately to lift above bed
        group.position.set(0, 0, 0);
        group.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(group);
        const minY = Number.isFinite(box.min.y) ? box.min.y : 0;

        group.position.set(
          obj.positionMm.x,
          obj.positionMm.z - minY,
          -obj.positionMm.y
        );
      }

      if (transform) {
        const selectedGroup = selectedInstanceId
          ? instanceGroupsRef.current.get(selectedInstanceId)
          : undefined;
        if (selectedGroup && transformMode !== 'select' && selectedGroup.visible) {
          transform.attach(selectedGroup);
          transform.setMode(transformMode as TransformControlsMode);
          transform.setTranslationSnap(snapEnabled ? 1 : null);
          transform.setRotationSnap(snapEnabled ? (15 * Math.PI) / 180 : null);
          transform.setScaleSnap(snapEnabled ? 0.05 : null);
        } else {
          transform.detach();
        }
      }

      requestRender();
    };

    void syncInstances();

    return () => {
      cancelled = true;
    };
  }, [
    assets,
    collisionIds,
    loadAssetGeometry,
    materialColorHex,
    mode,
    objects,
    outOfBoundsSet,
    requestRender,
    selectedInstanceId,
    snapEnabled,
    transformMode,
  ]);

  // Render real G-code Layer-by-Layer Toolpath Preview when mode === 'toolpath'
  useEffect(() => {
    const toolpathGroup = toolpathGroupRef.current;
    if (!toolpathGroup) return;

    while (toolpathGroup.children.length > 0) {
      const child = toolpathGroup.children[0];
      toolpathGroup.remove(child);
      disposeObjectTree(child);
    }

    toolpathGroup.visible = mode === 'toolpath';
    if (mode !== 'toolpath' || !toolpathPreview || toolpathPreview.layers.length === 0) {
      requestRender();
      return;
    }

    const limitIdx = Math.max(
      0,
      Math.min(
        toolpathPreview.layers.length - 1,
        toolpathMaxLayer ?? toolpathPreview.layers.length - 1
      )
    );

    const completedCoords: number[] = [];
    const activeCoords: number[] = [];
    const travelCoords: number[] = [];

    for (let i = 0; i <= limitIdx; i++) {
      const layer = toolpathPreview.layers[i];
      const targetCoords = i === limitIdx ? activeCoords : completedCoords;
      const segs = layer.extrudeSegments;
      const y = layer.zMm;
      for (let s = 0; s + 3 < segs.length; s += 4) {
        // Printer (x, y, z) -> Three.js (x, z, -y)
        targetCoords.push(segs[s], y, -segs[s + 1], segs[s + 2], y, -segs[s + 3]);
      }
      if (showTravelMoves && i === limitIdx) {
        const travels = layer.travelSegments;
        for (let s = 0; s + 3 < travels.length; s += 4) {
          travelCoords.push(travels[s], y + 0.04, -travels[s + 1], travels[s + 2], y + 0.04, -travels[s + 3]);
        }
      }
    }

    if (completedCoords.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(completedCoords, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x0ea5e9,
        transparent: true,
        opacity: 0.72,
      });
      toolpathGroup.add(new THREE.LineSegments(geo, mat));
    }

    if (activeCoords.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(activeCoords, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xf97316,
      });
      toolpathGroup.add(new THREE.LineSegments(geo, mat));
    }

    if (travelCoords.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(travelCoords, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.55,
      });
      toolpathGroup.add(new THREE.LineSegments(geo, mat));
    }

    requestRender();
  }, [mode, requestRender, showTravelMoves, toolpathMaxLayer, toolpathPreview]);

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-300/80 bg-slate-950 dark:border-sky-200/15">
      {/* Isolated WebGL stage (no CSS backdrop-filter overlaid on canvas) */}
      <div className="relative h-[430px] w-full md:h-[500px]">
        <div ref={containerRef} className="h-full w-full" />

        {/* Subtle non-overlapping top-left stage info pill */}
        <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2">
          <div className="rounded-xl border border-sky-200/20 bg-slate-950/90 px-2.5 py-1 font-mono text-[11px] text-slate-200">
            {printerProfile.buildVolumeMm.x}×{printerProfile.buildVolumeMm.y}×
            {printerProfile.buildVolumeMm.z} mm ({printerProfile.originMode})
          </div>
          {loadingCount > 0 && (
            <div className="rounded-xl border border-sky-400/35 bg-slate-950/90 px-2.5 py-1 text-[11px] text-sky-300">
              Loading 3D geometry…
            </div>
          )}
          {mode === 'plate' && !validation.valid && (
            <div className="rounded-xl border border-rose-400/45 bg-rose-950/90 px-2.5 py-1 text-[11px] text-rose-200">
              {validation.outOfBoundsIds.length > 0
                ? 'Out of bounds'
                : validation.collisions.length > 0
                  ? `${validation.collisions.length} collision(s)`
                  : 'Check Z-height'}
            </div>
          )}
        </div>

        {contextLost && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/95 p-4 text-center text-xs text-amber-300">
            WebGL context was temporarily suspended by the GPU driver. Switching tabs or resizing will restore it.
          </div>
        )}
      </div>

      {/* Docked CAD Viewport Toolbar below the canvas */}
      <div className="border-t border-slate-800 bg-slate-900/95 px-3 py-2 text-xs text-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {mode === 'plate' && (
              <>
                {(
                  [
                    { id: 'select', label: 'Select', icon: Crosshair },
                    { id: 'translate', label: 'Move', icon: Move },
                    { id: 'rotate', label: 'Rotate', icon: RotateCw },
                    { id: 'scale', label: 'Scale', icon: Scale3d },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = transformMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTransformMode(item.id)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                        active
                          ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                          : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setSnapEnabled((s) => !s)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                    snapEnabled
                      ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-700 bg-slate-800/70 text-slate-400'
                  }`}
                  title="Snap 1mm / 15° / 5%"
                >
                  <Magnet className="h-3.5 w-3.5" />
                  <span>{snapEnabled ? 'Snap On' : 'Snap Off'}</span>
                </button>
              </>
            )}

            <div className="ml-1 flex items-center gap-1 border-l border-slate-700 pl-2">
              <button
                type="button"
                onClick={() => setCameraPreset('iso')}
                className="rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <Box className="mr-1 inline h-3 w-3" />
                Iso
              </button>
              <button
                type="button"
                onClick={() => setCameraPreset('top')}
                className="rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <Eye className="mr-1 inline h-3 w-3" />
                Top
              </button>
              <button
                type="button"
                onClick={() => setCameraPreset('front')}
                className="rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                Front
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {mode === 'plate' && (
              <>
                <button
                  type="button"
                  disabled={!selectedInstanceId}
                  onClick={onDropSelectedToBed}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                  <span>Drop to Bed</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedInstanceId}
                  onClick={onCenterSelected}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  <span>Center</span>
                </button>
                <button
                  type="button"
                  disabled={objects.length === 0}
                  onClick={onAutoArrange}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <Grid2x2 className="h-3.5 w-3.5" />
                  <span>Auto-Arrange</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedInstanceId}
                  onClick={onResetSelectedTransform}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setControlsCollapsed((v) => !v)}
              className="rounded-lg border border-slate-700 bg-slate-800/80 p-1 text-slate-400 hover:text-slate-200"
              title="Toggle numeric inspector hint"
            >
              {controlsCollapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {!controlsCollapsed && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5 text-[11px] text-slate-400">
            <span>
              Drag left mouse to orbit • Right mouse to pan • Scroll to zoom • Click a model to select &amp; transform
            </span>
            <span className="font-mono text-slate-300">
              {mode === 'plate'
                ? `${objects.length} part(s) on plate`
                : `${toolpathPreview?.layerCount ?? 0} layers`}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
