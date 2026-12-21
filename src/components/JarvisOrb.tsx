import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { JarvisState } from '../shared/types';

interface JarvisOrbProps {
  state: JarvisState;
  audioLevel?: number;
  compact?: boolean;
  reducedMotion?: boolean;
  agentPalette?: {
    core: number;
    glow: number;
    secondary: number;
    halo: number;
  };
  agentLabel?: string;
}

const STATE_PALETTES: Record<
  JarvisState,
  { core: number; glow: number; secondary: number; halo: number; speed: number; pulse: number }
> = {
  IDLE: {
    core: 0xe6f8ff,
    glow: 0x38bdf8,
    secondary: 0x0284c7,
    halo: 0x22d3ee,
    speed: 0.34,
    pulse: 0.025,
  },
  LISTENING: {
    core: 0xecfdf5,
    glow: 0x22d3ee,
    secondary: 0x10b981,
    halo: 0x34d399,
    speed: 0.92,
    pulse: 0.06,
  },
  PROCESSING: {
    core: 0xe0f2fe,
    glow: 0x38bdf8,
    secondary: 0x0ea5e9,
    halo: 0x7dd3fc,
    speed: 1.25,
    pulse: 0.048,
  },
  THINKING: {
    core: 0xe0f2fe,
    glow: 0x60a5fa,
    secondary: 0x0284c7,
    halo: 0x38bdf8,
    speed: 1.45,
    pulse: 0.055,
  },
  SPEAKING: {
    core: 0xecfeff,
    glow: 0x34d399,
    secondary: 0x22d3ee,
    halo: 0x6ee7b7,
    speed: 1.05,
    pulse: 0.085,
  },
  EXECUTING: {
    core: 0xfef3c7,
    glow: 0xfbbf24,
    secondary: 0x38bdf8,
    halo: 0xfcd34d,
    speed: 1.55,
    pulse: 0.065,
  },
  ERROR: {
    core: 0xfee2e2,
    glow: 0xf87171,
    secondary: 0xef4444,
    halo: 0xfca5a5,
    speed: 0.55,
    pulse: 0.04,
  },
};

const _targetGlow = new THREE.Color();
const _targetSecondary = new THREE.Color();
const _targetCore = new THREE.Color();
const _targetHalo = new THREE.Color();
const _dummy = new THREE.Object3D();

function createRadialGlowTexture(softness: 'inner' | 'outer'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  if (softness === 'inner') {
    grad.addColorStop(0, 'rgba(240, 252, 255, 0.96)');
    grad.addColorStop(0.2, 'rgba(125, 211, 252, 0.72)');
    grad.addColorStop(0.45, 'rgba(14, 165, 233, 0.24)');
    grad.addColorStop(0.75, 'rgba(2, 132, 199, 0.05)');
    grad.addColorStop(1, 'rgba(0, 18, 48, 0)');
  } else {
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.32)');
    grad.addColorStop(0.35, 'rgba(14, 165, 233, 0.14)');
    grad.addColorStop(0.68, 'rgba(2, 132, 199, 0.035)');
    grad.addColorStop(1, 'rgba(0, 10, 30, 0)');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createParticleDotTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(224, 242, 254, 1)');
  grad.addColorStop(0.4, 'rgba(125, 211, 252, 0.55)');
  grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSegmentedArcRing(
  innerR: number,
  outerR: number,
  segments: number,
  gapRatio: number,
  color: number,
  opacity: number,
  zOffset = 0
): THREE.Group {
  const group = new THREE.Group();
  group.position.z = zOffset;
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const step = (Math.PI * 2) / segments;
  const arcLen = step * (1 - gapRatio);
  for (let i = 0; i < segments; i++) {
    const start = i * step;
    const geo = new THREE.RingGeometry(innerR, outerR, 18, 1, start, arcLen);
    const mesh = new THREE.Mesh(geo, mat);
    group.add(mesh);
  }
  return group;
}

export function JarvisOrb({
  state,
  audioLevel = 0,
  compact = false,
  reducedMotion = false,
  agentPalette,
  agentLabel = 'Jarvis',
}: JarvisOrbProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<JarvisState>(state);
  const audioRef = useRef<number>(audioLevel);
  const reducedRef = useRef<boolean>(reducedMotion);
  const agentPaletteRef = useRef(agentPalette);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    audioRef.current = audioLevel;
  }, [audioLevel]);

  useEffect(() => {
    reducedRef.current = reducedMotion;
  }, [reducedMotion]);

  useEffect(() => {
    agentPaletteRef.current = agentPalette;
  }, [agentPalette]);

  useEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    const isSoftwareGl = (() => {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = Math.max(220, mount.clientWidth || 420);
    const height = Math.max(220, mount.clientHeight || 420);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 40);
    camera.position.set(0, 0, 8.2);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x000000, 0);
    mount.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.85);
    keyLight.position.set(3.5, 4, 6);
    scene.add(keyLight);

    const fillLight = new THREE.HemisphereLight(0x7dd3fc, 0x0c192c, 0.65);
    scene.add(fillLight);

    const rimLight = new THREE.PointLight(0x38bdf8, 14, 16);
    rimLight.position.set(0, 0, 2.8);
    scene.add(rimLight);

    const root = new THREE.Group();
    scene.add(root);

    // 1. Dual layered soft volumetric halos for calm atmospheric depth
    const outerHaloTex = createRadialGlowTexture('outer');
    const outerHaloMat = new THREE.SpriteMaterial({
      map: outerHaloTex,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerHalo = new THREE.Sprite(outerHaloMat);
    outerHalo.position.z = -0.5;
    outerHalo.scale.set(5.6, 5.6, 1);
    root.add(outerHalo);

    const glowTex = createRadialGlowTexture('inner');
    const glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowSprite = new THREE.Sprite(glowMat);
    glowSprite.position.z = -0.1;
    glowSprite.scale.set(3.0, 3.0, 1);
    root.add(glowSprite);

    // 2. Soft incandescent inner nucleus sphere + glass outer shell
    const nucleusGeo = new THREE.SphereGeometry(0.4, 32, 32);
    const nucleusMat = new THREE.MeshBasicMaterial({ color: 0xe6f8ff });
    const nucleus = new THREE.Mesh(nucleusGeo, nucleusMat);
    root.add(nucleus);

    const coreShellGeo = new THREE.SphereGeometry(0.54, 32, 32);
    const coreShellMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.2,
      roughness: 0.14,
      metalness: 0.12,
      clearcoat: 1.0,
      depthWrite: false,
    });
    const coreShell = new THREE.Mesh(coreShellGeo, coreShellMat);
    root.add(coreShell);

    // 3. Inner beveled metallic housing ring
    const innerRingGeo = new THREE.TorusGeometry(0.72, 0.044, 20, 72);
    const innerRingMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.72,
      metalness: 0.9,
      roughness: 0.22,
    });
    const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
    innerRing.position.z = 0.04;
    root.add(innerRing);

    // 4. 10 Refined Arc Reactor electromagnetic coils (slimmer rounded silhouette)
    const coilCount = 10;
    const coilShape = new THREE.Shape();
    coilShape.moveTo(-0.1, -0.17);
    coilShape.lineTo(0.1, -0.17);
    coilShape.quadraticCurveTo(0.13, -0.17, 0.13, -0.14);
    coilShape.lineTo(0.13, 0.14);
    coilShape.quadraticCurveTo(0.13, 0.17, 0.1, 0.17);
    coilShape.lineTo(-0.1, 0.17);
    coilShape.quadraticCurveTo(-0.13, 0.17, -0.13, 0.14);
    coilShape.lineTo(-0.13, -0.14);
    coilShape.quadraticCurveTo(-0.13, -0.17, -0.1, -0.17);
    const coilGeo = new THREE.ExtrudeGeometry(coilShape, {
      depth: 0.1,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.018,
      bevelSegments: 2,
    });
    coilGeo.center();

    const coilMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0284c7,
      emissiveIntensity: 0.68,
      metalness: 0.86,
      roughness: 0.26,
    });
    const coils = new THREE.InstancedMesh(coilGeo, coilMat, coilCount);
    for (let i = 0; i < coilCount; i++) {
      const angle = (i / coilCount) * Math.PI * 2;
      const r = 1.07;
      _dummy.position.set(Math.cos(angle) * r, Math.sin(angle) * r, 0.09);
      _dummy.rotation.set(0, 0, angle + Math.PI / 2);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      coils.setMatrixAt(i, _dummy.matrix);
    }
    coils.instanceMatrix.needsUpdate = true;
    coils.computeBoundingSphere();
    const coilGroup = new THREE.Group();
    coilGroup.add(coils);
    root.add(coilGroup);

    // 5. Recessed dark metallic backing halo behind coils for strong depth contrast
    const backRingGeo = new THREE.TorusGeometry(1.12, 0.12, 16, 72);
    const backRingMat = new THREE.MeshStandardMaterial({
      color: 0x0b1628,
      metalness: 0.88,
      roughness: 0.42,
    });
    const backRing = new THREE.Mesh(backRingGeo, backRingMat);
    backRing.position.z = -0.18;
    root.add(backRing);

    // 6. Refined bezel ring
    const bezelGeo = new THREE.TorusGeometry(1.38, 0.024, 16, 96);
    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x0284c7,
      emissiveIntensity: 0.72,
      metalness: 0.92,
      roughness: 0.18,
    });
    const bezelRing = new THREE.Mesh(bezelGeo, bezelMat);
    bezelRing.position.z = 0.02;
    root.add(bezelRing);

    // 7. Stratified Z-depth segmented holographic arc rings
    const segRingA = createSegmentedArcRing(1.5, 1.66, 8, 0.24, 0x38bdf8, 0.62, 0.16);
    root.add(segRingA);

    const segRingB = createSegmentedArcRing(1.75, 1.83, 16, 0.36, 0x0ea5e9, 0.48, -0.12);
    root.add(segRingB);

    const segRingC = createSegmentedArcRing(1.94, 2.08, 4, 0.32, 0x7dd3fc, 0.32, 0.24);
    root.add(segRingC);

    const segRingD = createSegmentedArcRing(2.24, 2.3, 24, 0.48, 0x22d3ee, 0.4, -0.22);
    root.add(segRingD);

    // 8. Soft orbital tilted accent rings for spatial depth
    const orbitalAGeo = new THREE.TorusGeometry(2.12, 0.01, 10, 120);
    const orbitalAMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.26,
    });
    const orbitalA = new THREE.Mesh(orbitalAGeo, orbitalAMat);
    orbitalA.rotation.set(0.55, -0.32, 0);
    root.add(orbitalA);

    const orbitalBGeo = new THREE.TorusGeometry(2.38, 0.008, 10, 120);
    const orbitalBMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.2,
    });
    const orbitalB = new THREE.Mesh(orbitalBGeo, orbitalBMat);
    orbitalB.rotation.set(-0.48, 0.44, 0);
    root.add(orbitalB);

    // 9. Outer calm thin reticle ring
    const outerThinGeo = new THREE.TorusGeometry(2.54, 0.012, 12, 128);
    const outerThinMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.36,
    });
    const outerThin = new THREE.Mesh(outerThinGeo, outerThinMat);
    root.add(outerThin);

    // 10. Instanced subtle degree ticks (72)
    const tickCount = 72;
    const tickGeo = new THREE.BoxGeometry(0.016, 0.11, 0.008);
    const tickMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.55,
    });
    const ticks = new THREE.InstancedMesh(tickGeo, tickMat, tickCount);
    for (let i = 0; i < tickCount; i++) {
      const angle = (i / tickCount) * Math.PI * 2;
      const major = i % 6 === 0;
      const r = 2.43;
      _dummy.position.set(Math.cos(angle) * r, Math.sin(angle) * r, 0.03);
      _dummy.rotation.set(0, 0, angle + Math.PI / 2);
      _dummy.scale.set(major ? 1.55 : 0.72, major ? 1.35 : 0.55, 1);
      _dummy.updateMatrix();
      ticks.setMatrixAt(i, _dummy.matrix);
    }
    ticks.instanceMatrix.needsUpdate = true;
    ticks.computeBoundingSphere();
    const tickGroup = new THREE.Group();
    tickGroup.add(ticks);
    root.add(tickGroup);

    // 11. Subtle ambient floating energy dust particles in orbital shell
    const particleCount = 110;
    const particlePositions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i++) {
      // Deterministic golden-angle distribution for clean balanced spread
      const angle = i * 2.3999632;
      const rad = 1.55 + ((i * 73) % 100) / 72;
      const z = Math.sin(i * 1.7) * 0.9;
      particlePositions[i * 3] = Math.cos(angle) * rad;
      particlePositions[i * 3 + 1] = Math.sin(angle) * rad;
      particlePositions[i * 3 + 2] = z;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
    const particleTex = createParticleDotTexture();
    const particleMat = new THREE.PointsMaterial({
      map: particleTex,
      color: 0x7dd3fc,
      size: 0.085,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const particles = new THREE.Points(particleGeo, particleMat);
    root.add(particles);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const resizeObserver = new ResizeObserver(() => {
      if (!mount) return;
      const nextW = Math.max(200, mount.clientWidth);
      const nextH = Math.max(200, mount.clientHeight);
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH);
      renderer.render(scene, camera);
    });
    resizeObserver.observe(mount);

    let disposed = false;
    let frameId = 0;
    let elapsed = 0;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 85);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const delta = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += delta;

      const basePalette = STATE_PALETTES[stateRef.current] ?? STATE_PALETTES.IDLE;
      const customPalette = agentPaletteRef.current;
      const useAgentTint =
        Boolean(customPalette) &&
        stateRef.current !== 'ERROR' &&
        stateRef.current !== 'EXECUTING';
      const activeCore = useAgentTint && customPalette ? customPalette.core : basePalette.core;
      const activeGlow = useAgentTint && customPalette ? customPalette.glow : basePalette.glow;
      const activeSecondary =
        useAgentTint && customPalette ? customPalette.secondary : basePalette.secondary;
      const activeHalo = useAgentTint && customPalette ? customPalette.halo : basePalette.halo;

      const speedMul = reducedRef.current ? 0.1 : basePalette.speed;
      const audioBoost = audioRef.current * 0.2;

      _targetCore.setHex(activeCore);
      _targetGlow.setHex(activeGlow);
      _targetSecondary.setHex(activeSecondary);
      _targetHalo.setHex(activeHalo);

      const lerpAlpha = Math.min(1, delta * 3.8);
      nucleusMat.color.lerp(_targetCore, lerpAlpha);
      coreShellMat.color.lerp(_targetGlow, lerpAlpha);
      innerRingMat.emissive.lerp(_targetGlow, lerpAlpha);
      coilMat.emissive.lerp(_targetGlow, lerpAlpha);
      bezelMat.emissive.lerp(_targetSecondary, lerpAlpha);
      tickMat.color.lerp(_targetHalo, lerpAlpha);
      orbitalAMat.color.lerp(_targetHalo, lerpAlpha);
      orbitalBMat.color.lerp(_targetGlow, lerpAlpha);
      particleMat.color.lerp(_targetHalo, lerpAlpha);
      rimLight.color.lerp(_targetGlow, lerpAlpha);
      glowMat.color.lerp(_targetGlow, lerpAlpha);
      outerHaloMat.color.lerp(_targetHalo, lerpAlpha);

      // Gentle breathing energy pulse
      const pulseScale = 1 + Math.sin(elapsed * 2.1) * basePalette.pulse + audioBoost;
      nucleus.scale.setScalar(THREE.MathUtils.damp(nucleus.scale.x, pulseScale, 6, delta));
      const shellScale = 1 + Math.sin(elapsed * 1.6 + 0.6) * (basePalette.pulse * 0.9) + audioBoost * 1.1;
      coreShell.scale.setScalar(THREE.MathUtils.damp(coreShell.scale.x, shellScale, 5, delta));

      const targetGlowScale = 3.0 + Math.sin(elapsed * 1.8) * 0.16 + audioBoost * 1.2;
      const nextGlow = THREE.MathUtils.damp(glowSprite.scale.x, targetGlowScale, 5, delta);
      glowSprite.scale.set(nextGlow, nextGlow, 1);

      const targetHaloScale = 5.25 + Math.sin(elapsed * 1.1) * 0.24 + audioBoost * 1.5;
      const nextHalo = THREE.MathUtils.damp(outerHalo.scale.x, targetHaloScale, 4, delta);
      outerHalo.scale.set(nextHalo, nextHalo, 1);

      // Gentle spatial depth tilt so concentric rings show real 3D relief
      const tiltMul = reducedRef.current ? 0 : 1;
      root.rotation.x = THREE.MathUtils.damp(
        root.rotation.x,
        Math.sin(elapsed * 0.42) * 0.095 * tiltMul,
        3.2,
        delta
      );
      root.rotation.y = THREE.MathUtils.damp(
        root.rotation.y,
        Math.cos(elapsed * 0.31) * 0.11 * tiltMul,
        3.2,
        delta
      );

      coilGroup.rotation.z += delta * 0.18 * speedMul;
      segRingA.rotation.z -= delta * 0.26 * speedMul;
      segRingB.rotation.z += delta * 0.21 * speedMul;
      segRingC.rotation.z -= delta * 0.13 * speedMul;
      segRingD.rotation.z += delta * 0.15 * speedMul;
      tickGroup.rotation.z -= delta * 0.06 * speedMul;
      orbitalA.rotation.z += delta * 0.11 * speedMul;
      orbitalB.rotation.z -= delta * 0.09 * speedMul;
      particles.rotation.z += delta * 0.055 * speedMul;
      particles.rotation.y = Math.sin(elapsed * 0.18) * 0.12 * tiltMul;

      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      envTex.dispose();
      glowTex.dispose();
      glowMat.dispose();
      outerHaloTex.dispose();
      outerHaloMat.dispose();
      particleTex.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      nucleusGeo.dispose();
      nucleusMat.dispose();
      coreShellGeo.dispose();
      coreShellMat.dispose();
      innerRingGeo.dispose();
      innerRingMat.dispose();
      coilGeo.dispose();
      coilMat.dispose();
      backRingGeo.dispose();
      backRingMat.dispose();
      bezelGeo.dispose();
      bezelMat.dispose();
      orbitalAGeo.dispose();
      orbitalAMat.dispose();
      orbitalBGeo.dispose();
      orbitalBMat.dispose();
      outerThinGeo.dispose();
      outerThinMat.dispose();
      tickGeo.dispose();
      tickMat.dispose();
      [segRingA, segRingB, segRingC, segRingD].forEach((grp) => {
        grp.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.geometry.dispose();
            if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
            else child.material.dispose();
          }
        });
      });
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="jarvis-orb"
      data-state={state}
      data-compact={compact ? 'true' : 'false'}
      className={`${
        reducedMotion ? '' : 'transition-all duration-500 ease-out '
      }${
        compact
          ? 'h-44 w-44 sm:h-48 sm:w-48 shrink-0'
          : 'h-[280px] w-full max-w-[400px] sm:h-[320px] xl:h-[350px]'
      }`}
      aria-label={`${agentLabel} core in ${state} state`}
    />
  );
}
