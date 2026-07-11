import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type {
  ArmyId,
  BattleEvent,
  BattleResult,
  LoadoutDefinition,
  TerrainDefinition,
  TerrainObstacle,
  UnitDefinition,
} from "../domain/battle";
import type { ContentRegistry } from "../domain/content";
import { seedToUint } from "../simulation/rng";
import { terrainHeightAt, terrainNoise2D } from "../simulation/terrain";
import {
  URBAN_HORIZONTAL_ROADS,
  URBAN_ROAD_WIDTH,
  URBAN_SIDEWALK_WIDTH,
  URBAN_VERTICAL_ROADS,
} from "../simulation/urbanLayout";
import {
  TERRAIN_VISUAL_VERSION,
  buildTerrainVisualPlan,
  getTerrainVisualStyle,
  type TerrainVisualGeometry,
} from "./terrainVisuals";
import { allUnitStatesAt, type PlaybackUnitState } from "./timelinePlayer";
import {
  clampBattleCameraTarget,
  computeBattleCameraFocus,
  getBattleCameraOrbitLimits,
  resolveBattleCameraPreset,
  type BattleCameraFocus,
  type BattleCameraSubject,
  type CameraPresetId,
  type CameraTargetBounds,
  type ResolvedBattleCameraPreset,
} from "./battleCamera";

type SceneOptions = {
  onSelectUnit: (unitId: string) => void;
  onCameraInteraction?: () => void;
  developerMode: boolean;
};

type RenderableObject = THREE.Object3D & {
  geometry?: THREE.BufferGeometry;
  material?: THREE.Material | THREE.Material[];
};

type ResourceTracker = {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<object>;
};

type UnitMaterials = {
  primary: THREE.MeshStandardMaterial;
  secondary: THREE.MeshStandardMaterial;
  accent: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  light: THREE.MeshStandardMaterial;
  skin: THREE.MeshStandardMaterial;
  leather: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  energy: THREE.MeshStandardMaterial;
};

type TeamTagMaterials = {
  banner: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
};

type UnitMarkerGeometries = {
  ring: THREE.TorusGeometry;
  selectionRing: THREE.TorusGeometry;
};

type CameraTransition = {
  preset: CameraPresetId;
  startedAt: number;
  duration: number;
  fromPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  fromFieldOfView: number;
  toPosition: THREE.Vector3;
  toTarget: THREE.Vector3;
  toFieldOfView: number;
};

type LiveCameraFrame = {
  resolved: ResolvedBattleCameraPreset;
  subjectIds: string[];
  subjectArmyIds: ArmyId[];
  liveFocus: BattleCameraFocus;
  armyCounts: Record<ArmyId, number>;
  inactiveSubjectCount: number;
};

type TerrainTextureSpec = {
  base: string;
  accents: string[];
  bumpBase: string;
  roughBase: string;
  seed: number;
  horizon: string;
};

export type BattleSceneDiagnostics = {
  terrainId: string;
  visualVersion: number;
  render: {
    calls: number;
    triangles: number;
    lines: number;
    points: number;
    cpuMs: number;
  };
  memory: {
    geometries: number;
    textures: number;
    programs: number;
  };
  scene: {
    meshes: number;
    instancedMeshes: number;
    instances: number;
    uniqueGeometries: number;
    uniqueMaterials: number;
  };
  terrain: {
    plannedInstances: number;
    realizedBatches: number;
  };
  playback: {
    time: number;
    duration: number;
    resultHash: string;
  };
  camera: {
    view: CameraPresetId | "custom";
    position: { x: number; y: number; z: number };
    target: { x: number; y: number; z: number };
    distance: number;
    elevationDegrees: number;
    fieldOfView: number;
    minDistance: number;
    maxDistance: number;
    focusedUnitId: string | null;
    selectedUnitPosition: { x: number; y: number; z: number } | null;
    transitioning: boolean;
    liveFocus: BattleCameraFocus & { armyCounts: Record<ArmyId, number> };
    framing: {
      subjectCount: number;
      inactiveSubjectCount: number;
      visibleSubjectCount: number;
      visibleArmyCounts: Record<ArmyId, number>;
      focus: BattleCameraFocus;
    };
  };
  units: {
    total: number;
    modelVariants: number;
    minimumSourceParts: number;
    maximumSourceParts: number;
    maximumRenderMeshes: number;
    selectedSourceParts: number | null;
    selectionEvents: number;
  };
};

type TeamVisualStyle = {
  banner: string;
  ring: string;
  trim: string;
};

type ShotEffectParts = {
  core: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  glow: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  muzzle: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  impact: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
};

type ShotEffect = THREE.Group & {
  userData: { parts: ShotEffectParts };
};

type ExplosionEffectParts = {
  core: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  shell: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  smoke: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
};

type ExplosionEffect = THREE.Group & {
  userData: { parts: ExplosionEffectParts };
};

type BloodEffectParts = {
  decal: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
};

type BloodEffect = THREE.Group & {
  userData: { parts: BloodEffectParts };
};

type SparkEffectParts = {
  flash: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
};

type SparkEffect = THREE.Group & {
  userData: { parts: SparkEffectParts };
};

type ScorchEffect = THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;

const TERRAIN_TEXTURE_SIZE = 768;
const SKY_TEXTURE_SIZE = 256;
const SHOT_VISUAL_SECONDS = 0.18;
const EXPLOSION_VISUAL_SECONDS = 0.52;
const MELEE_VISUAL_SECONDS = 0.16;
const HIT_FLASH_SECONDS = 0.24;
const FALL_ANIMATION_SECONDS = 0.55;
const CAMERA_TRANSITION_MS = 520;
const CAMERA_TRACKING_HALF_LIFE_SECONDS = 0.45;
const CAMERA_TRACKING_ZOOM_OUT_HALF_LIFE_SECONDS = 0.3;
const CAMERA_TRACKING_ZOOM_IN_HALF_LIFE_SECONDS = 1.8;
const CAMERA_TRACKING_SEEK_THRESHOLD_SECONDS = 1.25;
const CAMERA_TRACKING_DEAD_ZONE_MIN = 1.5;
const CAMERA_TRACKING_DEAD_ZONE_RADIUS_FACTOR = 0.015;
const CAMERA_TRACKING_ZOOM_OUT_FACTOR = 1.04;
const CAMERA_TRACKING_ZOOM_IN_FACTOR = 0.82;
const TACTICAL_CAMERA_SUBJECT_LIMIT = 28;
const CINEMATIC_CAMERA_SUBJECT_LIMIT = 14;
const CINEMATIC_CAMERA_CONTACT_SPAN = 38;
const TACTICAL_CAMERA_FRAME_PADDING = 1.12;
const UNIT_SELECTION_DRAG_THRESHOLD_PX = 6;
const MAX_SCORCH_DECALS = 18;
const MAX_BLOOD_DECALS = 44;
const SCORCH_VISUAL_SECONDS = 36;
const BLOOD_VISUAL_SECONDS = 24;
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const PLANE_NORMAL_AXIS = new THREE.Vector3(0, 0, 1);
const MARKER_COLOR_ROUTING = new THREE.Color("#f59e0b");
const MARKER_COLOR_DOWNED = new THREE.Color("#9ca3af");

const createCapsuleBetween = (
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  meshMaterial: THREE.Material,
): THREE.Mesh => {
  const direction = end.clone().sub(start);
  const length = direction.length();
  const mesh = polishedMesh(
    new THREE.CapsuleGeometry(radius, Math.max(radius * 0.5, length - radius * 2), 5, 8),
    meshMaterial,
  );
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP_AXIS, direction.normalize());
  return mesh;
};

const cameraTrackingBlendAlpha = (elapsedSeconds: number, halfLifeSeconds: number): number =>
  1 - 2 ** (-Math.max(0, elapsedSeconds) / halfLifeSeconds);

const lastEventIndexAtOrBefore = (events: BattleEvent[], time: number): number => {
  let low = 0;
  let high = events.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (events[mid]!.time <= time) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
};

const terrainTextureSpecs: Record<string, TerrainTextureSpec> = {
  open_field: {
    base: "#697b4e",
    accents: ["#778757", "#566943", "#81734e", "#a69a70"],
    bumpBase: "#a7a7a7",
    roughBase: "#e6e6e6",
    seed: 12713,
    horizon: "#5b7550",
  },
  forest: {
    base: "#3d5536",
    accents: ["#506a43", "#31482f", "#6d5d42", "#84724e"],
    bumpBase: "#868686",
    roughBase: "#e8e8e8",
    seed: 28349,
    horizon: "#46653f",
  },
  urban_blocks: {
    base: "#696967",
    accents: ["#555a60", "#8f9294", "#3d3d3e", "#b8b7b3"],
    bumpBase: "#949494",
    roughBase: "#c7c7c7",
    seed: 39461,
    horizon: "#5b6068",
  },
  rocky_hills: {
    base: "#756f66",
    accents: ["#8c8378", "#5f5c57", "#9f9689", "#545a5d"],
    bumpBase: "#8c8c8c",
    roughBase: "#dddddd",
    seed: 51973,
    horizon: "#6d675b",
  },
};

const teamVisuals = {
  A: {
    banner: "#2f6f8f",
    ring: "#70a7bf",
    trim: "#d6e4e8",
  },
  B: {
    banner: "#a34f43",
    ring: "#c7897f",
    trim: "#eadbd5",
  },
} satisfies Record<ArmyId, TeamVisualStyle>;

const color = (value: string): THREE.Color => new THREE.Color(value);

const isTexture = (value: unknown): value is THREE.Texture => value instanceof THREE.Texture;

const polishedMesh = (
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
): THREE.Mesh => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
};

const createCurvedPanelGeometry = (
  width: number,
  height: number,
  depth: number,
  curve: number,
): THREE.BoxGeometry => {
  const geometry = new RoundedBoxGeometry(width, height, depth, 2, Math.min(width, height) * 0.055);
  const positions = geometry.getAttribute("position");
  const halfWidth = width / 2;
  for (let index = 0; index < positions.count; index += 1) {
    const normalizedX = positions.getX(index) / halfWidth;
    positions.setZ(index, positions.getZ(index) + curve * (1 - normalizedX * normalizedX));
  }
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
};

const seededRandom = (initialSeed: number): (() => number) => {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
};

const randomBetweenSeeded = (random: () => number, min: number, max: number): number =>
  min + (max - min) * random();

const material = (
  value: string,
  options: {
    roughness?: number;
    metalness?: number;
    emissive?: string;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
    side?: THREE.Side;
  } = {},
): THREE.MeshStandardMaterial => {
  const parameters: THREE.MeshStandardMaterialParameters = {
    color: color(value),
    roughness: options.roughness ?? 0.66,
    metalness: options.metalness ?? 0.04,
    emissive: options.emissive ? color(options.emissive) : "#000000",
    emissiveIntensity: options.emissiveIntensity ?? 0,
  };
  if (options.transparent !== undefined) {
    parameters.transparent = options.transparent;
  }
  if (options.opacity !== undefined) {
    parameters.opacity = options.opacity;
  }
  if (options.side !== undefined) {
    parameters.side = options.side;
  }
  return new THREE.MeshStandardMaterial(parameters);
};

const createBattlefieldTexture = (
  terrainId: string,
  kind: "color" | "bump",
): THREE.CanvasTexture => {
  const spec = terrainTextureSpecs[terrainId];
  if (!spec) {
    throw new Error(`Missing terrain texture spec '${terrainId}'`);
  }
  const canvas = document.createElement("canvas");
  canvas.width = TERRAIN_TEXTURE_SIZE;
  canvas.height = TERRAIN_TEXTURE_SIZE;
  const context = canvas.getContext("2d");
  if (!context) {
    return new THREE.CanvasTexture(canvas);
  }

  const random = seededRandom(spec.seed + (kind === "bump" ? 877 : 0));
  context.fillStyle = kind === "bump" ? spec.bumpBase : spec.base;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const drawScatter = (count: number, maxRadius: number): void => {
    for (let index = 0; index < count; index += 1) {
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      const radius = 1 + random() * maxRadius;
      context.globalAlpha = 0.07 + random() * 0.14;
      context.fillStyle =
        kind === "bump"
          ? `rgb(${95 + random() * 80}, ${95 + random() * 80}, ${95 + random() * 80})`
          : spec.accents[index % spec.accents.length]!;
      context.beginPath();
      context.ellipse(x, y, radius * (1.2 + random()), radius, random() * Math.PI, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  };

  const drawMacroPatches = (count: number, maxRadius: number): void => {
    for (let index = 0; index < count; index += 1) {
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      const radiusX = maxRadius * (0.35 + random() * 0.65);
      const radiusY = radiusX * (0.38 + random() * 0.55);
      const rotation = random() * Math.PI;
      context.globalAlpha = 0.035 + random() * 0.055;
      context.fillStyle =
        kind === "bump"
          ? `rgb(${105 + random() * 60}, ${105 + random() * 60}, ${105 + random() * 60})`
          : spec.accents[index % spec.accents.length]!;
      for (const offsetX of [-canvas.width, 0, canvas.width]) {
        for (const offsetY of [-canvas.height, 0, canvas.height]) {
          context.beginPath();
          context.ellipse(x + offsetX, y + offsetY, radiusX, radiusY, rotation, 0, Math.PI * 2);
          context.fill();
        }
      }
    }
    context.globalAlpha = 1;
  };

  if (terrainId === "urban_blocks") {
    drawMacroPatches(22, 92);
    context.lineWidth = kind === "bump" ? 2 : 1;
    for (let offset = 0; offset <= canvas.width; offset += 64) {
      context.globalAlpha = 0.18;
      context.strokeStyle = kind === "bump" ? "#777777" : "#3f3f46";
      context.beginPath();
      context.moveTo(offset, 0);
      context.lineTo(offset + random() * 8 - 4, canvas.height);
      context.moveTo(0, offset);
      context.lineTo(canvas.width, offset + random() * 8 - 4);
      context.stroke();
    }
    drawScatter(260, 5);
    for (let index = 0; index < 18; index += 1) {
      context.globalAlpha = kind === "bump" ? 0.16 : 0.24;
      context.strokeStyle = kind === "bump" ? "#5e5e5e" : "#27272a";
      context.lineWidth = 1 + random() * 2;
      context.beginPath();
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      context.moveTo(x, y);
      context.bezierCurveTo(
        x + random() * 42 - 21,
        y + random() * 30 - 15,
        x + random() * 74 - 37,
        y + random() * 52 - 26,
        x + random() * 100 - 50,
        y + random() * 82 - 41,
      );
      context.stroke();
    }
  } else if (terrainId === "rocky_hills") {
    drawMacroPatches(28, 132);
    drawScatter(360, 9);
    for (let index = 0; index < 20; index += 1) {
      context.globalAlpha = kind === "bump" ? 0.2 : 0.16;
      context.strokeStyle =
        kind === "bump" ? "#b5b5b5" : spec.accents[index % spec.accents.length]!;
      context.lineWidth = 1 + random() * 3;
      context.beginPath();
      const y = random() * canvas.height;
      context.moveTo(0, y);
      for (let x = 0; x <= canvas.width; x += 64) {
        context.lineTo(x, y + Math.sin((x + index * 17) * 0.024) * (8 + random() * 7));
      }
      context.stroke();
    }
  } else if (terrainId === "forest") {
    drawMacroPatches(30, 108);
    drawScatter(700, 5);
    for (let index = 0; index < 48; index += 1) {
      context.globalAlpha = kind === "bump" ? 0.16 : 0.13;
      context.strokeStyle = kind === "bump" ? "#656565" : "#3f2f18";
      context.lineWidth = 2 + random() * 5;
      context.beginPath();
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      context.moveTo(x, y);
      context.lineTo(x + random() * 60 - 30, y + random() * 44 - 22);
      context.stroke();
    }
  } else {
    drawMacroPatches(24, 138);
    drawScatter(420, 7);
    for (let index = 0; index < 48; index += 1) {
      context.globalAlpha = kind === "bump" ? 0.12 : 0.14;
      context.strokeStyle = kind === "bump" ? "#b5b5b5" : spec.accents[index % 2]!;
      context.lineWidth = 1 + random() * 2;
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + random() * 22 - 11, y + 6 + random() * 18);
      context.stroke();
    }
  }

  context.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = kind === "color" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
};

const createBattlefieldRoughnessTexture = (terrainId: string): THREE.CanvasTexture => {
  const spec = terrainTextureSpecs[terrainId];
  if (!spec) {
    throw new Error(`Missing terrain texture spec '${terrainId}'`);
  }
  const canvas = document.createElement("canvas");
  canvas.width = TERRAIN_TEXTURE_SIZE;
  canvas.height = TERRAIN_TEXTURE_SIZE;
  const context = canvas.getContext("2d");
  if (!context) {
    return new THREE.CanvasTexture(canvas);
  }
  const random = seededRandom(spec.seed + 1731);
  context.fillStyle = spec.roughBase;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const markCount = terrainId === "urban_blocks" ? 360 : terrainId === "forest" ? 520 : 420;
  for (let index = 0; index < markCount; index += 1) {
    const shade =
      terrainId === "urban_blocks"
        ? 140 + Math.floor(random() * 90)
        : 180 + Math.floor(random() * 70);
    const radius = 1 + random() * (terrainId === "rocky_hills" ? 12 : 8);
    context.globalAlpha = 0.05 + random() * 0.12;
    context.fillStyle = `rgb(${shade}, ${shade}, ${shade})`;
    context.beginPath();
    context.ellipse(
      random() * canvas.width,
      random() * canvas.height,
      radius * (0.7 + random() * 1.5),
      radius,
      random() * Math.PI,
      0,
      Math.PI * 2,
    );
    context.fill();
  }
  context.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
};

const createSkyTexture = (terrainId: string): THREE.CanvasTexture => {
  const visualStyle = getTerrainVisualStyle(terrainId);
  const canvas = document.createElement("canvas");
  canvas.width = SKY_TEXTURE_SIZE;
  canvas.height = SKY_TEXTURE_SIZE;
  const context = canvas.getContext("2d");
  if (!context) {
    return new THREE.CanvasTexture(canvas);
  }

  const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
  for (const [offset, value] of visualStyle.skyStops) {
    gradient.addColorStop(offset, value);
  }
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const random = seededRandom(90210);
  context.globalAlpha = 0.08;
  context.strokeStyle = visualStyle.cloudColor;
  for (let index = 0; index < 18; index += 1) {
    const y = random() * canvas.height * 0.58;
    const x = random() * canvas.width;
    context.lineWidth = 1 + random() * 2;
    context.beginPath();
    context.moveTo(x, y);
    context.bezierCurveTo(
      x + 12 + random() * 28,
      y - 3 + random() * 6,
      x + 48 + random() * 44,
      y - 4 + random() * 8,
      x + 86 + random() * 70,
      y,
    );
    context.stroke();
  }
  context.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
};

export class BattleScene {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 2000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly unitGroups = new Map<string, THREE.Group>();
  private readonly unitMarkers = new Map<string, THREE.Group>();
  private readonly unitModelTemplates = new Map<string, THREE.Group>();
  private readonly unitMaterialSets = new Map<string, UnitMaterials>();
  private readonly teamTagMaterialSets = new Map<ArmyId, TeamTagMaterials>();
  private readonly unitMarkerGeometrySets = new Map<string, UnitMarkerGeometries>();
  private readonly effectGroup = new THREE.Group();
  private readonly debugGroup = new THREE.Group();
  private readonly terrainVisualGeometries = new Map<TerrainVisualGeometry, THREE.BufferGeometry>();
  private readonly terrainObstacleGeometries = new Map<string, THREE.BufferGeometry>();
  private readonly terrainMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly shotCoreGeometry = new THREE.CylinderGeometry(0.035, 0.035, 1, 8);
  private readonly shotGlowGeometry = new THREE.CylinderGeometry(0.085, 0.085, 1, 8);
  private readonly shotMuzzleGeometry = new THREE.SphereGeometry(0.28, 8, 6);
  private readonly explosionCoreGeometry = new THREE.SphereGeometry(1.15, 14, 10);
  private readonly explosionShellGeometry = new THREE.SphereGeometry(1, 18, 12);
  private readonly shockRingGeometry = new THREE.TorusGeometry(1, 0.04, 8, 48);
  private readonly smokeGeometry = new THREE.SphereGeometry(1.2, 12, 8);
  private readonly bloodDecalGeometry = new THREE.CircleGeometry(1, 18);
  private readonly bloodDecalMaterial = new THREE.MeshBasicMaterial({
    color: "#6f342d",
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  private readonly scorchMaterial = new THREE.MeshBasicMaterial({
    color: "#2f2b27",
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
  });
  private readonly shotEffectPool: ShotEffect[] = [];
  private readonly explosionEffectPool: ExplosionEffect[] = [];
  private readonly bloodEffectPool: BloodEffect[] = [];
  private readonly sparkEffectPool: SparkEffect[] = [];
  private readonly scorchEffectPool: ScorchEffect[] = [];
  private readonly effectEvents: BattleEvent[] = [];
  private readonly decalEvents: BattleEvent[] = [];
  private readonly scorchEvents: BattleEvent[] = [];
  private readonly unitDeathTime = new Map<string, number>();
  private readonly unitDownTime = new Map<string, number>();
  private readonly unitHitTimes = new Map<string, number[]>();
  private selectedUnitId: string | null = null;
  private activeCameraPreset: CameraPresetId | "custom" = "overview";
  private cameraTransition: CameraTransition | null = null;
  private controlsInteractionActive = false;
  private pendingSelection:
    | {
        pointerId: number;
        startX: number;
        startY: number;
        cancelled: boolean;
      }
    | undefined;
  private selectionEventCount = 0;
  private cameraTargetBounds: CameraTargetBounds;
  private cameraInitialized = false;
  private liveCameraFrame: LiveCameraFrame | null = null;
  private lastCameraTrackingTime: number | null = null;
  private lastCameraTrackingFrameAt: number | null = null;
  private readonly cameraFollowTarget = new THREE.Vector3();
  private readonly cameraFollowDelta = new THREE.Vector3();
  private readonly cameraTrackingTarget = new THREE.Vector3();
  private readonly cameraTrackingDirection = new THREE.Vector3();
  private readonly cameraProjectionPoint = new THREE.Vector3();
  private terrainVisualInstanceCount = 0;
  private readonly effectStart = new THREE.Vector3();
  private readonly effectEnd = new THREE.Vector3();
  private readonly effectMidpoint = new THREE.Vector3();
  private readonly effectDirection = new THREE.Vector3();
  private readonly effectQuaternion = new THREE.Quaternion();
  private readonly resizeObserver: ResizeObserver;
  private animationFrame = 0;
  private currentTime = 0;
  private contextLost = false;
  private developerMode: boolean;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly result: BattleResult,
    private readonly registry: ContentRegistry,
    private readonly options: SceneOptions,
  ) {
    this.developerMode = options.developerMode;
    this.debugGroup.visible = this.developerMode;
    this.cameraTargetBounds = resolveBattleCameraPreset({
      preset: "overview",
      terrainSize: result.runtimeTerrain.definition.size,
      aspect: 1,
    }).targetBounds;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
    this.renderer.setClearColor("#bfdbfe");
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = false;
    const initialOrbit = getBattleCameraOrbitLimits(result.runtimeTerrain.definition.size, 1);
    this.controls.minDistance = initialOrbit.minDistance;
    this.controls.maxDistance = initialOrbit.maxDistance;
    this.controls.minPolarAngle = initialOrbit.minPolarAngle;
    this.controls.maxPolarAngle = initialOrbit.maxPolarAngle;
    this.controls.target.set(0, 4, 0);
    this.controls.addEventListener("start", this.handleControlsStart);
    this.controls.addEventListener("change", this.handleControlsChange);
    this.controls.addEventListener("end", this.handleControlsEnd);
    this.scene.add(this.effectGroup);
    this.scene.add(this.debugGroup);
    this.buildEventIndexes();
    this.configureScene();
    this.createTerrain();
    this.createUnits();
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerUp);
    canvas.addEventListener("pointercancel", this.handlePointerCancel);
    canvas.addEventListener("webglcontextlost", this.handleContextLost);
    canvas.addEventListener("webglcontextrestored", this.handleContextRestored);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    this.resize();
    this.applyCameraPreset("overview", true);
  }

  setDeveloperMode(enabled: boolean): void {
    if (this.developerMode === enabled) {
      return;
    }
    this.developerMode = enabled;
    this.debugGroup.visible = enabled;
    this.syncUnits(this.currentTime);
    this.requestRender();
  }

  setSelectedUnit(unitId: string | null): void {
    if (this.selectedUnitId === unitId) {
      return;
    }
    this.selectedUnitId = unitId;
    this.syncUnits(this.currentTime);
    if (this.activeCameraPreset === "selected" && unitId) {
      this.applyCameraPreset(this.activeCameraPreset, false);
    }
    this.requestRender();
  }

  setCameraPreset(preset: CameraPresetId): void {
    this.applyCameraPreset(preset, false);
  }

  private buildEventIndexes(): void {
    for (const event of this.result.timeline.events) {
      if (
        event.type === "shot_fired" ||
        event.type === "explosion" ||
        event.type === "melee_attack"
      ) {
        this.effectEvents.push(event);
      }
      if (
        (event.type === "death" || event.type === "wound" || event.type === "unit_down") &&
        event.position
      ) {
        this.decalEvents.push(event);
      }
      if (event.type === "explosion" && event.position) {
        this.scorchEvents.push(event);
      }
      if (
        event.type === "death" &&
        event.targetUnitId &&
        !this.unitDeathTime.has(event.targetUnitId)
      ) {
        this.unitDeathTime.set(event.targetUnitId, event.time);
      }
      if (
        event.type === "unit_down" &&
        event.targetUnitId &&
        !this.unitDownTime.has(event.targetUnitId)
      ) {
        this.unitDownTime.set(event.targetUnitId, event.time);
      }
      if (
        (event.type === "projectile_hit" ||
          event.type === "melee_attack" ||
          event.type === "wound") &&
        event.targetUnitId
      ) {
        const hits = this.unitHitTimes.get(event.targetUnitId);
        if (hits) {
          hits.push(event.time);
        } else {
          this.unitHitTimes.set(event.targetUnitId, [event.time]);
        }
      }
    }
  }

  private recentHitAge(unitId: string, time: number): number {
    const hits = this.unitHitTimes.get(unitId);
    if (!hits || hits.length === 0) {
      return Number.POSITIVE_INFINITY;
    }
    let low = 0;
    let high = hits.length - 1;
    let index = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (hits[mid]! <= time) {
        index = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return index < 0 ? Number.POSITIVE_INFINITY : time - hits[index]!;
  }

  setTime(time: number): void {
    this.currentTime = time;
    this.syncUnits(time);
    this.syncEffects(time);
    this.requestRender();
  }

  captureScreenshot(): string {
    if (!this.disposed && !this.contextLost) {
      this.controls.update();
      this.renderScene();
    }
    return this.canvas.toDataURL("image/png");
  }

  getDiagnostics(): BattleSceneDiagnostics {
    if (this.disposed || this.contextLost) {
      throw new Error("Battle scene diagnostics are unavailable after disposal or context loss.");
    }
    const startedAt = performance.now();
    const previousInfoAutoReset = this.renderer.info.autoReset;
    this.renderer.info.autoReset = true;
    this.renderer.info.reset();
    this.controls.update();
    this.renderScene();
    const cpuMs = performance.now() - startedAt;
    const renderInfo = { ...this.renderer.info.render };
    this.renderer.info.autoReset = previousInfoAutoReset;
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    let meshes = 0;
    let instancedMeshes = 0;
    let instances = 0;
    let realizedBatches = 0;
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) {
        return;
      }
      const mesh = object as RenderableObject;
      if (!mesh.geometry || !mesh.material) {
        return;
      }
      meshes += 1;
      geometries.add(mesh.geometry);
      const objectMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const objectMaterial of objectMaterials) {
        materials.add(objectMaterial);
      }
      if (object instanceof THREE.InstancedMesh) {
        instancedMeshes += 1;
        instances += object.count;
      }
      if (object.userData.terrainVisualLayer) {
        realizedBatches += 1;
      }
    });
    const selectedGroup = this.selectedUnitId
      ? this.unitGroups.get(this.selectedUnitId)
      : undefined;
    const modelVariants = new Set<string>();
    let minimumSourceParts = Number.POSITIVE_INFINITY;
    let maximumSourceParts = 0;
    let maximumRenderMeshes = 0;
    for (const group of this.unitGroups.values()) {
      const modelVariant = group.userData.modelVariant as string | undefined;
      if (modelVariant) {
        modelVariants.add(modelVariant);
      }
      const sourceParts = (group.userData.sourcePartCount as number | undefined) ?? 0;
      const renderMeshes = (group.userData.renderMeshCount as number | undefined) ?? 0;
      minimumSourceParts = Math.min(minimumSourceParts, sourceParts);
      maximumSourceParts = Math.max(maximumSourceParts, sourceParts);
      maximumRenderMeshes = Math.max(maximumRenderMeshes, renderMeshes);
    }
    const horizontalCameraDistance = Math.hypot(
      this.camera.position.x - this.controls.target.x,
      this.camera.position.z - this.controls.target.z,
    );
    const liveFrame = this.liveCameraFrame ?? this.resolveLiveCameraFrame("overview");
    let visibleFramingSubjects = 0;
    const visibleArmyCounts: Record<ArmyId, number> = { A: 0, B: 0 };
    this.camera.updateMatrixWorld(true);
    for (const [index, unitId] of liveFrame.subjectIds.entries()) {
      const group = this.unitGroups.get(unitId);
      if (!group) {
        continue;
      }
      this.cameraProjectionPoint.copy(group.position).project(this.camera);
      if (
        Math.abs(this.cameraProjectionPoint.x) <= 1.05 &&
        Math.abs(this.cameraProjectionPoint.y) <= 1.05 &&
        Math.abs(this.cameraProjectionPoint.z) <= 1
      ) {
        visibleFramingSubjects += 1;
        const armyId = liveFrame.subjectArmyIds[index];
        if (armyId) {
          visibleArmyCounts[armyId] += 1;
        }
      }
    }
    return {
      terrainId: this.result.runtimeTerrain.definition.id,
      visualVersion: TERRAIN_VISUAL_VERSION,
      render: {
        calls: renderInfo.calls,
        triangles: renderInfo.triangles,
        lines: renderInfo.lines,
        points: renderInfo.points,
        cpuMs,
      },
      memory: {
        geometries: this.renderer.info.memory.geometries,
        textures: this.renderer.info.memory.textures,
        programs: this.renderer.info.programs?.length ?? 0,
      },
      scene: {
        meshes,
        instancedMeshes,
        instances,
        uniqueGeometries: geometries.size,
        uniqueMaterials: materials.size,
      },
      terrain: {
        plannedInstances: this.terrainVisualInstanceCount,
        realizedBatches,
      },
      playback: {
        time: this.currentTime,
        duration: this.result.timeline.duration,
        resultHash: this.result.resultHash,
      },
      camera: {
        view: this.activeCameraPreset,
        position: {
          x: this.camera.position.x,
          y: this.camera.position.y,
          z: this.camera.position.z,
        },
        target: {
          x: this.controls.target.x,
          y: this.controls.target.y,
          z: this.controls.target.z,
        },
        distance: this.camera.position.distanceTo(this.controls.target),
        elevationDegrees: THREE.MathUtils.radToDeg(
          Math.atan2(this.camera.position.y - this.controls.target.y, horizontalCameraDistance),
        ),
        fieldOfView: this.camera.fov,
        minDistance: this.controls.minDistance,
        maxDistance: this.controls.maxDistance,
        focusedUnitId: this.activeCameraPreset === "selected" ? this.selectedUnitId : null,
        selectedUnitPosition: selectedGroup
          ? {
              x: selectedGroup.position.x,
              y: selectedGroup.position.y,
              z: selectedGroup.position.z,
            }
          : null,
        transitioning: this.cameraTransition !== null,
        liveFocus: {
          center: { ...liveFrame.liveFocus.center },
          radius: liveFrame.liveFocus.radius,
          subjectCount: liveFrame.liveFocus.subjectCount,
          armyCounts: { ...liveFrame.armyCounts },
        },
        framing: {
          subjectCount: liveFrame.subjectIds.length,
          inactiveSubjectCount: liveFrame.inactiveSubjectCount,
          visibleSubjectCount: visibleFramingSubjects,
          visibleArmyCounts,
          focus: {
            center: { ...liveFrame.resolved.focus.center },
            radius: liveFrame.resolved.focus.radius,
            subjectCount: liveFrame.resolved.focus.subjectCount,
          },
        },
      },
      units: {
        total: this.unitGroups.size,
        modelVariants: modelVariants.size,
        minimumSourceParts: Number.isFinite(minimumSourceParts) ? minimumSourceParts : 0,
        maximumSourceParts,
        maximumRenderMeshes,
        selectedSourceParts:
          (selectedGroup?.userData.sourcePartCount as number | undefined) ?? null,
        selectionEvents: this.selectionEventCount,
      },
    };
  }

  resetCamera(): void {
    this.applyCameraPreset("overview", false);
  }

  private cameraSubjectFor(group: THREE.Group): BattleCameraSubject {
    const unitSize = (group.userData.unitSize as number | undefined) ?? 1;
    const visualScale = (group.userData.visualScale as number | undefined) ?? 1;
    return {
      position: { x: group.position.x, y: group.position.y, z: group.position.z },
      heading: group.rotation.y,
      height: unitSize * visualScale * 2.15,
      radius: unitSize * visualScale * 0.82,
    };
  }

  private isCameraActiveState(state: PlaybackUnitState): boolean {
    return (
      state.healthState !== "dead" &&
      state.healthState !== "downed" &&
      state.moraleState !== "routing"
    );
  }

  private closestCameraStates(
    states: PlaybackUnitState[],
    point: Readonly<{ x: number; z: number }>,
    limit: number,
  ): PlaybackUnitState[] {
    return [...states]
      .sort((left, right) => {
        const leftDistance = Math.hypot(left.position.x - point.x, left.position.z - point.z);
        const rightDistance = Math.hypot(right.position.x - point.x, right.position.z - point.z);
        return leftDistance - rightDistance;
      })
      .slice(0, limit);
  }

  private localCameraStatesFor(
    preset: CameraPresetId,
    states: PlaybackUnitState[],
  ): PlaybackUnitState[] {
    const limit =
      preset === "tactical"
        ? TACTICAL_CAMERA_SUBJECT_LIMIT
        : preset === "cinematic"
          ? CINEMATIC_CAMERA_SUBJECT_LIMIT
          : states.length;
    if (states.length <= limit) {
      return states;
    }

    const armyA = states.filter((state) => state.armyId === "A");
    const armyB = states.filter((state) => state.armyId === "B");
    if (armyA.length === 0 || armyB.length === 0) {
      const center = states.reduce(
        (total, state) => ({
          x: total.x + state.position.x / states.length,
          z: total.z + state.position.z / states.length,
        }),
        { x: 0, z: 0 },
      );
      return this.closestCameraStates(states, center, limit);
    }

    const centerOf = (army: PlaybackUnitState[]) =>
      army.reduce(
        (total, state) => ({
          x: total.x + state.position.x / army.length,
          z: total.z + state.position.z / army.length,
        }),
        { x: 0, z: 0 },
      );
    const closestTo = (army: PlaybackUnitState[], point: Readonly<{ x: number; z: number }>) =>
      this.closestCameraStates(army, point, 1)[0]!;

    const centerB = centerOf(armyB);
    let frontA = closestTo(armyA, centerB);
    let frontB = closestTo(armyB, frontA.position);
    frontA = closestTo(armyA, frontB.position);
    frontB = closestTo(armyB, frontA.position);
    const frontDistance = Math.hypot(
      frontA.position.x - frontB.position.x,
      frontA.position.z - frontB.position.z,
    );
    if (preset === "cinematic" && frontDistance > CINEMATIC_CAMERA_CONTACT_SPAN) {
      const isEngaged = (state: PlaybackUnitState) =>
        state.currentAction === "firing" ||
        state.currentAction === "melee" ||
        state.currentAction === "charging";
      const anchor = isEngaged(frontB) && !isEngaged(frontA) ? frontB : frontA;
      const anchorArmy = anchor.armyId === "A" ? armyA : armyB;
      return this.closestCameraStates(anchorArmy, anchor.position, limit);
    }
    const contactCenter = {
      x: (frontA.position.x + frontB.position.x) / 2,
      z: (frontA.position.z + frontB.position.z) / 2,
    };
    const perArmyLimit = Math.floor(limit / 2);
    const selected = [
      ...this.closestCameraStates(armyA, contactCenter, perArmyLimit),
      ...this.closestCameraStates(armyB, contactCenter, perArmyLimit),
    ];
    if (selected.length >= limit) {
      return selected;
    }
    const selectedIds = new Set(selected.map((state) => state.id));
    return [
      ...selected,
      ...this.closestCameraStates(
        states.filter((state) => !selectedIds.has(state.id)),
        contactCenter,
        limit - selected.length,
      ),
    ];
  }

  private ensureTacticalCameraDistance(
    resolved: ResolvedBattleCameraPreset,
  ): ResolvedBattleCameraPreset {
    if (resolved.preset !== "tactical") {
      return resolved;
    }
    const verticalHalfFieldOfView = THREE.MathUtils.degToRad(resolved.fieldOfView / 2);
    const horizontalHalfFieldOfView = Math.atan(
      Math.tan(verticalHalfFieldOfView) * this.camera.aspect,
    );
    const limitingHalfFieldOfView = Math.min(verticalHalfFieldOfView, horizontalHalfFieldOfView);
    const requiredDistance =
      (resolved.focus.radius / Math.tan(limitingHalfFieldOfView)) * TACTICAL_CAMERA_FRAME_PADDING;
    const distance = THREE.MathUtils.clamp(
      Math.max(resolved.distance, requiredDistance),
      resolved.orbit.minDistance,
      resolved.orbit.maxDistance,
    );
    if (distance <= resolved.distance) {
      return resolved;
    }
    const distanceScale = distance / resolved.distance;
    return {
      ...resolved,
      distance,
      position: {
        x: resolved.target.x + (resolved.position.x - resolved.target.x) * distanceScale,
        y: resolved.target.y + (resolved.position.y - resolved.target.y) * distanceScale,
        z: resolved.target.z + (resolved.position.z - resolved.target.z) * distanceScale,
      },
    };
  }

  private resolveLiveCameraFrame(
    preset: CameraPresetId,
    states = allUnitStatesAt(this.result, this.currentTime),
  ): LiveCameraFrame {
    const activeStates = states.filter((state) => this.isCameraActiveState(state));
    const livingStates = states.filter((state) => state.healthState !== "dead");
    const framingStates =
      activeStates.length > 0 ? activeStates : livingStates.length > 0 ? livingStates : states;
    const availableStates = framingStates.filter((state) => this.unitGroups.has(state.id));
    const localStates = this.localCameraStatesFor(preset, availableStates);
    const framingGroups: THREE.Group[] = [];
    const subjectIds: string[] = [];
    const subjectArmyIds: ArmyId[] = [];
    const armyCounts: Record<ArmyId, number> = { A: 0, B: 0 };
    let inactiveSubjectCount = 0;

    for (const state of availableStates) {
      armyCounts[state.armyId] += 1;
    }
    for (const state of localStates) {
      const group = this.unitGroups.get(state.id)!;
      framingGroups.push(group);
      subjectIds.push(state.id);
      subjectArmyIds.push(state.armyId);
      if (!this.isCameraActiveState(state)) {
        inactiveSubjectCount += 1;
      }
    }

    const selectedGroup = this.selectedUnitId
      ? this.unitGroups.get(this.selectedUnitId)
      : undefined;
    const subjects = framingGroups.map((group) => this.cameraSubjectFor(group));
    const liveSubjects = availableStates.map((state) =>
      this.cameraSubjectFor(this.unitGroups.get(state.id)!),
    );
    const resolved = this.ensureTacticalCameraDistance(
      resolveBattleCameraPreset({
        preset,
        terrainSize: this.result.runtimeTerrain.definition.size,
        aspect: this.camera.aspect,
        subjects,
        selectedUnit: selectedGroup ? this.cameraSubjectFor(selectedGroup) : undefined,
      }),
    );
    return {
      resolved,
      subjectIds,
      subjectArmyIds,
      liveFocus: computeBattleCameraFocus(this.result.runtimeTerrain.definition.size, liveSubjects),
      armyCounts,
      inactiveSubjectCount,
    };
  }

  private applyCameraPreset(preset: CameraPresetId, immediate: boolean): void {
    const effectivePreset = preset === "selected" && !this.selectedUnitId ? "tactical" : preset;
    const frame = this.resolveLiveCameraFrame(effectivePreset);
    const resolved = frame.resolved;
    this.liveCameraFrame = frame;
    this.lastCameraTrackingTime = this.currentTime;
    this.lastCameraTrackingFrameAt = null;
    this.activeCameraPreset = effectivePreset;
    this.cameraTargetBounds = resolved.targetBounds;
    this.controls.minDistance = resolved.orbit.minDistance;
    this.controls.maxDistance = resolved.orbit.maxDistance;
    this.controls.minPolarAngle = resolved.orbit.minPolarAngle;
    this.controls.maxPolarAngle = resolved.orbit.maxPolarAngle;
    this.controls.enablePan = effectivePreset !== "selected";

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const toPosition = new THREE.Vector3(
      resolved.position.x,
      resolved.position.y,
      resolved.position.z,
    );
    const toTarget = new THREE.Vector3(resolved.target.x, resolved.target.y, resolved.target.z);
    if (immediate || reduceMotion || !this.cameraInitialized) {
      this.cameraTransition = null;
      this.camera.position.copy(toPosition);
      this.controls.target.copy(toTarget);
      this.camera.fov = resolved.fieldOfView;
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.cameraInitialized = true;
      this.requestRender();
      return;
    }

    this.cameraTransition = {
      preset: effectivePreset,
      startedAt: performance.now(),
      duration: CAMERA_TRANSITION_MS,
      fromPosition: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      fromFieldOfView: this.camera.fov,
      toPosition,
      toTarget,
      toFieldOfView: resolved.fieldOfView,
    };
    this.requestRender();
  }

  private updateCameraTransition(now: number): boolean {
    const transition = this.cameraTransition;
    if (!transition) {
      return false;
    }
    const progress = THREE.MathUtils.clamp(
      (now - transition.startedAt) / transition.duration,
      0,
      1,
    );
    const eased = progress * progress * (3 - 2 * progress);
    this.camera.position.lerpVectors(transition.fromPosition, transition.toPosition, eased);
    this.controls.target.lerpVectors(transition.fromTarget, transition.toTarget, eased);
    this.camera.fov = THREE.MathUtils.lerp(
      transition.fromFieldOfView,
      transition.toFieldOfView,
      eased,
    );
    this.camera.updateProjectionMatrix();
    if (progress >= 1) {
      this.cameraTransition = null;
      this.lastCameraTrackingFrameAt = now;
      return false;
    }
    return true;
  }

  private updateCameraForPlayback(states: PlaybackUnitState[], time: number): void {
    if (this.activeCameraPreset === "custom") {
      this.liveCameraFrame = this.resolveLiveCameraFrame("overview", states);
      this.lastCameraTrackingTime = null;
      this.lastCameraTrackingFrameAt = null;
      return;
    }
    if (this.activeCameraPreset === "selected") {
      this.liveCameraFrame = this.resolveLiveCameraFrame("selected", states);
      this.lastCameraTrackingTime = time;
      this.lastCameraTrackingFrameAt = null;
      this.followSelectedUnit();
      return;
    }
    this.followLiveBattle(states, time);
  }

  private followLiveBattle(states: PlaybackUnitState[], time: number): void {
    const preset = this.activeCameraPreset;
    if (preset === "custom" || preset === "selected") {
      return;
    }

    const frame = this.resolveLiveCameraFrame(preset, states);
    const resolved = frame.resolved;
    this.liveCameraFrame = frame;
    this.cameraTargetBounds = resolved.targetBounds;
    this.controls.minDistance = resolved.orbit.minDistance;
    this.controls.maxDistance = resolved.orbit.maxDistance;
    this.controls.minPolarAngle = resolved.orbit.minPolarAngle;
    this.controls.maxPolarAngle = resolved.orbit.maxPolarAngle;

    const desiredTarget = this.cameraFollowTarget.set(
      resolved.target.x,
      resolved.target.y,
      resolved.target.z,
    );
    const desiredPosition = this.cameraFollowDelta.set(
      resolved.position.x,
      resolved.position.y,
      resolved.position.z,
    );
    const previousTrackingTime = this.lastCameraTrackingTime;
    const elapsed = previousTrackingTime === null ? 0 : time - previousTrackingTime;
    const isTimelineJump =
      previousTrackingTime === null ||
      elapsed < 0 ||
      Math.abs(elapsed) > CAMERA_TRACKING_SEEK_THRESHOLD_SECONDS;
    this.lastCameraTrackingTime = time;

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (isTimelineJump) {
      this.lastCameraTrackingFrameAt = null;
      if (reduceMotion) {
        this.cameraTransition = null;
        this.camera.position.copy(desiredPosition);
        this.controls.target.copy(desiredTarget);
        this.camera.fov = resolved.fieldOfView;
        this.camera.updateProjectionMatrix();
        this.controls.update();
      } else {
        this.cameraTransition = {
          preset,
          startedAt: performance.now(),
          duration: CAMERA_TRANSITION_MS,
          fromPosition: this.camera.position.clone(),
          fromTarget: this.controls.target.clone(),
          fromFieldOfView: this.camera.fov,
          toPosition: desiredPosition.clone(),
          toTarget: desiredTarget.clone(),
          toFieldOfView: resolved.fieldOfView,
        };
      }
      this.requestRender();
      return;
    }

    const transition = this.cameraTransition;
    if (transition?.preset === preset) {
      transition.toTarget.copy(desiredTarget);
      transition.toPosition.copy(desiredPosition);
      transition.toFieldOfView = resolved.fieldOfView;
      return;
    }

    if (reduceMotion) {
      this.camera.position.copy(desiredPosition);
      this.controls.target.copy(desiredTarget);
      this.camera.fov = resolved.fieldOfView;
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }
    this.requestRender();
  }

  private updateLiveCameraTracking(now: number): boolean {
    const preset = this.activeCameraPreset;
    const frame = this.liveCameraFrame;
    if (preset === "custom" || preset === "selected" || !frame || this.cameraTransition !== null) {
      this.lastCameraTrackingFrameAt = null;
      return false;
    }

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      this.lastCameraTrackingFrameAt = null;
      return false;
    }

    const resolved = frame.resolved;
    const previousFrameAt = this.lastCameraTrackingFrameAt;
    this.lastCameraTrackingFrameAt = now;
    const trackingElapsed =
      previousFrameAt === null
        ? 1 / 60
        : THREE.MathUtils.clamp((now - previousFrameAt) / 1000, 0, 0.1);
    const desiredTarget = this.cameraFollowTarget.set(
      resolved.target.x,
      resolved.target.y,
      resolved.target.z,
    );
    const targetDeadZone = Math.max(
      CAMERA_TRACKING_DEAD_ZONE_MIN,
      resolved.focus.radius * CAMERA_TRACKING_DEAD_ZONE_RADIUS_FACTOR,
    );
    const targetDistance = Math.hypot(
      desiredTarget.x - this.controls.target.x,
      desiredTarget.z - this.controls.target.z,
    );
    const targetNeedsTracking = targetDistance > targetDeadZone;
    const targetAlpha = cameraTrackingBlendAlpha(
      trackingElapsed,
      CAMERA_TRACKING_HALF_LIFE_SECONDS,
    );
    this.cameraTrackingTarget.copy(this.controls.target);
    if (targetNeedsTracking) {
      this.cameraTrackingTarget.lerp(desiredTarget, targetAlpha);
    }

    const currentDistance = this.camera.position.distanceTo(this.controls.target);
    let nextDistance = currentDistance;
    const needsZoomOut = resolved.distance > currentDistance * CAMERA_TRACKING_ZOOM_OUT_FACTOR;
    const needsZoomIn = resolved.distance < currentDistance * CAMERA_TRACKING_ZOOM_IN_FACTOR;
    if (needsZoomOut) {
      const alpha = cameraTrackingBlendAlpha(
        trackingElapsed,
        CAMERA_TRACKING_ZOOM_OUT_HALF_LIFE_SECONDS,
      );
      nextDistance = THREE.MathUtils.lerp(currentDistance, resolved.distance, alpha);
    } else if (needsZoomIn) {
      const alpha = cameraTrackingBlendAlpha(
        trackingElapsed,
        CAMERA_TRACKING_ZOOM_IN_HALF_LIFE_SECONDS,
      );
      nextDistance = THREE.MathUtils.lerp(currentDistance, resolved.distance, alpha);
    }

    if (!targetNeedsTracking && !needsZoomOut && !needsZoomIn) {
      return false;
    }

    this.cameraTrackingDirection
      .set(
        resolved.position.x - resolved.target.x,
        resolved.position.y - resolved.target.y,
        resolved.position.z - resolved.target.z,
      )
      .normalize();
    this.controls.target.copy(this.cameraTrackingTarget);
    this.camera.position
      .copy(this.cameraTrackingTarget)
      .addScaledVector(this.cameraTrackingDirection, nextDistance);
    this.camera.fov = resolved.fieldOfView;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    return true;
  }

  private followSelectedUnit(): void {
    if (this.activeCameraPreset !== "selected" || !this.selectedUnitId) {
      return;
    }
    const group = this.unitGroups.get(this.selectedUnitId);
    if (!group) {
      return;
    }
    const subject = this.cameraSubjectFor(group);
    const target = clampBattleCameraTarget(
      {
        x: subject.position.x,
        y: subject.position.y + Math.max(1.35, (subject.height ?? 2) * 0.68),
        z: subject.position.z,
      },
      this.cameraTargetBounds,
    );
    this.cameraFollowTarget.set(target.x, target.y, target.z);
    const transition = this.cameraTransition;
    if (transition?.preset === "selected") {
      this.cameraFollowDelta.subVectors(this.cameraFollowTarget, transition.toTarget);
      transition.toTarget.copy(this.cameraFollowTarget);
      transition.toPosition.add(this.cameraFollowDelta);
    } else {
      this.cameraFollowDelta.subVectors(this.cameraFollowTarget, this.controls.target);
      this.controls.target.copy(this.cameraFollowTarget);
      this.camera.position.add(this.cameraFollowDelta);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    this.canvas.removeEventListener("pointercancel", this.handlePointerCancel);
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener("start", this.handleControlsStart);
    this.controls.removeEventListener("change", this.handleControlsChange);
    this.controls.removeEventListener("end", this.handleControlsEnd);
    this.controls.dispose();
    this.disposeGpuResources();
    this.scene.clear();
    this.unitGroups.clear();
    this.unitMarkers.clear();
    this.unitModelTemplates.clear();
    this.unitMaterialSets.clear();
    this.teamTagMaterialSets.clear();
    this.unitMarkerGeometrySets.clear();
    this.effectGroup.clear();
    this.debugGroup.clear();
    this.shotEffectPool.length = 0;
    this.explosionEffectPool.length = 0;
    this.bloodEffectPool.length = 0;
    this.sparkEffectPool.length = 0;
    this.scorchEffectPool.length = 0;
    this.renderer.dispose();
  }

  private configureScene(): void {
    const terrain = this.result.runtimeTerrain.definition;
    const visualStyle = getTerrainVisualStyle(terrain.id);
    const maxDimension = Math.max(terrain.size.x, terrain.size.z);
    this.renderer.toneMappingExposure = visualStyle.exposure;
    this.scene.fog = new THREE.Fog(
      visualStyle.fogColor,
      maxDimension * visualStyle.fogNearScale,
      maxDimension * visualStyle.fogFarScale,
    );
    this.scene.add(this.createSkyDome());
    const ambient = new THREE.HemisphereLight(
      visualStyle.hemisphereSky,
      visualStyle.hemisphereGround,
      visualStyle.hemisphereIntensity,
    );
    this.scene.add(ambient);
    const shadowExtentX = Math.max(180, terrain.size.x * 0.62);
    const shadowExtentZ = Math.max(150, terrain.size.z * 0.62);
    const sun = new THREE.DirectionalLight(visualStyle.sunColor, visualStyle.sunIntensity);
    sun.position.set(-110, 185, 95);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -shadowExtentX;
    sun.shadow.camera.right = shadowExtentX;
    sun.shadow.camera.top = shadowExtentZ;
    sun.shadow.camera.bottom = -shadowExtentZ;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 620;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.012;
    sun.shadow.radius = 1.6;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(visualStyle.rimColor, visualStyle.rimIntensity);
    rim.position.set(160, 90, -180);
    this.scene.add(rim);

    const lowFill = new THREE.DirectionalLight(visualStyle.fillColor, visualStyle.fillIntensity);
    lowFill.position.set(60, 35, 180);
    this.scene.add(lowFill);
  }

  private createSkyDome(): THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(980, 32, 16),
      new THREE.MeshBasicMaterial({
        map: createSkyTexture(this.result.runtimeTerrain.definition.id),
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      }),
    );
    dome.renderOrder = -100;
    return dome;
  }

  private createTerrain(): void {
    const terrain = this.result.runtimeTerrain.definition;
    const ground = new THREE.Mesh(
      this.createGroundGeometry(terrain),
      this.createGroundMaterial(terrain),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.name = "battlefield-ground";
    ground.receiveShadow = true;
    this.scene.add(ground);

    if (terrain.id === "urban_blocks") {
      this.addUrbanRoads(terrain);
    }

    this.addBattlefieldSurroundings(terrain);
    this.addTerrainDressing(terrain);

    for (const obstacle of this.result.runtimeTerrain.obstacles) {
      if (obstacle.kind === "tree") {
        this.addTreeObstacle(obstacle);
      } else if (obstacle.kind === "building") {
        this.addBuildingObstacle(obstacle);
      } else {
        this.addRockObstacle(obstacle);
      }
    }
  }

  private createGroundMaterial(terrain: TerrainDefinition): THREE.MeshStandardMaterial {
    const map = createBattlefieldTexture(terrain.id, "color");
    const bumpMap = createBattlefieldTexture(terrain.id, "bump");
    const roughnessMap = createBattlefieldRoughnessTexture(terrain.id);
    const repeatX = Math.max(3.5, terrain.size.x / 128);
    const repeatZ = Math.max(2.5, terrain.size.z / 128);
    map.repeat.set(repeatX, repeatZ);
    bumpMap.repeat.set(repeatX, repeatZ);
    roughnessMap.repeat.set(repeatX, repeatZ);
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    bumpMap.anisotropy = map.anisotropy;
    roughnessMap.anisotropy = map.anisotropy;
    return new THREE.MeshStandardMaterial({
      color: "#ffffff",
      map,
      bumpMap,
      roughnessMap,
      bumpScale: terrain.id === "rocky_hills" ? 0.34 : terrain.id === "urban_blocks" ? 0.06 : 0.12,
      roughness: terrain.id === "urban_blocks" ? 0.82 : 0.94,
      metalness: 0,
      vertexColors: true,
    });
  }

  private createGroundGeometry(terrain: TerrainDefinition): THREE.PlaneGeometry {
    const geometry = new THREE.PlaneGeometry(terrain.size.x, terrain.size.z, 128, 128);
    const positions = geometry.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(positions.count * 3);
    for (let index = 0; index < positions.count; index += 1) {
      const worldX = positions.getX(index);
      const worldZ = -positions.getY(index);
      const height = terrainHeightAt(terrain, worldX, worldZ);
      positions.setZ(index, height);
      const macroShade =
        terrainNoise2D(worldX, worldZ, 150, 71) * 0.035 +
        terrainNoise2D(worldX, worldZ, 47, 83) * 0.018;
      const shade = THREE.MathUtils.clamp(0.96 + height * 0.014 + macroShade, 0.84, 1.04);
      colors[index * 3] = shade;
      colors[index * 3 + 1] = shade;
      colors[index * 3 + 2] = shade;
    }
    positions.needsUpdate = true;
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  private addBattlefieldSurroundings(terrain: TerrainDefinition): void {
    const spec = terrainTextureSpecs[terrain.id];
    if (!spec) {
      throw new Error(`Missing terrain texture spec '${terrain.id}'`);
    }
    const visualStyle = getTerrainVisualStyle(terrain.id);
    const random = seededRandom(
      seedToUint(
        `${this.result.normalizedSetup.seed}:${this.result.normalizedSetup.setupHash}:horizon:${terrain.id}`,
      ),
    );
    const maxDimension = Math.max(terrain.size.x, terrain.size.z);

    this.scene.fog = new THREE.Fog(
      visualStyle.fogColor,
      maxDimension * visualStyle.fogNearScale,
      maxDimension * visualStyle.fogFarScale,
    );

    // Ring with a hole at the field footprint: battlefield relief fades flat
    // at its boundary, so a level apron meets it without cutting into valleys.
    const apronExtent = maxDimension * 2.6;
    const outer = new THREE.Shape();
    outer.moveTo(-apronExtent, -apronExtent);
    outer.lineTo(apronExtent, -apronExtent);
    outer.lineTo(apronExtent, apronExtent);
    outer.lineTo(-apronExtent, apronExtent);
    outer.closePath();
    const holeHalfX = terrain.size.x / 2 - 0.5;
    const holeHalfZ = terrain.size.z / 2 - 0.5;
    const hole = new THREE.Path();
    hole.moveTo(-holeHalfX, -holeHalfZ);
    hole.lineTo(holeHalfX, -holeHalfZ);
    hole.lineTo(holeHalfX, holeHalfZ);
    hole.lineTo(-holeHalfX, holeHalfZ);
    hole.closePath();
    outer.holes.push(hole);

    const apronMap = createBattlefieldTexture(terrain.id, "color");
    apronMap.repeat.set(1 / 128, 1 / 128);
    apronMap.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const apronMaterial = new THREE.MeshStandardMaterial({
      color: "#c9c9c9",
      map: apronMap,
      roughness: 0.98,
      metalness: 0,
    });
    const apron = new THREE.Mesh(new THREE.ShapeGeometry(outer), apronMaterial);
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.02;
    apron.name = "battlefield-apron";
    apron.receiveShadow = true;
    this.scene.add(apron);

    const count =
      terrain.id === "forest"
        ? 104
        : terrain.id === "rocky_hills"
          ? 52
          : terrain.id === "urban_blocks"
            ? 44
            : 42;
    const geometry =
      terrain.id === "urban_blocks"
        ? this.getTerrainVisualGeometry("box")
        : terrain.id === "forest"
          ? this.getTerrainObstacleGeometry("forest-horizon", () => new THREE.ConeGeometry(1, 1, 7))
          : terrain.id === "rocky_hills"
            ? this.getTerrainObstacleGeometry(
                "rocky-horizon",
                () => new THREE.ConeGeometry(1, 1, 5),
              )
            : this.getTerrainObstacleGeometry(
                "open-horizon",
                () => new THREE.DodecahedronGeometry(1, 0),
              );
    const horizonMaterial = new THREE.MeshBasicMaterial({
      color: spec.horizon,
      side: THREE.DoubleSide,
      fog: true,
    });
    const backdrop = new THREE.InstancedMesh(geometry, horizonMaterial, count);
    backdrop.name = "battlefield-horizon";
    backdrop.castShadow = false;
    backdrop.receiveShadow = false;

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const rotation = new THREE.Euler();
    const scale = new THREE.Vector3();
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2 + random() * 0.24;
      const radiusX = terrain.size.x / 2 + 110 + random() * 240;
      const radiusZ = terrain.size.z / 2 + 110 + random() * 240;
      if (terrain.id === "urban_blocks") {
        scale.set(22 + random() * 34, 16 + random() * 42, 22 + random() * 34);
        position.set(Math.cos(angle) * radiusX, scale.y * 0.5 - 0.2, Math.sin(angle) * radiusZ);
        rotation.set(0, random() * Math.PI, 0);
      } else if (terrain.id === "forest") {
        scale.set(5 + random() * 7, 12 + random() * 16, 5 + random() * 7);
        position.set(Math.cos(angle) * radiusX, scale.y * 0.5 - 0.6, Math.sin(angle) * radiusZ);
        rotation.set(0, random() * Math.PI * 2, 0);
      } else if (terrain.id === "rocky_hills") {
        scale.set(58 + random() * 98, 26 + random() * 58, 52 + random() * 88);
        position.set(Math.cos(angle) * radiusX, scale.y * 0.42 - 1, Math.sin(angle) * radiusZ);
        rotation.set(0, random() * Math.PI * 2, 0);
      } else {
        scale.set(64 + random() * 104, 7 + random() * 13, 52 + random() * 92);
        position.set(Math.cos(angle) * radiusX, scale.y * 0.14, Math.sin(angle) * radiusZ);
        rotation.set(0, random() * Math.PI * 2, 0);
      }
      quaternion.setFromEuler(rotation);
      matrix.compose(position, quaternion, scale);
      backdrop.setMatrixAt(index, matrix);
    }
    backdrop.instanceMatrix.needsUpdate = true;
    this.scene.add(backdrop);
  }

  private addTerrainDressing(terrain: TerrainDefinition): void {
    const initialStates = allUnitStatesAt(this.result, 0);
    const protectedStride = Math.max(1, Math.ceil(initialStates.length / 160));
    const protectedPoints = initialStates
      .filter((_, index) => index % protectedStride === 0)
      .map((state) => ({ x: state.position.x, z: state.position.z }));
    const plan = buildTerrainVisualPlan({
      setupSeed: this.result.normalizedSetup.seed,
      setupHash: this.result.normalizedSetup.setupHash,
      terrain,
      obstacles: this.result.runtimeTerrain.obstacles,
      protectedPoints,
    });
    this.terrainVisualInstanceCount = 0;

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const alignQuaternion = new THREE.Quaternion();
    const yawQuaternion = new THREE.Quaternion();
    const quaternion = new THREE.Quaternion();

    for (const visualLayer of plan.layers) {
      if (visualLayer.placements.length === 0) {
        continue;
      }
      const isPlanar = visualLayer.geometry === "patch" || visualLayer.geometry === "disc";
      const visualMaterial =
        visualLayer.geometry === "patch"
          ? new THREE.MeshBasicMaterial({
              color: "#ffffff",
              vertexColors: true,
              transparent: true,
              opacity: visualLayer.opacity,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          : material("#ffffff", {
              roughness: visualLayer.roughness,
              metalness: visualLayer.metalness,
              transparent: visualLayer.opacity < 1,
              opacity: visualLayer.opacity,
              side: isPlanar ? THREE.DoubleSide : THREE.FrontSide,
            });
      visualMaterial.vertexColors = true;
      if (visualLayer.opacity < 1 || isPlanar) {
        visualMaterial.depthWrite = false;
        visualMaterial.polygonOffset = true;
        visualMaterial.polygonOffsetFactor = -1;
        visualMaterial.polygonOffsetUnits = -1;
      }

      const instances = new THREE.InstancedMesh(
        this.getTerrainVisualGeometry(visualLayer.geometry),
        visualMaterial,
        visualLayer.placements.length,
      );
      instances.name = `terrain-visual-${visualLayer.id}`;
      instances.castShadow = visualLayer.castShadow;
      instances.receiveShadow = visualLayer.receiveShadow;
      instances.instanceMatrix.setUsage(THREE.StaticDrawUsage);

      visualLayer.placements.forEach((placement, index) => {
        position.set(placement.position.x, placement.position.y, placement.position.z);
        scale.set(placement.scale.x, placement.scale.y, placement.scale.z);
        normal.set(placement.normal.x, placement.normal.y, placement.normal.z).normalize();
        if (visualLayer.alignment === "surface") {
          alignQuaternion.setFromUnitVectors(isPlanar ? PLANE_NORMAL_AXIS : UP_AXIS, normal);
          yawQuaternion.setFromAxisAngle(normal, placement.yaw);
          quaternion.multiplyQuaternions(yawQuaternion, alignQuaternion);
        } else {
          quaternion.setFromAxisAngle(UP_AXIS, placement.yaw);
        }
        matrix.compose(position, quaternion, scale);
        instances.setMatrixAt(index, matrix);
        instances.setColorAt(index, color(placement.color));
      });
      instances.instanceMatrix.needsUpdate = true;
      if (instances.instanceColor) {
        instances.instanceColor.needsUpdate = true;
      }
      instances.userData.terrainVisualLayer = visualLayer.id;
      instances.userData.instanceCount = visualLayer.placements.length;
      this.terrainVisualInstanceCount += visualLayer.placements.length;
      this.scene.add(instances);
    }
  }

  private getTerrainVisualGeometry(key: TerrainVisualGeometry): THREE.BufferGeometry {
    const cached = this.terrainVisualGeometries.get(key);
    if (cached) {
      return cached;
    }
    let geometry: THREE.BufferGeometry;
    switch (key) {
      case "patch":
        geometry = new THREE.CircleGeometry(1, 24);
        break;
      case "tuft":
        geometry = new THREE.ConeGeometry(0.46, 1, 5);
        break;
      case "flower":
        geometry = new THREE.IcosahedronGeometry(1, 0);
        break;
      case "fern":
        geometry = new THREE.ConeGeometry(0.68, 1, 7);
        break;
      case "shrub":
        geometry = new THREE.DodecahedronGeometry(0.66, 0);
        break;
      case "stone":
        geometry = new THREE.DodecahedronGeometry(1, 0);
        break;
      case "slab":
      case "box":
        geometry = new THREE.BoxGeometry(1, 1, 1);
        break;
      case "disc":
        geometry = new THREE.CircleGeometry(1, 20);
        break;
    }
    this.terrainVisualGeometries.set(key, geometry);
    return geometry;
  }

  private getTerrainObstacleGeometry(
    key: string,
    create: () => THREE.BufferGeometry,
  ): THREE.BufferGeometry {
    const cached = this.terrainObstacleGeometries.get(key);
    if (cached) {
      return cached;
    }
    const geometry = create();
    this.terrainObstacleGeometries.set(key, geometry);
    return geometry;
  }

  private getTerrainMaterial(
    key: string,
    value: string,
    options: NonNullable<Parameters<typeof material>[1]> = {},
  ): THREE.MeshStandardMaterial {
    const cached = this.terrainMaterials.get(key);
    if (cached) {
      return cached;
    }
    const created = material(value, options);
    this.terrainMaterials.set(key, created);
    return created;
  }

  private addUrbanRoads(terrain: TerrainDefinition): void {
    type UrbanBoxPlacement = {
      x: number;
      y: number;
      z: number;
      width: number;
      height: number;
      depth: number;
    };
    const roadY = 0.045;
    const roadPlacements: UrbanBoxPlacement[] = [];
    const sidewalkPlacements: UrbanBoxPlacement[] = [];
    const lanePlacements: UrbanBoxPlacement[] = [];
    const crosswalkPlacements: UrbanBoxPlacement[] = [];

    const splitSegments = (
      centers: readonly number[],
      minimum: number,
      maximum: number,
    ): Array<{ center: number; length: number }> => {
      const result: Array<{ center: number; length: number }> = [];
      const gap = URBAN_ROAD_WIDTH / 2 + 1;
      let cursor = minimum;
      for (const center of centers) {
        const end = center - gap;
        if (end > cursor) {
          result.push({ center: (cursor + end) / 2, length: end - cursor });
        }
        cursor = center + gap;
      }
      if (cursor < maximum) {
        result.push({ center: (cursor + maximum) / 2, length: maximum - cursor });
      }
      return result;
    };

    const horizontalSidewalkSegments = splitSegments(
      URBAN_VERTICAL_ROADS,
      -terrain.size.x / 2,
      terrain.size.x / 2,
    );
    const verticalSidewalkSegments = splitSegments(
      URBAN_HORIZONTAL_ROADS,
      -terrain.size.z / 2,
      terrain.size.z / 2,
    );

    for (const z of URBAN_HORIZONTAL_ROADS) {
      roadPlacements.push({
        x: 0,
        y: roadY,
        z,
        width: terrain.size.x,
        height: 0.08,
        depth: URBAN_ROAD_WIDTH,
      });
      for (const side of [-1, 1]) {
        const sidewalkZ = z + side * (URBAN_ROAD_WIDTH / 2 + URBAN_SIDEWALK_WIDTH / 2);
        for (const segment of horizontalSidewalkSegments) {
          sidewalkPlacements.push({
            x: segment.center,
            y: 0.13,
            z: sidewalkZ,
            width: segment.length,
            height: 0.24,
            depth: URBAN_SIDEWALK_WIDTH,
          });
        }
      }
      for (let x = -terrain.size.x / 2 + 24; x < terrain.size.x / 2; x += 44) {
        lanePlacements.push({ x, y: 0.1, z, width: 14, height: 0.035, depth: 0.85 });
      }
    }

    for (const x of URBAN_VERTICAL_ROADS) {
      roadPlacements.push({
        x,
        y: roadY,
        z: 0,
        width: URBAN_ROAD_WIDTH,
        height: 0.08,
        depth: terrain.size.z,
      });
      for (const side of [-1, 1]) {
        const sidewalkX = x + side * (URBAN_ROAD_WIDTH / 2 + URBAN_SIDEWALK_WIDTH / 2);
        for (const segment of verticalSidewalkSegments) {
          sidewalkPlacements.push({
            x: sidewalkX,
            y: 0.13,
            z: segment.center,
            width: URBAN_SIDEWALK_WIDTH,
            height: 0.24,
            depth: segment.length,
          });
        }
      }
      for (let z = -terrain.size.z / 2 + 24; z < terrain.size.z / 2; z += 44) {
        lanePlacements.push({ x, y: 0.1, z, width: 0.85, height: 0.035, depth: 14 });
      }
    }

    for (const x of URBAN_VERTICAL_ROADS) {
      for (const z of URBAN_HORIZONTAL_ROADS) {
        for (const offset of [-4, -2, 0, 2, 4]) {
          crosswalkPlacements.push(
            {
              x: x + offset,
              y: 0.105,
              z: z - URBAN_ROAD_WIDTH * 0.72,
              width: 0.9,
              height: 0.028,
              depth: 5.4,
            },
            {
              x: x + offset,
              y: 0.105,
              z: z + URBAN_ROAD_WIDTH * 0.72,
              width: 0.9,
              height: 0.028,
              depth: 5.4,
            },
            {
              x: x - URBAN_ROAD_WIDTH * 0.72,
              y: 0.105,
              z: z + offset,
              width: 5.4,
              height: 0.028,
              depth: 0.9,
            },
            {
              x: x + URBAN_ROAD_WIDTH * 0.72,
              y: 0.105,
              z: z + offset,
              width: 5.4,
              height: 0.028,
              depth: 0.9,
            },
          );
        }
      }
    }

    const addBatch = (
      name: string,
      value: string,
      roughness: number,
      placements: UrbanBoxPlacement[],
    ): void => {
      const batch = new THREE.InstancedMesh(
        this.getTerrainVisualGeometry("box"),
        material(value, { roughness }),
        placements.length,
      );
      batch.name = name;
      batch.receiveShadow = true;
      const matrix = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      placements.forEach((placement, index) => {
        position.set(placement.x, placement.y, placement.z);
        scale.set(placement.width, placement.height, placement.depth);
        matrix.compose(position, quaternion, scale);
        batch.setMatrixAt(index, matrix);
      });
      batch.instanceMatrix.needsUpdate = true;
      this.scene.add(batch);
    };

    addBatch("urban-roads", "#202329", 0.9, roadPlacements);
    addBatch("urban-sidewalks", "#8d8982", 0.94, sidewalkPlacements);
    addBatch("urban-lane-markings", "#d9d7cf", 0.78, lanePlacements);
    addBatch("urban-crosswalks", "#e7e3d9", 0.8, crosswalkPlacements);
  }

  private addTreeObstacle(obstacle: TerrainObstacle): void {
    const random = seededRandom(
      seedToUint(
        `${this.result.normalizedSetup.seed}:${this.result.normalizedSetup.setupHash}:${obstacle.id}`,
      ),
    );
    const variantRoll = random();
    const variant = variantRoll < 0.46 ? 0 : variantRoll < 0.92 ? 1 : 2;
    const trunkMaterial = this.getTerrainMaterial("forest-trunk", "#5b341f", {
      roughness: 0.9,
    });
    const trunkGeometry = this.getTerrainObstacleGeometry(
      "forest-trunk",
      () => new THREE.CylinderGeometry(0.16, 0.23, 1, 8),
    );
    const trunkHeight = obstacle.size.y * (variant === 2 ? 0.98 : 0.76);
    const trunk = polishedMesh(trunkGeometry, trunkMaterial);
    trunk.scale.set(obstacle.size.x, trunkHeight, obstacle.size.z);
    trunk.position.set(
      obstacle.position.x,
      obstacle.position.y + trunkHeight / 2,
      obstacle.position.z,
    );
    trunk.name = obstacle.id;
    this.scene.add(trunk);

    if (variant === 0) {
      const dark = this.getTerrainMaterial("forest-conifer-dark", "#174c2b", {
        roughness: 0.84,
      });
      const light = this.getTerrainMaterial("forest-conifer-light", "#2f7139", {
        roughness: 0.82,
      });
      const canopyGeometry = this.getTerrainObstacleGeometry(
        "forest-conifer-canopy",
        () => new THREE.ConeGeometry(1, 1, 10),
      );
      for (let layerIndex = 0; layerIndex < 3; layerIndex += 1) {
        const canopy = polishedMesh(canopyGeometry, layerIndex === 1 ? light : dark);
        const radius = obstacle.size.x * (0.78 - layerIndex * 0.13);
        const height = obstacle.size.y * 0.36;
        canopy.scale.set(radius, height, radius);
        canopy.position.set(
          obstacle.position.x,
          obstacle.position.y + obstacle.size.y * (0.6 + layerIndex * 0.15),
          obstacle.position.z,
        );
        canopy.rotation.y = random() * Math.PI;
        this.scene.add(canopy);
      }
      return;
    }

    if (variant === 1) {
      const dark = this.getTerrainMaterial("forest-broadleaf-dark", "#24542e", {
        roughness: 0.86,
      });
      const light = this.getTerrainMaterial("forest-broadleaf-light", "#42743b", {
        roughness: 0.84,
      });
      const crownGeometry = this.getTerrainObstacleGeometry(
        "forest-broadleaf-crown",
        () => new THREE.DodecahedronGeometry(1, 0),
      );
      for (let crownIndex = 0; crownIndex < 5; crownIndex += 1) {
        const angle = (crownIndex / 5) * Math.PI * 2 + random() * 0.5;
        const crown = polishedMesh(crownGeometry, crownIndex % 2 === 0 ? dark : light);
        const crownScale = obstacle.size.x * randomBetweenSeeded(random, 0.42, 0.58);
        crown.scale.set(
          crownScale,
          crownScale * randomBetweenSeeded(random, 0.8, 1.25),
          crownScale,
        );
        crown.position.set(
          obstacle.position.x + Math.cos(angle) * obstacle.size.x * 0.22,
          obstacle.position.y + obstacle.size.y * randomBetweenSeeded(random, 0.72, 0.9),
          obstacle.position.z + Math.sin(angle) * obstacle.size.z * 0.22,
        );
        crown.rotation.set(random() * 0.3, random() * Math.PI * 2, random() * 0.3);
        this.scene.add(crown);
      }
      return;
    }

    const branchMaterial = this.getTerrainMaterial("forest-snag", "#4a392c", {
      roughness: 0.94,
    });
    const branchGeometry = this.getTerrainObstacleGeometry(
      "forest-snag-branch",
      () => new THREE.CylinderGeometry(0.05, 0.09, 1, 6),
    );
    for (let branchIndex = 0; branchIndex < 3; branchIndex += 1) {
      const angle = (branchIndex / 3) * Math.PI * 2 + random() * 0.4;
      const branch = polishedMesh(branchGeometry, branchMaterial);
      const branchLength = obstacle.size.x * randomBetweenSeeded(random, 0.65, 1.05);
      branch.scale.set(obstacle.size.x, branchLength, obstacle.size.x);
      branch.position.set(
        obstacle.position.x + Math.cos(angle) * branchLength * 0.26,
        obstacle.position.y + obstacle.size.y * (0.52 + branchIndex * 0.12),
        obstacle.position.z + Math.sin(angle) * branchLength * 0.26,
      );
      branch.rotation.set(Math.sin(angle) * 0.92, 0, Math.cos(angle) * 0.92);
      this.scene.add(branch);
    }
  }

  private addBuildingObstacle(obstacle: TerrainObstacle): void {
    const random = seededRandom(
      seedToUint(
        `${this.result.normalizedSetup.seed}:${this.result.normalizedSetup.setupHash}:${obstacle.id}`,
      ),
    );
    const facadeFamilies = [
      { key: "brick", body: "#665047", trim: "#3f3530" },
      { key: "concrete", body: "#666560", trim: "#42423f" },
      { key: "stucco", body: "#81776a", trim: "#514b44" },
      { key: "weathered", body: "#555b5d", trim: "#34393b" },
    ] as const;
    const family = facadeFamilies[Math.floor(random() * facadeFamilies.length)]!;
    const concrete = this.getTerrainMaterial(`urban-facade-${family.key}`, family.body, {
      roughness: 0.86,
    });
    const trimMaterial = this.getTerrainMaterial(`urban-trim-${family.key}`, family.trim, {
      roughness: 0.8,
    });
    const roofMaterial = this.getTerrainMaterial("urban-roof", "#2b2e33", {
      roughness: 0.76,
      metalness: 0.04,
    });
    const buildingGeometry = this.getTerrainVisualGeometry("box");
    const building = polishedMesh(buildingGeometry, concrete);
    building.scale.set(obstacle.size.x, obstacle.size.y, obstacle.size.z);
    building.position.set(
      obstacle.position.x,
      obstacle.position.y + obstacle.size.y / 2,
      obstacle.position.z,
    );
    building.name = obstacle.id;
    this.scene.add(building);

    const plinth = polishedMesh(buildingGeometry, trimMaterial);
    plinth.scale.set(obstacle.size.x + 0.45, 1.15, obstacle.size.z + 0.45);
    plinth.position.set(obstacle.position.x, obstacle.position.y + 0.58, obstacle.position.z);
    this.scene.add(plinth);

    const roof = polishedMesh(buildingGeometry, roofMaterial);
    roof.scale.set(obstacle.size.x + 1.6, 0.55, obstacle.size.z + 1.6);
    roof.position.set(
      obstacle.position.x,
      obstacle.position.y + obstacle.size.y + 0.3,
      obstacle.position.z,
    );
    this.scene.add(roof);

    const rows = Math.max(2, Math.floor(obstacle.size.y / 7));
    const frontBackColumns = Math.max(2, Math.floor(obstacle.size.x / 8));
    const sideColumns = Math.max(2, Math.floor(obstacle.size.z / 8));
    const windowCount = rows * (frontBackColumns * 2 + sideColumns * 2);
    const windowMaterial = this.getTerrainMaterial("urban-windows", "#ffffff", {
      roughness: 0.36,
      metalness: 0.08,
      emissive: "#8ea5ae",
      emissiveIntensity: 0.035,
      side: THREE.DoubleSide,
    });
    windowMaterial.vertexColors = true;
    const windows = new THREE.InstancedMesh(
      this.getTerrainObstacleGeometry("urban-window", () => new THREE.PlaneGeometry(1, 1)),
      windowMaterial,
      windowCount,
    );
    windows.name = `${obstacle.id}-windows`;
    windows.castShadow = false;
    windows.receiveShadow = false;
    const windowColors = ["#314651", "#7897a3", "#adc2c5", "#d0a56c", "#51463f"];
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const rotation = new THREE.Euler();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(2.2, 1.4, 1);
    let windowIndex = 0;
    const addWindows = (columns: number, side: "front" | "back" | "left" | "right"): void => {
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const fraction = columns === 1 ? 0.5 : column / (columns - 1);
          const y = obstacle.position.y + 3.4 + row * 5.2;
          if (side === "front" || side === "back") {
            position.set(
              obstacle.position.x - obstacle.size.x * 0.36 + fraction * obstacle.size.x * 0.72,
              y,
              obstacle.position.z +
                (side === "front" ? obstacle.size.z / 2 + 0.036 : -obstacle.size.z / 2 - 0.036),
            );
            rotation.set(0, side === "front" ? 0 : Math.PI, 0);
          } else {
            position.set(
              obstacle.position.x +
                (side === "right" ? obstacle.size.x / 2 + 0.036 : -obstacle.size.x / 2 - 0.036),
              y,
              obstacle.position.z - obstacle.size.z * 0.36 + fraction * obstacle.size.z * 0.72,
            );
            rotation.set(0, side === "right" ? Math.PI / 2 : -Math.PI / 2, 0);
          }
          quaternion.setFromEuler(rotation);
          matrix.compose(position, quaternion, scale);
          windows.setMatrixAt(windowIndex, matrix);
          const litChance = random();
          const colorIndex =
            litChance > 0.92
              ? 3
              : litChance > 0.72
                ? 2
                : litChance > 0.48
                  ? 1
                  : litChance > 0.16
                    ? 0
                    : 4;
          windows.setColorAt(windowIndex, color(windowColors[colorIndex]!));
          windowIndex += 1;
        }
      }
    };
    addWindows(frontBackColumns, "front");
    addWindows(frontBackColumns, "back");
    addWindows(sideColumns, "right");
    addWindows(sideColumns, "left");
    windows.instanceMatrix.needsUpdate = true;
    if (windows.instanceColor) {
      windows.instanceColor.needsUpdate = true;
    }
    this.scene.add(windows);

    const parapetPlacements = [
      {
        x: obstacle.position.x,
        z: obstacle.position.z + obstacle.size.z / 2,
        width: obstacle.size.x + 1.2,
        depth: 0.65,
      },
      {
        x: obstacle.position.x,
        z: obstacle.position.z - obstacle.size.z / 2,
        width: obstacle.size.x + 1.2,
        depth: 0.65,
      },
      {
        x: obstacle.position.x + obstacle.size.x / 2,
        z: obstacle.position.z,
        width: 0.65,
        depth: obstacle.size.z + 1.2,
      },
      {
        x: obstacle.position.x - obstacle.size.x / 2,
        z: obstacle.position.z,
        width: 0.65,
        depth: obstacle.size.z + 1.2,
      },
    ];
    const parapets = new THREE.InstancedMesh(
      buildingGeometry,
      trimMaterial,
      parapetPlacements.length,
    );
    parapets.name = `${obstacle.id}-parapets`;
    parapets.castShadow = true;
    parapets.receiveShadow = true;
    parapetPlacements.forEach((placement, index) => {
      position.set(placement.x, obstacle.position.y + obstacle.size.y + 0.82, placement.z);
      scale.set(placement.width, 0.9, placement.depth);
      quaternion.identity();
      matrix.compose(position, quaternion, scale);
      parapets.setMatrixAt(index, matrix);
    });
    parapets.instanceMatrix.needsUpdate = true;
    this.scene.add(parapets);

    const rooftopCount = 1 + Math.floor(random() * 3);
    const rooftopMaterial = this.getTerrainMaterial("urban-rooftop-equipment", "#5f6668", {
      roughness: 0.66,
      metalness: 0.22,
    });
    const rooftop = new THREE.InstancedMesh(buildingGeometry, rooftopMaterial, rooftopCount);
    rooftop.name = `${obstacle.id}-rooftop-equipment`;
    rooftop.castShadow = true;
    rooftop.receiveShadow = true;
    for (let index = 0; index < rooftopCount; index += 1) {
      const width = randomBetweenSeeded(random, 1.8, 4.6);
      const height = randomBetweenSeeded(random, 0.8, 2.2);
      const depth = randomBetweenSeeded(random, 1.4, 3.8);
      position.set(
        obstacle.position.x +
          randomBetweenSeeded(random, -obstacle.size.x * 0.25, obstacle.size.x * 0.25),
        obstacle.position.y + obstacle.size.y + 0.62 + height / 2,
        obstacle.position.z +
          randomBetweenSeeded(random, -obstacle.size.z * 0.25, obstacle.size.z * 0.25),
      );
      scale.set(width, height, depth);
      quaternion.setFromAxisAngle(UP_AXIS, random() * Math.PI * 2);
      matrix.compose(position, quaternion, scale);
      rooftop.setMatrixAt(index, matrix);
    }
    rooftop.instanceMatrix.needsUpdate = true;
    this.scene.add(rooftop);
  }

  private addRockObstacle(obstacle: TerrainObstacle): void {
    const random = seededRandom(
      seedToUint(
        `${this.result.normalizedSetup.seed}:${this.result.normalizedSetup.setupHash}:${obstacle.id}`,
      ),
    );
    const isFieldRock = obstacle.id.startsWith("field");
    const palette = isFieldRock
      ? ["#716b5e", "#817968", "#625f57"]
      : ["#5b5750", "#71695d", "#807568"];
    const variant = Math.floor(random() * palette.length);
    const rockMaterial = this.getTerrainMaterial(
      `${isFieldRock ? "field" : "rocky"}-rock-${variant}`,
      palette[variant]!,
      { roughness: 0.94 },
    );
    const highlightMaterial = this.getTerrainMaterial(
      `${isFieldRock ? "field" : "rocky"}-rock-cap`,
      isFieldRock ? "#9d937e" : "#a79b87",
      { roughness: 0.9 },
    );
    const rock = polishedMesh(this.getTerrainVisualGeometry("stone"), rockMaterial);
    rock.scale.set(
      obstacle.size.x * randomBetweenSeeded(random, 0.48, 0.66),
      obstacle.size.y * randomBetweenSeeded(random, 0.46, 0.62),
      obstacle.size.z * randomBetweenSeeded(random, 0.48, 0.66),
    );
    rock.rotation.set(
      randomBetweenSeeded(random, -0.35, 0.35),
      random() * Math.PI * 2,
      randomBetweenSeeded(random, -0.35, 0.35),
    );
    rock.position.set(
      obstacle.position.x,
      obstacle.position.y + obstacle.size.y / 2,
      obstacle.position.z,
    );
    rock.name = obstacle.id;
    this.scene.add(rock);

    const cap = polishedMesh(
      this.getTerrainObstacleGeometry("rock-cap", () => new THREE.TetrahedronGeometry(0.5, 0)),
      highlightMaterial,
    );
    cap.scale.set(
      obstacle.size.x * randomBetweenSeeded(random, 0.24, 0.4),
      obstacle.size.y * randomBetweenSeeded(random, 0.14, 0.26),
      obstacle.size.z * randomBetweenSeeded(random, 0.2, 0.34),
    );
    cap.rotation.set(
      randomBetweenSeeded(random, -0.7, -0.25),
      random() * Math.PI,
      randomBetweenSeeded(random, 0.15, 0.55),
    );
    cap.position.set(
      obstacle.position.x - obstacle.size.x * 0.12,
      obstacle.position.y + obstacle.size.y * 0.78,
      obstacle.position.z + obstacle.size.z * 0.08,
    );
    this.scene.add(cap);
  }

  private createUnits(): void {
    this.result.timeline.unitMeta.forEach((meta, index) => {
      const definition = this.registry.unitMap.get(meta.unitTypeId)!;
      const loadout = this.registry.loadoutMap.get(meta.loadoutId)!;
      const group = this.createUnitGroup(definition, meta.armyId, loadout);
      const sidewaysBuilt =
        definition.visual.archetype === "quadruped" || definition.visual.archetype === "elephant";
      group.userData.unitId = meta.id;
      group.userData.index = index;
      group.userData.unitSize = definition.size;
      group.userData.forwardAxis = sidewaysBuilt ? "x" : "z";
      group.userData.muzzleY =
        definition.visual.archetype === "quadruped"
          ? definition.size * 0.6
          : definition.visual.archetype === "elephant"
            ? definition.size * 1.0
            : definition.size * 1.15;
      group.rotation.order = "YXZ";
      group.traverse((child) => {
        child.userData.unitId = meta.id;
      });
      this.unitGroups.set(meta.id, group);
      this.scene.add(group);

      const marker = this.createUnitMarker(definition, meta.armyId);
      marker.userData.unitId = meta.id;
      this.unitMarkers.set(meta.id, marker);
      this.scene.add(marker);
    });
    this.syncUnits(0);
  }

  private createUnitGroup(
    definition: UnitDefinition,
    armyId: ArmyId,
    loadout: LoadoutDefinition,
  ): THREE.Group {
    const templateKey = `${armyId}:${definition.id}:${loadout.id}`;
    const cachedTemplate = this.unitModelTemplates.get(templateKey);
    if (cachedTemplate) {
      return cachedTemplate.clone(true);
    }

    const materials = this.createUnitMaterials(definition);
    const group = new THREE.Group();

    if (definition.id === "roman_legionary") {
      this.createRomanLegionary(group, definition, materials);
    } else if (definition.id === "medieval_knight") {
      this.createMedievalKnight(group, definition, materials);
    } else if (definition.id === "samurai") {
      this.createSamurai(group, definition, materials);
    } else if (definition.category === "modern") {
      this.createModernInfantry(group, definition, materials);
    } else if (definition.id === "wolf") {
      this.createWolf(group, definition, materials);
    } else if (definition.id === "grizzly_bear") {
      this.createGrizzlyBear(group, definition, materials);
    } else if (definition.id === "african_elephant") {
      this.createElephant(group, definition, materials);
    } else if (definition.visual.archetype === "warlord") {
      this.createWarlord(group, definition, materials);
    } else if (definition.visual.archetype === "powered_armor") {
      this.createPoweredArmor(group, definition, materials);
    } else if (definition.visual.archetype === "android") {
      this.createAndroid(group, definition, materials);
    } else {
      this.addHumanoidBase(group, definition.size, materials);
      group.userData.visualScale = 1.32;
    }

    this.addLoadoutDetails(group, definition, loadout, materials);
    this.addTeamTag(group, definition, armyId);
    group.userData.modelVariant = `${definition.id}:${loadout.id}`;
    this.compactUnitTemplate(group);
    this.unitModelTemplates.set(templateKey, group);
    return group.clone(true);
  }

  private createUnitMaterials(definition: UnitDefinition): UnitMaterials {
    const cached = this.unitMaterialSets.get(definition.id);
    if (cached) {
      return cached;
    }
    const fiction = definition.category === "fiction";
    const modern = definition.category === "modern";
    const materials = {
      primary: material(definition.visual.primaryColor, {
        roughness: fiction ? 0.44 : 0.66,
        metalness: modern || fiction ? 0.16 : 0.02,
      }),
      secondary: material(definition.visual.secondaryColor, {
        roughness: fiction ? 0.4 : 0.58,
        metalness: fiction ? 0.24 : 0.06,
      }),
      accent: material(definition.visual.accentColor, {
        roughness: fiction ? 0.32 : 0.48,
        metalness: fiction || modern ? 0.34 : 0.08,
      }),
      dark: material("#111827", { roughness: 0.62, metalness: modern || fiction ? 0.22 : 0.04 }),
      light: material("#f8fafc", { roughness: 0.5, metalness: 0.04 }),
      skin: material(fiction ? "#9ba6b2" : "#b98262", {
        roughness: 0.82,
        metalness: 0,
      }),
      leather: material("#5c3a1f", { roughness: 0.72 }),
      metal: material("#cbd5e1", { roughness: 0.34, metalness: 0.55 }),
      energy: material(definition.visual.accentColor, {
        roughness: 0.3,
        metalness: 0.06,
        emissive: definition.visual.accentColor,
        emissiveIntensity: fiction ? 0.34 : 0.08,
      }),
    };
    this.unitMaterialSets.set(definition.id, materials);
    return materials;
  }

  private createTeamTagMaterials(armyId: ArmyId): TeamTagMaterials {
    const cached = this.teamTagMaterialSets.get(armyId);
    if (cached) {
      return cached;
    }
    const team = teamVisuals[armyId];
    const bannerMaterial = material(team.banner, {
      roughness: 0.58,
      metalness: 0.03,
      side: THREE.DoubleSide,
    });
    const trimMaterial = material(team.trim, {
      roughness: 0.56,
    });
    const materials = { banner: bannerMaterial, trim: trimMaterial };
    this.teamTagMaterialSets.set(armyId, materials);
    return materials;
  }

  private addTeamTag(group: THREE.Group, definition: UnitDefinition, armyId: ArmyId): void {
    const scale = definition.size;
    const { banner: bannerMaterial, trim: trimMaterial } = this.createTeamTagMaterials(armyId);
    const isAnimal = definition.category === "animal";
    if (isAnimal) {
      const leftFlank = polishedMesh(
        new THREE.BoxGeometry(scale * 0.38, scale * 0.055, scale * 0.025),
        bannerMaterial,
      );
      const rightFlank = leftFlank.clone();
      const flankY = definition.visual.archetype === "elephant" ? 0.92 : 0.7;
      const flankZ = definition.visual.archetype === "elephant" ? 0.36 : 0.24;
      leftFlank.position.set(0, scale * flankY, scale * flankZ);
      rightFlank.position.set(0, scale * flankY, scale * -flankZ);
      group.add(leftFlank, rightFlank);
      return;
    }

    const chestStripe = polishedMesh(
      new THREE.BoxGeometry(scale * 0.38, scale * 0.04, scale * 0.035),
      bannerMaterial,
    );
    chestStripe.position.set(0, scale * 1.28, scale * 0.23);
    const leftShoulderTag = polishedMesh(
      new THREE.BoxGeometry(scale * 0.12, scale * 0.045, scale * 0.16),
      bannerMaterial,
    );
    leftShoulderTag.position.set(scale * -0.36, scale * 1.38, scale * 0.08);
    const backTag = polishedMesh(
      new THREE.BoxGeometry(scale * 0.28, scale * 0.04, scale * 0.025),
      trimMaterial,
    );
    backTag.position.set(0, scale * 1.26, scale * -0.24);
    group.add(chestStripe, leftShoulderTag, backTag);
  }

  private getUnitMarkerGeometries(scale: number): UnitMarkerGeometries {
    const key = scale.toFixed(4);
    const cached = this.unitMarkerGeometrySets.get(key);
    if (cached) {
      return cached;
    }
    const geometries = {
      ring: new THREE.TorusGeometry(scale * 0.65, scale * 0.016, 5, 36),
      selectionRing: new THREE.TorusGeometry(scale * 0.8, scale * 0.028, 6, 42),
    };
    this.unitMarkerGeometrySets.set(key, geometries);
    return geometries;
  }

  private createUnitMarker(definition: UnitDefinition, armyId: ArmyId): THREE.Group {
    const scale = definition.size;
    const team = teamVisuals[armyId];
    const geometries = this.getUnitMarkerGeometries(scale);
    const marker = new THREE.Group();
    const ring = new THREE.Mesh(
      geometries.ring,
      new THREE.MeshBasicMaterial({
        color: team.ring,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.visible = false;
    const selectionMaterial = new THREE.MeshBasicMaterial({
      color: team.trim,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    const selectionGroup = new THREE.Group();
    const selectionRing = new THREE.Mesh(geometries.selectionRing, selectionMaterial);
    selectionRing.rotation.x = Math.PI / 2;
    selectionRing.renderOrder = 20;
    selectionGroup.add(selectionRing);
    selectionGroup.visible = false;
    marker.add(ring, selectionGroup);
    marker.visible = false;
    marker.userData.ring = ring;
    marker.userData.ringMaterial = ring.material;
    marker.userData.baseRingColor = new THREE.Color(team.ring);
    marker.userData.selectionGroup = selectionGroup;
    marker.userData.selectionMaterial = selectionMaterial;
    return marker;
  }

  private addHumanoidBase(
    group: THREE.Group,
    scale: number,
    materials: UnitMaterials,
    options: {
      armored?: boolean;
      helmetMaterial?: THREE.MeshStandardMaterial;
      stance?: "rifle";
    } = {},
  ): void {
    const body = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.22, scale * 0.18, scale * 0.68, 12, 2),
      materials.primary,
    );
    body.position.y = scale * 1.08;
    const chest = polishedMesh(
      new RoundedBoxGeometry(scale * 0.5, scale * 0.4, scale * 0.22, 1, scale * 0.045),
      options.armored ? materials.metal : materials.secondary,
    );
    chest.position.set(0, scale * 1.2, scale * 0.055);
    const pelvis = polishedMesh(
      new RoundedBoxGeometry(scale * 0.38, scale * 0.22, scale * 0.24, 1, scale * 0.045),
      materials.primary,
    );
    pelvis.position.y = scale * 0.76;
    const head = polishedMesh(new THREE.SphereGeometry(scale * 0.205, 16, 10), materials.skin);
    head.scale.set(0.92, 1.06, 0.94);
    head.position.y = scale * 1.69;
    const helmet = polishedMesh(
      new THREE.SphereGeometry(scale * 0.25, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.48),
      options.helmetMaterial ?? materials.secondary,
    );
    helmet.scale.set(1, 0.9, 1.04);
    helmet.position.y = scale * 1.73;
    const helmetRim = polishedMesh(
      new THREE.TorusGeometry(scale * 0.205, scale * 0.025, 6, 18),
      options.helmetMaterial ?? materials.secondary,
    );
    helmetRim.rotation.x = Math.PI / 2;
    helmetRim.position.y = scale * 1.765;
    const neck = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.08, scale * 0.1, scale * 0.16, 8),
      materials.skin,
    );
    neck.position.y = scale * 1.48;
    const leftEye = polishedMesh(new THREE.SphereGeometry(scale * 0.018, 6, 4), materials.dark);
    const rightEye = leftEye.clone();
    leftEye.position.set(scale * -0.068, scale * 1.715, scale * 0.19);
    rightEye.position.set(scale * 0.068, scale * 1.715, scale * 0.19);
    const nose = polishedMesh(
      new THREE.ConeGeometry(scale * 0.028, scale * 0.085, 6),
      materials.skin,
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, scale * 1.675, scale * 0.215);
    const leftEar = polishedMesh(new THREE.SphereGeometry(scale * 0.038, 7, 5), materials.skin);
    const rightEar = leftEar.clone();
    leftEar.scale.z = 0.55;
    rightEar.scale.z = 0.55;
    leftEar.position.set(scale * -0.198, scale * 1.69, 0);
    rightEar.position.set(scale * 0.198, scale * 1.69, 0);
    const belt = polishedMesh(
      new RoundedBoxGeometry(scale * 0.44, scale * 0.09, scale * 0.25, 1, scale * 0.025),
      materials.leather,
    );
    belt.position.set(0, scale * 0.84, 0);
    const buckle = polishedMesh(
      new RoundedBoxGeometry(scale * 0.09, scale * 0.075, scale * 0.04, 1, scale * 0.012),
      materials.accent,
    );
    buckle.position.set(0, scale * 0.84, scale * 0.145);
    group.add(
      body,
      chest,
      pelvis,
      neck,
      head,
      helmet,
      helmetRim,
      leftEye,
      rightEye,
      nose,
      leftEar,
      rightEar,
      belt,
      buckle,
    );

    for (const side of [-1, 1]) {
      const rifleStance = options.stance === "rifle";
      const shoulderCenter = new THREE.Vector3(scale * side * 0.3, scale * 1.35, scale * 0.035);
      const elbowCenter = rifleStance
        ? new THREE.Vector3(
            scale * (side < 0 ? -0.25 : 0.3),
            scale * (side < 0 ? 1.15 : 1.13),
            scale * (side < 0 ? 0.18 : 0.08),
          )
        : new THREE.Vector3(scale * side * 0.39, scale * 1.06, scale * 0.15);
      const handCenter = rifleStance
        ? new THREE.Vector3(
            scale * (side < 0 ? -0.02 : 0.18),
            scale * (side < 0 ? 1.05 : 1.02),
            scale * (side < 0 ? 0.55 : 0.22),
          )
        : new THREE.Vector3(scale * side * 0.36, scale * 0.91, scale * 0.35);
      const shoulder = polishedMesh(
        new THREE.SphereGeometry(scale * 0.095, 8, 6),
        materials.secondary,
      );
      shoulder.scale.set(1.12, 0.9, 1);
      shoulder.position.copy(shoulderCenter);
      const upperArm = createCapsuleBetween(
        shoulderCenter,
        elbowCenter,
        scale * 0.06,
        materials.primary,
      );
      const elbow = polishedMesh(
        new THREE.SphereGeometry(scale * 0.062, 8, 6),
        materials.secondary,
      );
      elbow.position.copy(elbowCenter);
      const forearm = createCapsuleBetween(
        elbowCenter,
        handCenter,
        scale * 0.052,
        materials.secondary,
      );
      const hand = polishedMesh(new THREE.SphereGeometry(scale * 0.07, 8, 6), materials.skin);
      hand.position.copy(handCenter);

      const thigh = polishedMesh(
        new THREE.CapsuleGeometry(scale * 0.082, scale * 0.27, 5, 8),
        materials.primary,
      );
      thigh.position.set(scale * side * 0.14, scale * 0.58, 0);
      const knee = polishedMesh(new THREE.SphereGeometry(scale * 0.075, 8, 6), materials.secondary);
      knee.scale.z = 1.08;
      knee.position.set(scale * side * 0.14, scale * 0.4, scale * 0.025);
      const shin = polishedMesh(
        new THREE.CapsuleGeometry(scale * 0.068, scale * 0.23, 5, 8),
        materials.dark,
      );
      shin.position.set(scale * side * 0.14, scale * 0.25, scale * 0.015);
      const boot = polishedMesh(
        new RoundedBoxGeometry(scale * 0.17, scale * 0.13, scale * 0.29, 1, scale * 0.035),
        materials.dark,
      );
      boot.position.set(scale * side * 0.14, scale * 0.08, scale * 0.06);
      group.add(shoulder, upperArm, elbow, forearm, hand, thigh, knee, shin, boot);
    }

    if (options.armored) {
      const gorget = polishedMesh(
        new THREE.TorusGeometry(scale * 0.15, scale * 0.035, 6, 14, Math.PI),
        materials.metal,
      );
      gorget.rotation.x = Math.PI / 2;
      gorget.position.set(0, scale * 1.44, scale * 0.02);
      group.add(gorget);
    }
  }

  private addLoadoutDetails(
    group: THREE.Group,
    definition: UnitDefinition,
    loadout: LoadoutDefinition,
    materials: UnitMaterials,
  ): void {
    const scale = definition.size;
    const weapons = new Set(loadout.weapons);

    if (definition.id === "medieval_knight" && weapons.has("lance")) {
      const lanceShaft = polishedMesh(
        new THREE.CylinderGeometry(scale * 0.022, scale * 0.027, scale * 1.85, 8),
        materials.leather,
      );
      lanceShaft.rotation.z = Math.PI / 2.7;
      lanceShaft.position.set(scale * 0.34, scale * 1.45, scale * -0.2);
      const lanceHead = polishedMesh(
        new THREE.ConeGeometry(scale * 0.055, scale * 0.28, 8),
        materials.metal,
      );
      lanceHead.rotation.z = -Math.PI / 2.7;
      lanceHead.position.set(scale * 1.02, scale * 1.98, scale * -0.2);
      group.add(lanceShaft, lanceHead);
    }

    if (definition.id === "samurai") {
      if (weapons.has("yumi_bow")) {
        const bow = polishedMesh(
          new THREE.TorusGeometry(scale * 0.34, scale * 0.025, 6, 20, Math.PI * 1.55),
          materials.leather,
        );
        bow.rotation.z = -0.78;
        bow.position.set(scale * 0.48, scale * 1.14, scale * 0.32);
        const bowString = polishedMesh(
          new THREE.CylinderGeometry(scale * 0.008, scale * 0.008, scale * 0.62, 5),
          materials.light,
        );
        bowString.rotation.z = -0.78;
        bowString.position.set(scale * 0.48, scale * 1.14, scale * 0.34);
        const quiver = polishedMesh(
          new THREE.CylinderGeometry(scale * 0.08, scale * 0.065, scale * 0.56, 10),
          materials.leather,
        );
        quiver.rotation.z = -0.18;
        quiver.position.set(scale * -0.25, scale * 1.18, scale * -0.27);
        group.add(bow, bowString, quiver);
      }
      if (weapons.has("yari")) {
        const spearShaft = polishedMesh(
          new THREE.CylinderGeometry(scale * 0.018, scale * 0.018, scale * 1.75, 8),
          materials.leather,
        );
        spearShaft.rotation.z = Math.PI / 2.55;
        spearShaft.position.set(scale * 0.22, scale * 1.34, scale * 0.28);
        const spearHead = polishedMesh(
          new THREE.ConeGeometry(scale * 0.05, scale * 0.3, 8),
          materials.metal,
        );
        spearHead.rotation.z = -Math.PI / 2.55;
        spearHead.position.set(scale * 0.92, scale * 1.84, scale * 0.28);
        group.add(spearShaft, spearHead);
      }
    }

    if (definition.category === "modern") {
      if (weapons.has("grenade_m67")) {
        const grenade = polishedMesh(
          new THREE.SphereGeometry(scale * 0.075, 8, 6),
          materials.primary,
        );
        grenade.position.set(scale * -0.27, scale * 0.9, scale * 0.25);
        const grenadePin = polishedMesh(
          new THREE.TorusGeometry(scale * 0.035, scale * 0.008, 5, 10),
          materials.metal,
        );
        grenadePin.position.set(scale * -0.27, scale * 0.99, scale * 0.25);
        group.add(grenade, grenadePin);
      }
      if (loadout.toggles.extraAmmo === true) {
        for (const side of [-1, 1]) {
          const magazinePouch = polishedMesh(
            new THREE.BoxGeometry(scale * 0.14, scale * 0.2, scale * 0.1),
            materials.leather,
          );
          magazinePouch.position.set(scale * side * 0.28, scale * 0.9, scale * 0.27);
          group.add(magazinePouch);
        }
      }
      if (loadout.toggles.heavyArmor === true || loadout.toggles.armor === "heavy") {
        const chestPlate = polishedMesh(
          new THREE.BoxGeometry(scale * 0.58, scale * 0.5, scale * 0.12),
          materials.metal,
        );
        chestPlate.position.set(0, scale * 1.16, scale * 0.19);
        const collar = polishedMesh(
          new THREE.BoxGeometry(scale * 0.48, scale * 0.1, scale * 0.26),
          materials.secondary,
        );
        collar.position.set(0, scale * 1.43, 0);
        group.add(chestPlate, collar);
      }
    }

    if (definition.visual.archetype === "warlord") {
      if (loadout.toggles.strongerFearAura === true) {
        const fearHalo = polishedMesh(
          new THREE.TorusGeometry(scale * 0.88, scale * 0.035, 8, 42),
          materials.energy,
        );
        fearHalo.rotation.x = Math.PI / 2;
        fearHalo.position.y = scale * 0.14;
        group.add(fearHalo);
      }
      if (loadout.toggles.higherDeflection === true) {
        const deflectionHalo = polishedMesh(
          new THREE.TorusGeometry(scale * 0.66, scale * 0.025, 8, 36),
          materials.energy,
        );
        deflectionHalo.position.set(0, scale * 1.12, scale * 0.05);
        group.add(deflectionHalo);
      }
    }

    if (definition.visual.archetype === "powered_armor") {
      if (loadout.toggles.moreMissiles === true) {
        for (const side of [-1, 1]) {
          const pod = polishedMesh(
            new THREE.BoxGeometry(scale * 0.26, scale * 0.24, scale * 0.24),
            materials.dark,
          );
          pod.position.set(scale * side * 0.38, scale * 1.58, scale * 0.02);
          group.add(pod);
          for (let missile = 0; missile < 3; missile += 1) {
            const warhead = polishedMesh(
              new THREE.SphereGeometry(scale * 0.035, 7, 5),
              materials.accent,
            );
            warhead.position.set(
              scale * (side * 0.38 + (missile - 1) * 0.07),
              scale * 1.58,
              scale * 0.15,
            );
            group.add(warhead);
          }
        }
      }
      if (loadout.toggles.moreArmor === true) {
        const reinforcedChest = polishedMesh(
          new THREE.BoxGeometry(scale * 0.5, scale * 0.5, scale * 0.14),
          materials.metal,
        );
        reinforcedChest.position.set(0, scale * 1.13, scale * 0.25);
        const abdomenGuard = polishedMesh(
          new THREE.BoxGeometry(scale * 0.42, scale * 0.22, scale * 0.12),
          materials.accent,
        );
        abdomenGuard.position.set(0, scale * 0.72, scale * 0.18);
        group.add(reinforcedChest, abdomenGuard);
      }
      if (loadout.toggles.moreMobility === true) {
        for (const side of [-1, 1]) {
          const thruster = polishedMesh(
            new THREE.ConeGeometry(scale * 0.07, scale * 0.24, 10),
            materials.energy,
          );
          thruster.rotation.x = Math.PI;
          thruster.position.set(scale * side * 0.19, scale * 0.2, scale * -0.16);
          group.add(thruster);
        }
      }
    }

    if (definition.visual.archetype === "android") {
      if (loadout.toggles.heavyWeapon === true) {
        const heavyReceiver = polishedMesh(
          new RoundedBoxGeometry(scale * 0.18, scale * 0.16, scale * 0.84, 1, scale * 0.035),
          materials.metal,
        );
        heavyReceiver.position.set(scale * 0.16, scale * 1.05, scale * 0.34);
        const heavyBarrel = polishedMesh(
          new THREE.CylinderGeometry(scale * 0.035, scale * 0.035, scale * 0.62, 10),
          materials.dark,
        );
        heavyBarrel.rotation.x = Math.PI / 2;
        heavyBarrel.position.set(scale * 0.16, scale * 1.05, scale * 1.05);
        group.add(heavyReceiver, heavyBarrel);
      }
      if (loadout.toggles.fasterMobility === true) {
        for (const side of [-1, 1]) {
          const calfLight = polishedMesh(
            new THREE.BoxGeometry(scale * 0.06, scale * 0.24, scale * 0.04),
            materials.energy,
          );
          calfLight.position.set(scale * side * 0.14, scale * 0.34, scale * 0.13);
          group.add(calfLight);
        }
      }
    }
  }

  private compactUnitTemplate(group: THREE.Group): void {
    group.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        meshes.push(child as THREE.Mesh);
      }
    });
    if (meshes.some((mesh) => Array.isArray(mesh.material))) {
      return;
    }

    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    for (const mesh of meshes) {
      const source = mesh.geometry;
      const baked = source.index ? source.toNonIndexed() : source.clone();
      baked.applyMatrix4(mesh.matrixWorld);
      const bucket = buckets.get(mesh.material as THREE.Material) ?? [];
      bucket.push(baked);
      buckets.set(mesh.material as THREE.Material, bucket);
    }

    const mergedMeshes: THREE.Mesh[] = [];
    for (const [meshMaterial, geometries] of buckets) {
      const merged =
        geometries.length === 1 ? geometries[0]!.clone() : mergeGeometries(geometries, false);
      if (!merged) {
        for (const bucket of buckets.values()) {
          bucket.forEach((geometry) => geometry.dispose());
        }
        mergedMeshes.forEach((mesh) => mesh.geometry.dispose());
        return;
      }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      mergedMeshes.push(polishedMesh(merged, meshMaterial));
    }

    const sourceGeometries = new Set(meshes.map((mesh) => mesh.geometry));
    for (const geometry of sourceGeometries) {
      geometry.dispose();
    }
    for (const geometries of buckets.values()) {
      geometries.forEach((geometry) => geometry.dispose());
    }
    group.clear();
    group.add(...mergedMeshes);
    group.userData.sourcePartCount = meshes.length;
    group.userData.renderMeshCount = mergedMeshes.length;
  }

  private createRomanLegionary(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    this.addHumanoidBase(group, scale, materials, { helmetMaterial: materials.metal });
    const shieldX = scale * -0.44;
    const shieldY = scale * 1.08;
    const shieldZ = scale * 0.34;
    const scutum = polishedMesh(
      createCurvedPanelGeometry(scale * 0.44, scale * 0.78, scale * 0.075, scale * 0.06),
      materials.primary,
    );
    scutum.position.set(shieldX, shieldY, shieldZ);
    const topTrim = polishedMesh(
      new THREE.BoxGeometry(scale * 0.48, scale * 0.055, scale * 0.085),
      materials.accent,
    );
    const bottomTrim = topTrim.clone();
    topTrim.position.set(shieldX, shieldY + scale * 0.38, shieldZ + scale * 0.1);
    bottomTrim.position.set(shieldX, shieldY - scale * 0.38, shieldZ + scale * 0.1);
    const leftTrim = polishedMesh(
      new THREE.BoxGeometry(scale * 0.055, scale * 0.78, scale * 0.085),
      materials.accent,
    );
    const rightTrim = leftTrim.clone();
    leftTrim.position.set(shieldX - scale * 0.22, shieldY, shieldZ + scale * 0.05);
    rightTrim.position.set(shieldX + scale * 0.22, shieldY, shieldZ + scale * 0.05);
    const boss = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.08, scale * 0.08, scale * 0.045, 14),
      materials.metal,
    );
    boss.rotation.x = Math.PI / 2;
    boss.position.set(shieldX, shieldY, shieldZ + scale * 0.13);
    const shieldWingLeft = polishedMesh(
      new THREE.BoxGeometry(scale * 0.2, scale * 0.045, scale * 0.085),
      materials.accent,
    );
    const shieldWingRight = shieldWingLeft.clone();
    shieldWingLeft.rotation.z = -0.52;
    shieldWingRight.rotation.z = 0.52;
    shieldWingLeft.position.set(shieldX - scale * 0.08, shieldY, shieldZ + scale * 0.13);
    shieldWingRight.position.set(shieldX + scale * 0.08, shieldY, shieldZ + scale * 0.13);
    const crest = polishedMesh(
      new THREE.BoxGeometry(scale * 0.12, scale * 0.18, scale * 0.58),
      materials.primary,
    );
    crest.position.set(0, scale * 1.98, 0);
    const gladius = polishedMesh(
      new THREE.BoxGeometry(scale * 0.05, scale * 0.48, scale * 0.035),
      materials.metal,
    );
    gladius.rotation.z = -0.34;
    gladius.position.set(scale * 0.42, scale * 1.05, scale * 0.34);
    const pilum = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.018, scale * 0.018, scale * 1.35, 8),
      materials.leather,
    );
    pilum.rotation.z = Math.PI / 2.2;
    pilum.position.set(scale * 0.12, scale * 1.36, scale * -0.3);
    const leftCheekGuard = polishedMesh(
      new THREE.BoxGeometry(scale * 0.07, scale * 0.2, scale * 0.06),
      materials.metal,
    );
    const rightCheekGuard = leftCheekGuard.clone();
    leftCheekGuard.position.set(scale * -0.18, scale * 1.65, scale * 0.08);
    rightCheekGuard.position.set(scale * 0.18, scale * 1.65, scale * 0.08);
    group.add(
      scutum,
      topTrim,
      bottomTrim,
      leftTrim,
      rightTrim,
      boss,
      shieldWingLeft,
      shieldWingRight,
      crest,
      leftCheekGuard,
      rightCheekGuard,
      gladius,
      pilum,
    );
    group.userData.visualScale = 1.3;
    return group;
  }

  private createMedievalKnight(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    this.addHumanoidBase(group, scale, materials, {
      armored: true,
      helmetMaterial: materials.metal,
    });
    const helm = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.2, scale * 0.23, scale * 0.32, 14),
      materials.metal,
    );
    helm.position.y = scale * 1.68;
    const visor = polishedMesh(
      new THREE.BoxGeometry(scale * 0.28, scale * 0.055, scale * 0.06),
      materials.dark,
    );
    visor.position.set(0, scale * 1.72, scale * 0.22);
    const leftShoulder = polishedMesh(
      new THREE.BoxGeometry(scale * 0.22, scale * 0.14, scale * 0.3),
      materials.metal,
    );
    const rightShoulder = leftShoulder.clone();
    leftShoulder.position.set(scale * -0.34, scale * 1.36, scale * 0.04);
    rightShoulder.position.set(scale * 0.34, scale * 1.36, scale * 0.04);
    const kiteShield = this.createKiteShield(scale, materials.accent);
    kiteShield.position.set(scale * -0.44, scale * 1.06, scale * 0.31);
    const shieldCrossVertical = polishedMesh(
      new THREE.BoxGeometry(scale * 0.055, scale * 0.54, scale * 0.04),
      materials.light,
    );
    shieldCrossVertical.position.set(scale * -0.44, scale * 1.08, scale * 0.33);
    const shieldCrossHorizontal = polishedMesh(
      new THREE.BoxGeometry(scale * 0.34, scale * 0.055, scale * 0.04),
      materials.light,
    );
    shieldCrossHorizontal.position.set(scale * -0.44, scale * 1.18, scale * 0.33);
    const swordBlade = polishedMesh(
      new THREE.BoxGeometry(scale * 0.045, scale * 0.82, scale * 0.035),
      materials.metal,
    );
    swordBlade.rotation.z = -0.5;
    swordBlade.position.set(scale * 0.52, scale * 1.14, scale * 0.34);
    const swordGuard = polishedMesh(
      new THREE.BoxGeometry(scale * 0.22, scale * 0.035, scale * 0.05),
      materials.accent,
    );
    swordGuard.rotation.z = -0.5;
    swordGuard.position.set(scale * 0.35, scale * 0.84, scale * 0.34);
    group.add(
      helm,
      visor,
      leftShoulder,
      rightShoulder,
      kiteShield,
      shieldCrossVertical,
      shieldCrossHorizontal,
      swordBlade,
      swordGuard,
    );
    group.userData.visualScale = 1.25;
    return group;
  }

  private createSamurai(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    this.addHumanoidBase(group, scale, materials, { helmetMaterial: materials.dark });
    for (let row = 0; row < 4; row += 1) {
      const plate = polishedMesh(
        new THREE.BoxGeometry(scale * 0.54, scale * 0.055, scale * 0.24),
        row % 2 === 0 ? materials.secondary : materials.primary,
      );
      plate.position.set(0, scale * (1.28 - row * 0.1), scale * 0.12);
      group.add(plate);
    }
    const kabutoCrest = polishedMesh(
      new THREE.ConeGeometry(scale * 0.055, scale * 0.38, 8),
      materials.accent,
    );
    kabutoCrest.rotation.z = Math.PI;
    kabutoCrest.position.set(0, scale * 1.98, scale * 0.02);
    const leftHorn = polishedMesh(
      new THREE.ConeGeometry(scale * 0.035, scale * 0.32, 8),
      materials.accent,
    );
    const rightHorn = polishedMesh(
      new THREE.ConeGeometry(scale * 0.035, scale * 0.32, 8),
      materials.accent,
    );
    leftHorn.rotation.z = -0.78;
    rightHorn.rotation.z = 0.78;
    leftHorn.position.set(scale * -0.18, scale * 1.92, 0);
    rightHorn.position.set(scale * 0.18, scale * 1.92, 0);
    const shoulderLeft = polishedMesh(
      new THREE.BoxGeometry(scale * 0.24, scale * 0.1, scale * 0.28),
      materials.secondary,
    );
    const shoulderRight = shoulderLeft.clone();
    shoulderLeft.position.set(scale * -0.36, scale * 1.28, scale * 0.05);
    shoulderRight.position.set(scale * 0.36, scale * 1.28, scale * 0.05);
    const blade = polishedMesh(
      new THREE.BoxGeometry(scale * 0.035, scale * 0.72, scale * 0.025),
      materials.metal,
    );
    blade.rotation.z = -0.72;
    blade.position.set(scale * 0.48, scale * 1.12, scale * 0.34);
    const handle = polishedMesh(
      new THREE.BoxGeometry(scale * 0.055, scale * 0.28, scale * 0.04),
      materials.dark,
    );
    handle.rotation.z = -0.72;
    handle.position.set(scale * 0.24, scale * 0.84, scale * 0.34);
    const sash = polishedMesh(
      new THREE.BoxGeometry(scale * 0.58, scale * 0.08, scale * 0.26),
      materials.accent,
    );
    sash.position.set(0, scale * 0.94, scale * 0.04);
    for (const side of [-1, 0, 1]) {
      const skirtPlate = polishedMesh(
        new THREE.BoxGeometry(scale * 0.17, scale * 0.34, scale * 0.08),
        side === 0 ? materials.primary : materials.secondary,
      );
      skirtPlate.position.set(scale * side * 0.17, scale * 0.72, scale * 0.05);
      group.add(skirtPlate);
    }
    group.add(kabutoCrest, leftHorn, rightHorn, shoulderLeft, shoulderRight, blade, handle, sash);
    group.userData.visualScale = 1.28;
    return group;
  }

  private createModernInfantry(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    this.addHumanoidBase(group, scale, materials, {
      armored: true,
      helmetMaterial: materials.primary,
      stance: "rifle",
    });
    const vest = polishedMesh(
      new RoundedBoxGeometry(scale * 0.52, scale * 0.44, scale * 0.25, 1, scale * 0.055),
      materials.secondary,
    );
    vest.position.set(0, scale * 1.12, scale * 0.1);
    const helmetBand = polishedMesh(
      new THREE.TorusGeometry(scale * 0.208, scale * 0.018, 5, 18),
      materials.dark,
    );
    helmetBand.rotation.x = Math.PI / 2;
    helmetBand.position.set(0, scale * 1.72, 0);
    const rifle = polishedMesh(
      new RoundedBoxGeometry(scale * 0.12, scale * 0.1, scale * 0.66, 1, scale * 0.025),
      materials.dark,
    );
    rifle.position.set(scale * 0.1, scale * 1.04, scale * 0.33);
    const barrel = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.018, scale * 0.021, scale * 0.42, 8),
      materials.dark,
    );
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(scale * 0.1, scale * 1.04, scale * 0.86);
    const rifleStock = polishedMesh(
      new RoundedBoxGeometry(scale * 0.2, scale * 0.16, scale * 0.3, 1, scale * 0.035),
      materials.leather,
    );
    rifleStock.position.set(scale * 0.1, scale * 1.05, scale * -0.14);
    const rifleMagazine = polishedMesh(
      new RoundedBoxGeometry(scale * 0.11, scale * 0.22, scale * 0.13, 1, scale * 0.02),
      materials.dark,
    );
    rifleMagazine.rotation.x = -0.18;
    rifleMagazine.position.set(scale * 0.1, scale * 0.91, scale * 0.22);
    const rifleOptic = polishedMesh(
      new RoundedBoxGeometry(scale * 0.1, scale * 0.09, scale * 0.18, 1, scale * 0.025),
      materials.accent,
    );
    rifleOptic.position.set(scale * 0.1, scale * 1.16, scale * 0.42);
    const rifleGrip = polishedMesh(
      new RoundedBoxGeometry(scale * 0.09, scale * 0.19, scale * 0.1, 1, scale * 0.02),
      materials.dark,
    );
    rifleGrip.rotation.x = -0.16;
    rifleGrip.position.set(scale * 0.1, scale * 0.92, scale * 0.04);
    const handguard = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.058, scale * 0.058, scale * 0.34, 8),
      materials.primary,
    );
    handguard.rotation.x = Math.PI / 2;
    handguard.position.set(scale * 0.1, scale * 1.04, scale * 0.65);
    const backpack = polishedMesh(
      new RoundedBoxGeometry(scale * 0.36, scale * 0.44, scale * 0.2, 1, scale * 0.045),
      materials.dark,
    );
    backpack.position.set(0, scale * 1.12, scale * -0.2);
    const pouchLeft = polishedMesh(
      new RoundedBoxGeometry(scale * 0.13, scale * 0.12, scale * 0.09, 1, scale * 0.025),
      materials.leather,
    );
    const pouchRight = pouchLeft.clone();
    pouchLeft.position.set(scale * -0.17, scale * 0.98, scale * 0.24);
    pouchRight.position.set(scale * 0.17, scale * 0.98, scale * 0.24);
    group.add(
      vest,
      helmetBand,
      rifle,
      barrel,
      rifleStock,
      rifleMagazine,
      rifleOptic,
      rifleGrip,
      handguard,
      backpack,
      pouchLeft,
      pouchRight,
    );

    if (definition.id === "special_operations_soldier") {
      const visor = polishedMesh(
        new THREE.BoxGeometry(scale * 0.3, scale * 0.07, scale * 0.08),
        materials.energy,
      );
      visor.position.set(0, scale * 1.73, scale * 0.23);
      const leftTube = polishedMesh(
        new THREE.CylinderGeometry(scale * 0.025, scale * 0.025, scale * 0.22, 8),
        materials.dark,
      );
      const rightTube = leftTube.clone();
      leftTube.rotation.x = Math.PI / 2;
      rightTube.rotation.x = Math.PI / 2;
      leftTube.position.set(scale * -0.06, scale * 1.82, scale * 0.32);
      rightTube.position.set(scale * 0.06, scale * 1.82, scale * 0.32);
      const suppressor = polishedMesh(
        new THREE.CylinderGeometry(scale * 0.022, scale * 0.022, scale * 0.34, 8),
        materials.dark,
      );
      suppressor.rotation.x = Math.PI / 2;
      suppressor.position.set(scale * 0.1, scale * 1.04, scale * 1.15);
      group.add(visor, leftTube, rightTube, suppressor);
    } else if (definition.id === "us_marine") {
      const shoulderPatch = polishedMesh(
        new THREE.BoxGeometry(scale * 0.08, scale * 0.11, scale * 0.04),
        materials.accent,
      );
      shoulderPatch.position.set(scale * 0.39, scale * 1.28, scale * 0.08);
      group.add(shoulderPatch);
    }

    group.userData.visualScale = 1.28;
    return group;
  }

  private createWolf(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    const body = polishedMesh(
      new THREE.CapsuleGeometry(scale * 0.18, scale * 0.9, 8, 12),
      materials.primary,
    );
    body.rotation.z = Math.PI / 2;
    body.position.y = scale * 0.58;
    const chest = polishedMesh(new THREE.IcosahedronGeometry(scale * 0.2, 1), materials.secondary);
    chest.scale.set(1.15, 0.9, 0.8);
    chest.position.set(scale * 0.45, scale * 0.62, 0);
    const haunches = polishedMesh(new THREE.IcosahedronGeometry(scale * 0.2, 1), materials.primary);
    haunches.scale.set(1.2, 0.95, 0.9);
    haunches.position.set(scale * -0.43, scale * 0.61, 0);
    const head = polishedMesh(new THREE.IcosahedronGeometry(scale * 0.2, 1), materials.primary);
    head.scale.set(1.05, 0.82, 0.78);
    head.position.set(scale * 0.78, scale * 0.78, 0);
    const snout = polishedMesh(
      new THREE.ConeGeometry(scale * 0.08, scale * 0.24, 8),
      materials.secondary,
    );
    snout.rotation.z = -Math.PI / 2;
    snout.position.set(scale * 0.97, scale * 0.76, 0);
    const leftEar = polishedMesh(
      new THREE.ConeGeometry(scale * 0.045, scale * 0.18, 8),
      materials.dark,
    );
    const rightEar = leftEar.clone();
    leftEar.position.set(scale * 0.72, scale * 0.98, scale * 0.08);
    rightEar.position.set(scale * 0.72, scale * 0.98, scale * -0.08);
    const leftEye = polishedMesh(new THREE.SphereGeometry(scale * 0.035, 7, 5), materials.accent);
    const rightEye = leftEye.clone();
    leftEye.position.set(scale * 0.91, scale * 0.83, scale * 0.13);
    rightEye.position.set(scale * 0.91, scale * 0.83, scale * -0.13);
    const nose = polishedMesh(new THREE.SphereGeometry(scale * 0.07, 8, 6), materials.dark);
    nose.position.set(scale * 1.08, scale * 0.76, 0);
    const jaw = polishedMesh(
      new RoundedBoxGeometry(scale * 0.22, scale * 0.07, scale * 0.14, 1, scale * 0.018),
      materials.secondary,
    );
    jaw.position.set(scale * 0.94, scale * 0.67, 0);
    for (const x of [-0.42, 0.32]) {
      for (const z of [-0.12, 0.12]) {
        const hip = new THREE.Vector3(scale * x, scale * 0.53, scale * z);
        const hock = new THREE.Vector3(
          scale * (x < 0 ? x - 0.07 : x + 0.05),
          scale * 0.27,
          scale * z,
        );
        const ankle = new THREE.Vector3(
          scale * (x < 0 ? x - 0.02 : x + 0.09),
          scale * 0.11,
          scale * z,
        );
        const upperLeg = createCapsuleBetween(hip, hock, scale * 0.045, materials.primary);
        const lowerLeg = createCapsuleBetween(hock, ankle, scale * 0.035, materials.dark);
        const paw = polishedMesh(
          new RoundedBoxGeometry(scale * 0.18, scale * 0.075, scale * 0.11, 1, scale * 0.025),
          materials.dark,
        );
        paw.position.set(ankle.x + scale * 0.035, scale * 0.055, ankle.z);
        group.add(upperLeg, lowerLeg, paw);
      }
    }
    const tail = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.035, scale * 0.055, scale * 0.48, 8),
      materials.primary,
    );
    tail.rotation.z = Math.PI / 2.7;
    tail.position.set(scale * -0.72, scale * 0.72, 0);
    group.add(
      body,
      chest,
      haunches,
      head,
      snout,
      leftEar,
      rightEar,
      leftEye,
      rightEye,
      nose,
      jaw,
      tail,
    );
    group.userData.visualScale = 1.35;
    return group;
  }

  private createGrizzlyBear(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    const body = polishedMesh(
      new THREE.CapsuleGeometry(scale * 0.28, scale * 0.9, 8, 12),
      materials.primary,
    );
    body.rotation.z = Math.PI / 2;
    body.position.y = scale * 0.66;
    const shoulderHump = polishedMesh(
      new THREE.IcosahedronGeometry(scale * 0.34, 1),
      materials.secondary,
    );
    shoulderHump.scale.set(1.08, 0.72, 0.82);
    shoulderHump.position.set(scale * 0.18, scale * 0.92, 0);
    const head = polishedMesh(new THREE.IcosahedronGeometry(scale * 0.24, 1), materials.primary);
    head.scale.set(1.08, 0.92, 0.88);
    head.position.set(scale * 0.78, scale * 0.78, 0);
    const muzzle = polishedMesh(
      new THREE.ConeGeometry(scale * 0.11, scale * 0.28, 10),
      materials.secondary,
    );
    muzzle.rotation.z = -Math.PI / 2;
    muzzle.position.set(scale * 1.0, scale * 0.74, 0);
    const leftEar = polishedMesh(new THREE.SphereGeometry(scale * 0.075, 8, 6), materials.dark);
    const rightEar = leftEar.clone();
    leftEar.position.set(scale * 0.68, scale * 0.99, scale * 0.16);
    rightEar.position.set(scale * 0.68, scale * 0.99, scale * -0.16);
    const leftEye = polishedMesh(new THREE.SphereGeometry(scale * 0.035, 7, 5), materials.accent);
    const rightEye = leftEye.clone();
    leftEye.position.set(scale * 0.91, scale * 0.82, scale * 0.16);
    rightEye.position.set(scale * 0.91, scale * 0.82, scale * -0.16);
    const nose = polishedMesh(new THREE.SphereGeometry(scale * 0.09, 9, 7), materials.dark);
    nose.position.set(scale * 1.12, scale * 0.74, 0);
    for (const x of [-0.42, 0.32]) {
      for (const z of [-0.16, 0.16]) {
        const hip = new THREE.Vector3(scale * x, scale * 0.6, scale * z);
        const hock = new THREE.Vector3(
          scale * (x < 0 ? x - 0.04 : x + 0.05),
          scale * 0.32,
          scale * z,
        );
        const ankle = new THREE.Vector3(
          scale * (x < 0 ? x - 0.01 : x + 0.08),
          scale * 0.13,
          scale * z,
        );
        const upperLeg = createCapsuleBetween(hip, hock, scale * 0.085, materials.primary);
        const lowerLeg = createCapsuleBetween(hock, ankle, scale * 0.07, materials.dark);
        const paw = polishedMesh(
          new RoundedBoxGeometry(scale * 0.24, scale * 0.11, scale * 0.18, 1, scale * 0.035),
          materials.dark,
        );
        paw.position.set(ankle.x + scale * 0.045, scale * 0.075, ankle.z);
        group.add(upperLeg, lowerLeg, paw);
      }
    }
    group.add(body, shoulderHump, head, muzzle, leftEar, rightEar, leftEye, rightEye, nose);
    group.userData.visualScale = 1.12;
    return group;
  }

  private createElephant(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    const body = polishedMesh(
      new THREE.CapsuleGeometry(scale * 0.34, scale * 1.24, 10, 14),
      materials.primary,
    );
    body.rotation.z = Math.PI / 2;
    body.position.y = scale * 0.74;
    const head = polishedMesh(new THREE.SphereGeometry(scale * 0.32, 16, 12), materials.secondary);
    head.scale.set(1.08, 0.95, 0.9);
    head.position.set(scale * 0.88, scale * 0.88, 0);
    for (const x of [-0.38, 0.42]) {
      for (const z of [-0.24, 0.24]) {
        const leg = polishedMesh(
          new THREE.CylinderGeometry(scale * 0.09, scale * 0.11, scale * 0.66, 10),
          materials.secondary,
        );
        leg.position.set(scale * x, scale * 0.32, scale * z);
        group.add(leg);
      }
    }
    const trunk = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.055, scale * 0.095, scale * 0.84, 12),
      materials.secondary,
    );
    trunk.rotation.z = Math.PI / 3.2;
    trunk.position.set(scale * 1.1, scale * 0.53, 0);
    const leftTusk = polishedMesh(
      new THREE.ConeGeometry(scale * 0.028, scale * 0.42, 10),
      materials.light,
    );
    const rightTusk = leftTusk.clone();
    leftTusk.rotation.z = -Math.PI / 2.4;
    rightTusk.rotation.z = -Math.PI / 2.4;
    leftTusk.position.set(scale * 1.16, scale * 0.8, scale * 0.14);
    rightTusk.position.set(scale * 1.16, scale * 0.8, scale * -0.14);
    const leftEye = polishedMesh(new THREE.SphereGeometry(scale * 0.025, 8, 6), materials.dark);
    const rightEye = leftEye.clone();
    leftEye.position.set(scale * 1.02, scale * 0.98, scale * 0.28);
    rightEye.position.set(scale * 1.02, scale * 0.98, scale * -0.28);
    const leftEar = polishedMesh(new THREE.CircleGeometry(scale * 0.24, 18), materials.primary);
    const rightEar = leftEar.clone();
    leftEar.rotation.y = Math.PI / 2;
    rightEar.rotation.y = Math.PI / 2;
    leftEar.position.set(scale * 0.68, scale * 0.92, scale * 0.32);
    rightEar.position.set(scale * 0.68, scale * 0.92, scale * -0.32);
    const tail = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.018, scale * 0.028, scale * 0.42, 8),
      materials.dark,
    );
    tail.rotation.z = Math.PI / 2.5;
    tail.position.set(scale * -0.82, scale * 0.7, 0);
    group.add(body, head, trunk, leftTusk, rightTusk, leftEye, rightEye, leftEar, rightEar, tail);
    group.userData.visualScale = 1.08;
    return group;
  }

  private createWarlord(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    this.addHumanoidBase(group, scale, materials, {
      armored: true,
      helmetMaterial: materials.dark,
    });
    const cloak = polishedMesh(
      new THREE.ConeGeometry(scale * 0.58, scale * 1.25, 18, 1, true),
      materials.secondary,
    );
    cloak.position.set(0, scale * 0.84, scale * -0.18);
    cloak.rotation.x = Math.PI;
    const hood = polishedMesh(
      new THREE.ConeGeometry(scale * 0.28, scale * 0.42, 14),
      materials.dark,
    );
    hood.position.y = scale * 1.84;
    const mask = polishedMesh(
      new THREE.BoxGeometry(scale * 0.25, scale * 0.22, scale * 0.06),
      materials.metal,
    );
    mask.position.set(0, scale * 1.68, scale * 0.22);
    const eyeSlit = polishedMesh(
      new THREE.BoxGeometry(scale * 0.2, scale * 0.035, scale * 0.025),
      materials.energy,
    );
    eyeSlit.position.set(0, scale * 1.72, scale * 0.26);
    const chestRune = polishedMesh(
      new THREE.TorusGeometry(scale * 0.13, scale * 0.035, 7, 20),
      materials.energy,
    );
    chestRune.position.set(0, scale * 1.22, scale * 0.24);
    const leftPauldron = polishedMesh(
      new THREE.SphereGeometry(scale * 0.22, 10, 7, 0, Math.PI * 2, 0, Math.PI / 2),
      materials.metal,
    );
    const rightPauldron = leftPauldron.clone();
    leftPauldron.position.set(scale * -0.4, scale * 1.4, 0);
    rightPauldron.position.set(scale * 0.4, scale * 1.4, 0);
    const blade = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.025, scale * 0.035, scale * 1.25, 10),
      materials.energy,
    );
    blade.rotation.z = Math.PI / 2;
    blade.position.set(scale * 0.7, scale * 1.2, scale * 0.36);
    const bladeHilt = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.055, scale * 0.055, scale * 0.34, 10),
      materials.dark,
    );
    bladeHilt.rotation.z = Math.PI / 2;
    bladeHilt.position.set(scale * 0.04, scale * 1.2, scale * 0.36);
    const aura = polishedMesh(
      new THREE.TorusGeometry(scale * 0.62, scale * 0.018, 8, 36),
      materials.energy,
    );
    aura.rotation.x = Math.PI / 2;
    aura.position.y = scale * 0.05;
    group.add(
      cloak,
      hood,
      mask,
      eyeSlit,
      chestRune,
      leftPauldron,
      rightPauldron,
      blade,
      bladeHilt,
      aura,
    );
    group.userData.visualScale = 1.28;
    return group;
  }

  private createPoweredArmor(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    const torso = polishedMesh(
      new RoundedBoxGeometry(scale * 0.58, scale * 0.8, scale * 0.36, 1, scale * 0.07),
      materials.primary,
    );
    torso.position.y = scale * 1.08;
    const helmet = polishedMesh(
      new RoundedBoxGeometry(scale * 0.34, scale * 0.32, scale * 0.3, 1, scale * 0.06),
      materials.primary,
    );
    helmet.position.y = scale * 1.68;
    const faceplate = polishedMesh(
      new THREE.BoxGeometry(scale * 0.24, scale * 0.07, scale * 0.045),
      materials.energy,
    );
    faceplate.position.set(0, scale * 1.7, scale * 0.18);
    const chestReactor = polishedMesh(
      new THREE.TorusGeometry(scale * 0.13, scale * 0.04, 8, 24),
      materials.energy,
    );
    chestReactor.position.set(0, scale * 1.17, scale * 0.23);
    for (const x of [-0.42, 0.42]) {
      const shoulder = polishedMesh(
        new RoundedBoxGeometry(scale * 0.28, scale * 0.2, scale * 0.42, 1, scale * 0.055),
        materials.accent,
      );
      shoulder.position.set(scale * x, scale * 1.38, 0);
      const arm = polishedMesh(
        new RoundedBoxGeometry(scale * 0.16, scale * 0.58, scale * 0.18, 1, scale * 0.04),
        materials.primary,
      );
      arm.position.set(scale * x, scale * 0.95, scale * 0.02);
      const repulsor = polishedMesh(
        new THREE.SphereGeometry(scale * 0.06, 10, 8),
        materials.energy,
      );
      repulsor.position.set(scale * x, scale * 0.68, scale * 0.11);
      const gauntlet = polishedMesh(
        new RoundedBoxGeometry(scale * 0.2, scale * 0.22, scale * 0.24, 1, scale * 0.045),
        materials.metal,
      );
      gauntlet.position.set(scale * x, scale * 0.7, 0);
      group.add(shoulder, arm, gauntlet, repulsor);
    }
    for (const x of [-0.17, 0.17]) {
      const leg = polishedMesh(
        new RoundedBoxGeometry(scale * 0.16, scale * 0.68, scale * 0.2, 1, scale * 0.04),
        materials.primary,
      );
      leg.position.set(scale * x, scale * 0.34, 0);
      const knee = polishedMesh(
        new RoundedBoxGeometry(scale * 0.18, scale * 0.15, scale * 0.12, 1, scale * 0.035),
        materials.accent,
      );
      knee.position.set(scale * x, scale * 0.48, scale * 0.14);
      const boot = polishedMesh(
        new RoundedBoxGeometry(scale * 0.22, scale * 0.16, scale * 0.34, 1, scale * 0.045),
        materials.dark,
      );
      boot.position.set(scale * x, scale * 0.08, scale * 0.06);
      group.add(leg, knee, boot);
    }
    const jetpack = polishedMesh(
      new RoundedBoxGeometry(scale * 0.38, scale * 0.62, scale * 0.16, 1, scale * 0.045),
      materials.dark,
    );
    jetpack.position.set(0, scale * 1.08, scale * -0.3);
    const leftWing = polishedMesh(
      new THREE.BoxGeometry(scale * 0.11, scale * 0.42, scale * 0.86),
      materials.accent,
    );
    const rightWing = leftWing.clone();
    leftWing.position.set(scale * -0.3, scale * 1.14, scale * -0.48);
    rightWing.position.set(scale * 0.3, scale * 1.14, scale * -0.48);
    const missilePod = polishedMesh(
      new RoundedBoxGeometry(scale * 0.46, scale * 0.12, scale * 0.18, 1, scale * 0.035),
      materials.dark,
    );
    missilePod.position.set(0, scale * 1.55, scale * -0.18);
    const forearmBlaster = polishedMesh(
      new RoundedBoxGeometry(scale * 0.18, scale * 0.16, scale * 0.42, 1, scale * 0.035),
      materials.dark,
    );
    forearmBlaster.position.set(scale * 0.48, scale * 0.88, scale * 0.22);
    const blasterMuzzle = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.06, scale * 0.06, scale * 0.1, 10),
      materials.energy,
    );
    blasterMuzzle.rotation.x = Math.PI / 2;
    blasterMuzzle.position.set(scale * 0.48, scale * 0.88, scale * 0.48);
    group.add(
      torso,
      helmet,
      faceplate,
      chestReactor,
      jetpack,
      leftWing,
      rightWing,
      missilePod,
      forearmBlaster,
      blasterMuzzle,
    );
    group.userData.visualScale = 1.18;
    return group;
  }

  private createAndroid(
    group: THREE.Group,
    definition: UnitDefinition,
    materials: UnitMaterials,
  ): THREE.Group {
    const scale = definition.size;
    const torso = polishedMesh(
      new RoundedBoxGeometry(scale * 0.42, scale * 0.7, scale * 0.24, 1, scale * 0.055),
      materials.primary,
    );
    torso.position.y = scale * 1.08;
    const head = polishedMesh(
      new RoundedBoxGeometry(scale * 0.28, scale * 0.24, scale * 0.24, 1, scale * 0.045),
      materials.primary,
    );
    head.position.y = scale * 1.62;
    const visor = polishedMesh(
      new THREE.BoxGeometry(scale * 0.24, scale * 0.05, scale * 0.045),
      materials.energy,
    );
    visor.position.set(0, scale * 1.62, scale * 0.15);
    const chestCore = polishedMesh(new THREE.SphereGeometry(scale * 0.11, 10, 8), materials.energy);
    chestCore.position.set(0, scale * 1.16, scale * 0.16);
    for (const x of [-0.32, 0.32]) {
      const shoulderCenter = new THREE.Vector3(scale * x, scale * 1.35, 0);
      const elbowCenter = new THREE.Vector3(
        scale * (x < 0 ? -0.25 : 0.29),
        scale * 1.17,
        scale * (x < 0 ? 0.18 : 0.08),
      );
      const handCenter = new THREE.Vector3(
        scale * (x < 0 ? -0.01 : 0.16),
        scale * (x < 0 ? 1.07 : 1.05),
        scale * (x < 0 ? 0.53 : 0.23),
      );
      const upperArm = createCapsuleBetween(
        shoulderCenter,
        elbowCenter,
        scale * 0.045,
        materials.secondary,
      );
      const forearm = createCapsuleBetween(
        elbowCenter,
        handCenter,
        scale * 0.04,
        materials.secondary,
      );
      const elbowJoint = polishedMesh(
        new THREE.SphereGeometry(scale * 0.055, 8, 6),
        materials.energy,
      );
      elbowJoint.position.copy(elbowCenter);
      const hand = polishedMesh(new THREE.SphereGeometry(scale * 0.052, 8, 6), materials.metal);
      hand.position.copy(handCenter);
      const leg = polishedMesh(
        new THREE.CylinderGeometry(scale * 0.06, scale * 0.055, scale * 0.58, 8),
        materials.secondary,
      );
      leg.position.set(scale * (x * 0.42), scale * 0.36, 0);
      const shoulderJoint = polishedMesh(
        new THREE.SphereGeometry(scale * 0.08, 8, 6),
        materials.energy,
      );
      shoulderJoint.position.copy(shoulderCenter);
      const foot = polishedMesh(
        new RoundedBoxGeometry(scale * 0.16, scale * 0.1, scale * 0.28, 1, scale * 0.03),
        materials.dark,
      );
      foot.position.set(scale * (x * 0.42), scale * 0.06, scale * 0.06);
      group.add(upperArm, forearm, elbowJoint, hand, shoulderJoint, leg, foot);
    }
    const antenna = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.01, scale * 0.012, scale * 0.34, 6),
      materials.energy,
    );
    antenna.position.set(scale * 0.12, scale * 1.88, 0);
    const rifle = polishedMesh(
      new RoundedBoxGeometry(scale * 0.1, scale * 0.075, scale * 0.72, 1, scale * 0.02),
      materials.dark,
    );
    rifle.position.set(scale * 0.16, scale * 1.05, scale * 0.3);
    const rifleBarrel = polishedMesh(
      new THREE.CylinderGeometry(scale * 0.022, scale * 0.022, scale * 0.46, 8),
      materials.dark,
    );
    rifleBarrel.rotation.x = Math.PI / 2;
    rifleBarrel.position.set(scale * 0.16, scale * 1.05, scale * 0.88);
    group.add(torso, head, visor, chestCore, antenna, rifle, rifleBarrel);
    group.userData.visualScale = 1.3;
    return group;
  }

  private createKiteShield(scale: number, shieldMaterial: THREE.MeshStandardMaterial): THREE.Mesh {
    const shape = new THREE.Shape();
    shape.moveTo(0, scale * 0.45);
    shape.lineTo(scale * 0.28, scale * 0.14);
    shape.lineTo(scale * 0.2, scale * -0.34);
    shape.lineTo(0, scale * -0.52);
    shape.lineTo(scale * -0.2, scale * -0.34);
    shape.lineTo(scale * -0.28, scale * 0.14);
    shape.lineTo(0, scale * 0.45);
    const depth = scale * 0.055;
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth,
      steps: 1,
      bevelEnabled: true,
      bevelSegments: 1,
      bevelSize: scale * 0.018,
      bevelThickness: scale * 0.014,
      curveSegments: 2,
    });
    geometry.translate(0, 0, -depth / 2);
    const shield = polishedMesh(geometry, shieldMaterial);
    return shield;
  }

  private syncUnits(time: number): void {
    const states = allUnitStatesAt(this.result, time);
    for (const state of states) {
      const group = this.unitGroups.get(state.id);
      if (!group) {
        continue;
      }
      const index = (group.userData.index as number) ?? 0;
      const unitSize = (group.userData.unitSize as number) ?? 1;
      const forwardAxis = (group.userData.forwardAxis as "x" | "z") ?? "z";
      const visualScale =
        typeof group.userData.visualScale === "number" ? group.userData.visualScale : 1;
      const phase = index * 2.399;
      const isDead = state.healthState === "dead";
      const isDowned = state.healthState === "downed";

      let bob: number;
      let lean = 0;
      let sway = 0;
      let fallAngle = 0;
      let yawDrift = 0;
      let hitReaction = 0;

      if (isDead || isDowned) {
        const fallStart = Math.min(
          this.unitDownTime.get(state.id) ?? Number.POSITIVE_INFINITY,
          this.unitDeathTime.get(state.id) ?? Number.POSITIVE_INFINITY,
        );
        const fallProgress = Number.isFinite(fallStart)
          ? THREE.MathUtils.clamp((time - fallStart) / FALL_ANIMATION_SECONDS, 0, 1)
          : 1;
        const eased = 1 - (1 - fallProgress) ** 3;
        const side = index % 2 === 0 ? 1 : -1;
        fallAngle = side * (Math.PI / 2) * eased;
        yawDrift = side * 0.35 * eased;
        bob = Math.sin(fallProgress * Math.PI) * 0.025 * unitSize - (isDead ? 0.06 : 0.02) * eased;
      } else {
        const action = state.currentAction;
        if (action === "advancing" || action === "seeking_cover" || action === "repositioning") {
          bob = Math.abs(Math.sin(time * 7.2 + phase)) * 0.018 * unitSize;
          sway = Math.sin(time * 7.2 + phase) * 0.022;
          lean = 0.035;
        } else if (action === "charging") {
          bob = Math.abs(Math.sin(time * 10.4 + phase)) * 0.03 * unitSize;
          sway = Math.sin(time * 10.4 + phase) * 0.035;
          lean = 0.13;
        } else if (action === "routing") {
          bob = Math.abs(Math.sin(time * 11.3 + phase)) * 0.025 * unitSize;
          sway = Math.sin(time * 5.6 + phase) * 0.05;
          lean = 0.09;
        } else if (action === "melee") {
          const lunge = Math.max(0, Math.sin(time * 9.1 + phase));
          lean = 0.05 + lunge * 0.13;
          bob = lunge * 0.012 * unitSize;
        } else if (action === "firing") {
          const recoil = Math.max(0, Math.sin(time * 8.4 + phase));
          bob = 0;
          lean = -recoil * 0.018;
        } else if (action === "reloading") {
          bob = 0;
          lean = 0.018;
        } else {
          bob = Math.sin(time * 1.4 + phase) * 0.003 * unitSize;
        }
        if (state.healthState === "critically_wounded") {
          lean += 0.1;
        }
        const hitAge = this.recentHitAge(state.id, time);
        if (hitAge < HIT_FLASH_SECONDS) {
          hitReaction = 0.055 * (1 - hitAge / HIT_FLASH_SECONDS);
        }
      }

      group.position.set(state.position.x, state.position.y + bob, state.position.z);
      if (forwardAxis === "z") {
        group.rotation.set(lean - hitReaction, state.rotationY + yawDrift, fallAngle + sway);
      } else {
        group.rotation.set(
          fallAngle + sway,
          state.rotationY - Math.PI / 2 + yawDrift,
          -lean + hitReaction,
        );
      }
      group.scale.setScalar(visualScale);

      const marker = this.unitMarkers.get(state.id);
      if (marker) {
        const isSelected = state.id === this.selectedUnitId;
        const isRouting = state.moraleState === "routing";
        const showStatus = isSelected || isDowned || isRouting || this.developerMode;
        marker.visible = !isDead && showStatus;
        marker.position.set(state.position.x, state.position.y + 0.055, state.position.z);
        marker.rotation.set(0, state.rotationY, 0);
        marker.scale.setScalar(isDowned ? 0.78 : isSelected ? 1.05 : 1);
        const ring = marker.userData.ring as THREE.Mesh | undefined;
        const ringMaterial = marker.userData.ringMaterial as THREE.MeshBasicMaterial | undefined;
        const baseRingColor = marker.userData.baseRingColor as THREE.Color | undefined;
        const selectionGroup = marker.userData.selectionGroup as THREE.Group | undefined;
        const selectionMaterial = marker.userData.selectionMaterial as
          | THREE.MeshBasicMaterial
          | undefined;
        if (selectionGroup) {
          selectionGroup.visible = isSelected && !isDead;
        }
        if (selectionMaterial) {
          selectionMaterial.opacity = 0.7;
        }
        if (ringMaterial && baseRingColor) {
          if (isDowned) {
            ringMaterial.color.copy(MARKER_COLOR_DOWNED);
            ringMaterial.opacity = 0.28;
          } else if (isRouting) {
            ringMaterial.color.copy(MARKER_COLOR_ROUTING);
            ringMaterial.opacity = 0.52;
          } else {
            ringMaterial.color.copy(baseRingColor);
            ringMaterial.opacity = isSelected ? 0.46 : 0.24;
          }
        }
        if (ring) {
          ring.visible = !isDead && showStatus;
        }
      }
    }
    this.updateCameraForPlayback(states, time);
  }

  private syncEffects(time: number): void {
    let shotEffectCount = 0;
    let explosionEffectCount = 0;
    let sparkEffectCount = 0;
    let bloodEffectCount = 0;
    let scorchEffectCount = 0;
    this.effectGroup.clear();

    const lastEffectIndex = lastEventIndexAtOrBefore(this.effectEvents, time);
    for (let index = lastEffectIndex; index >= 0; index -= 1) {
      const event = this.effectEvents[index]!;
      const age = time - event.time;
      if (age >= EXPLOSION_VISUAL_SECONDS) {
        break;
      }
      if (
        event.type === "shot_fired" &&
        event.actorUnitId &&
        event.targetUnitId &&
        age < SHOT_VISUAL_SECONDS
      ) {
        const actor = this.unitGroups.get(event.actorUnitId);
        const target = this.unitGroups.get(event.targetUnitId);
        if (actor && target) {
          const shot = this.getShotEffect(shotEffectCount);
          this.updateShotEffect(
            shot,
            actor.position.x,
            actor.position.y + ((actor.userData.muzzleY as number) ?? 1.2),
            actor.position.z,
            target.position.x,
            target.position.y + ((target.userData.muzzleY as number) ?? 1.2) * 0.8,
            target.position.z,
            age,
          );
          this.effectGroup.add(shot);
          shotEffectCount += 1;
        }
      } else if (
        event.type === "melee_attack" &&
        event.actorUnitId &&
        event.targetUnitId &&
        age < MELEE_VISUAL_SECONDS
      ) {
        const actor = this.unitGroups.get(event.actorUnitId);
        const target = this.unitGroups.get(event.targetUnitId);
        if (actor && target) {
          const spark = this.getSparkEffect(sparkEffectCount);
          const height =
            Math.min(
              (actor.userData.muzzleY as number) ?? 1.1,
              (target.userData.muzzleY as number) ?? 1.1,
            ) * 0.78;
          this.updateSparkEffect(
            spark,
            (actor.position.x + target.position.x) / 2,
            (actor.position.y + target.position.y) / 2 + height,
            (actor.position.z + target.position.z) / 2,
            age,
          );
          this.effectGroup.add(spark);
          sparkEffectCount += 1;
        }
      } else if (event.type === "explosion" && event.position) {
        const blast = this.getExplosionEffect(explosionEffectCount);
        blast.position.set(event.position.x, event.position.y + 1.6, event.position.z);
        this.updateExplosionEffect(blast, age);
        this.effectGroup.add(blast);
        explosionEffectCount += 1;
      }
    }

    const terrainDefinition = this.result.runtimeTerrain.definition;
    const lastScorchIndex = lastEventIndexAtOrBefore(this.scorchEvents, time);
    for (
      let index = Math.max(0, lastScorchIndex - (MAX_SCORCH_DECALS - 1));
      index <= lastScorchIndex;
      index += 1
    ) {
      const event = this.scorchEvents[index]!;
      if (time - event.time > SCORCH_VISUAL_SECONDS) {
        continue;
      }
      const scorch = this.getScorchEffect(scorchEffectCount);
      const groundY = terrainHeightAt(terrainDefinition, event.position!.x, event.position!.z);
      scorch.position.set(event.position!.x, groundY + 0.045, event.position!.z);
      scorch.rotation.set(-Math.PI / 2, 0, (event.tick % 23) * 0.27);
      const radius = 1.55 + (event.tick % 7) * 0.12;
      scorch.scale.set(radius, radius, radius);
      this.effectGroup.add(scorch);
      scorchEffectCount += 1;
    }

    const lastBloodIndex = lastEventIndexAtOrBefore(this.decalEvents, time);
    for (
      let index = Math.max(0, lastBloodIndex - (MAX_BLOOD_DECALS - 1));
      index <= lastBloodIndex;
      index += 1
    ) {
      const event = this.decalEvents[index]!;
      if (time - event.time > BLOOD_VISUAL_SECONDS) {
        continue;
      }
      const stain = this.getBloodEffect(bloodEffectCount);
      const groundY =
        terrainHeightAt(terrainDefinition, event.position!.x, event.position!.z) + 0.055;
      this.updateBloodEffect(
        stain,
        event.type,
        event.position!.x,
        groundY,
        event.position!.z,
        event.tick,
      );
      this.effectGroup.add(stain);
      bloodEffectCount += 1;
    }
  }

  private getSparkEffect(index: number): SparkEffect {
    const pooled = this.sparkEffectPool[index];
    if (pooled) {
      return pooled;
    }
    const flash = new THREE.Mesh(
      this.shotMuzzleGeometry,
      new THREE.MeshBasicMaterial({
        color: "#f5e7c1",
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const ring = new THREE.Mesh(
      this.shockRingGeometry,
      new THREE.MeshBasicMaterial({
        color: "#d8d5cb",
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    );
    const spark = new THREE.Group() as SparkEffect;
    spark.userData.parts = { flash, ring };
    spark.frustumCulled = false;
    spark.add(flash, ring);
    this.sparkEffectPool.push(spark);
    return spark;
  }

  private updateSparkEffect(
    spark: SparkEffect,
    x: number,
    y: number,
    z: number,
    age: number,
  ): void {
    const parts = spark.userData.parts;
    const t = THREE.MathUtils.clamp(age / MELEE_VISUAL_SECONDS, 0, 1);
    spark.position.set(x, y, z);
    parts.flash.scale.setScalar(0.2 + t * 0.34);
    parts.flash.material.opacity = 0.48 * (1 - t);
    parts.ring.rotation.x = Math.PI / 2;
    parts.ring.scale.setScalar(0.28 + t * 0.62);
    parts.ring.material.opacity = 0.14 * (1 - t);
  }

  private getScorchEffect(index: number): ScorchEffect {
    const pooled = this.scorchEffectPool[index];
    if (pooled) {
      return pooled;
    }
    const scorch = new THREE.Mesh(this.bloodDecalGeometry, this.scorchMaterial) as ScorchEffect;
    this.scorchEffectPool.push(scorch);
    return scorch;
  }

  private getShotEffect(index: number): ShotEffect {
    const pooled = this.shotEffectPool[index];
    if (pooled) {
      return pooled;
    }
    const core = new THREE.Mesh(
      this.shotCoreGeometry,
      new THREE.MeshBasicMaterial({
        color: "#f6ead0",
        transparent: true,
        opacity: 0.68,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const glow = new THREE.Mesh(
      this.shotGlowGeometry,
      new THREE.MeshBasicMaterial({
        color: "#d6b36a",
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const muzzle = new THREE.Mesh(
      this.shotMuzzleGeometry,
      new THREE.MeshBasicMaterial({
        color: "#f3dfb2",
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const impact = new THREE.Mesh(
      this.shotMuzzleGeometry,
      new THREE.MeshBasicMaterial({
        color: "#d98755",
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const shot = new THREE.Group() as ShotEffect;
    shot.userData.parts = { core, glow, muzzle, impact };
    shot.frustumCulled = false;
    shot.add(glow, core, muzzle, impact);
    this.shotEffectPool.push(shot);
    return shot;
  }

  private updateShotEffect(
    shot: ShotEffect,
    fromX: number,
    fromY: number,
    fromZ: number,
    toX: number,
    toY: number,
    toZ: number,
    age: number,
  ): void {
    const parts = shot.userData.parts;
    this.effectStart.set(fromX, fromY, fromZ);
    this.effectEnd.set(toX, toY, toZ);
    this.effectDirection.copy(this.effectEnd).sub(this.effectStart);
    const length = Math.max(0.001, this.effectDirection.length());
    this.effectDirection.multiplyScalar(1 / length);
    const travel = THREE.MathUtils.clamp(age / SHOT_VISUAL_SECONDS, 0, 1);
    const headDistance = length * travel;
    const tailDistance = Math.max(0, headDistance - Math.min(7, length * 0.18));
    const tracerLength = Math.max(0.06, headDistance - tailDistance);
    this.effectMidpoint
      .copy(this.effectDirection)
      .multiplyScalar((headDistance + tailDistance) * 0.5)
      .add(this.effectStart);
    this.effectQuaternion.setFromUnitVectors(UP_AXIS, this.effectDirection);
    for (const tracer of [parts.glow, parts.core]) {
      tracer.position.copy(this.effectMidpoint);
      tracer.quaternion.copy(this.effectQuaternion);
      tracer.scale.set(1, tracerLength, 1);
    }
    parts.muzzle.position.copy(this.effectStart);
    parts.impact.position.copy(this.effectEnd);

    const fade = Math.max(0, 1 - age / SHOT_VISUAL_SECONDS);
    parts.core.material.opacity = 0.68 * fade;
    parts.glow.material.opacity = 0.1 * fade;
    parts.muzzle.material.opacity = 0.5 * Math.max(0, 1 - travel * 4);
    parts.impact.material.opacity = travel > 0.82 ? 0.34 * fade : 0;
    parts.muzzle.scale.setScalar(0.62 + travel * 0.18);
    parts.impact.scale.setScalar(0.4 + travel * 0.36);
  }

  private getExplosionEffect(index: number): ExplosionEffect {
    const pooled = this.explosionEffectPool[index];
    if (pooled) {
      return pooled;
    }
    const core = new THREE.Mesh(
      this.explosionCoreGeometry,
      new THREE.MeshBasicMaterial({
        color: "#f0d6aa",
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const shell = new THREE.Mesh(
      this.explosionShellGeometry,
      new THREE.MeshBasicMaterial({
        color: "#c8784f",
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    const ring = new THREE.Mesh(
      this.shockRingGeometry,
      new THREE.MeshBasicMaterial({
        color: "#d8b878",
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    );
    ring.rotation.x = Math.PI / 2;
    const smoke = new THREE.Mesh(
      this.smokeGeometry,
      new THREE.MeshBasicMaterial({
        color: "#4b4b47",
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );
    const blast = new THREE.Group() as ExplosionEffect;
    blast.userData.parts = { core, shell, ring, smoke };
    blast.add(shell, ring, core, smoke);
    this.explosionEffectPool.push(blast);
    return blast;
  }

  private updateExplosionEffect(blast: ExplosionEffect, age: number): void {
    const parts = blast.userData.parts;
    const t = Math.max(0, Math.min(1, age / EXPLOSION_VISUAL_SECONDS));
    const out = 1 - (1 - t) * (1 - t);
    parts.core.scale.setScalar(0.6 + out * 0.7);
    parts.shell.scale.setScalar(1.6 + out * 3.2);
    parts.ring.scale.setScalar(2.2 + out * 5.4);
    parts.smoke.position.y = 0.65 + out * 3.2;
    parts.smoke.scale.setScalar(1 + out * 2.1);
    parts.core.material.opacity = 0.5 * (1 - t);
    parts.shell.material.opacity = 0.2 * (1 - t);
    parts.ring.material.opacity = 0.12 * (1 - t);
    parts.smoke.material.opacity = 0.07 + 0.2 * Math.sin(t * Math.PI);
  }

  private getBloodEffect(index: number): BloodEffect {
    const pooled = this.bloodEffectPool[index];
    if (pooled) {
      return pooled;
    }
    const decal = new THREE.Mesh(this.bloodDecalGeometry, this.bloodDecalMaterial);
    decal.rotation.x = -Math.PI / 2;
    const stain = new THREE.Group() as BloodEffect;
    stain.userData.parts = { decal };
    stain.add(decal);
    this.bloodEffectPool.push(stain);
    return stain;
  }

  private updateBloodEffect(
    stain: BloodEffect,
    eventType: string,
    x: number,
    y: number,
    z: number,
    tick: number,
  ): void {
    const radius = eventType === "wound" ? 0.36 : eventType === "unit_down" ? 0.58 : 0.78;
    stain.position.set(x, y, z);
    stain.rotation.y = (tick % 31) * 0.19;
    stain.scale.set(radius, radius, radius);
  }

  private selectUnitAtPointer(event: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const intersects = this.raycaster.intersectObjects([...this.unitGroups.values()], true);
    const unitId = intersects[0]?.object.userData.unitId as string | undefined;
    if (unitId) {
      this.selectionEventCount += 1;
      this.options.onSelectUnit(unitId);
    }
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.pendingSelection) {
      this.pendingSelection.cancelled = true;
      return;
    }
    if (!event.isPrimary || event.button !== 0) {
      return;
    }
    this.pendingSelection = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      cancelled: false,
    };
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const pending = this.pendingSelection;
    if (!pending || event.pointerId !== pending.pointerId || pending.cancelled) {
      return;
    }
    const deltaX = event.clientX - pending.startX;
    const deltaY = event.clientY - pending.startY;
    if (
      deltaX * deltaX + deltaY * deltaY >
      UNIT_SELECTION_DRAG_THRESHOLD_PX * UNIT_SELECTION_DRAG_THRESHOLD_PX
    ) {
      pending.cancelled = true;
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const pending = this.pendingSelection;
    if (!pending || event.pointerId !== pending.pointerId) {
      return;
    }
    this.pendingSelection = undefined;
    if (!pending.cancelled) {
      this.selectUnitAtPointer(event);
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.pendingSelection?.pointerId === event.pointerId) {
      this.pendingSelection = undefined;
    }
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) {
      return;
    }
    this.contextLost = false;
    this.resize();
    this.syncUnits(this.currentTime);
    this.syncEffects(this.currentTime);
    this.requestRender();
  };

  private readonly handleControlsStart = (): void => {
    this.controlsInteractionActive = true;
  };

  private readonly handleControlsChange = (): void => {
    if (this.controlsInteractionActive && this.activeCameraPreset !== "custom") {
      this.activeCameraPreset = "custom";
      this.cameraTransition = null;
      this.controls.enablePan = true;
      this.options.onCameraInteraction?.();
    }
    const clamped = clampBattleCameraTarget(this.controls.target, this.cameraTargetBounds);
    this.cameraFollowTarget.set(clamped.x, clamped.y, clamped.z);
    this.cameraFollowDelta.subVectors(this.cameraFollowTarget, this.controls.target);
    if (this.cameraFollowDelta.lengthSq() > 0.000001) {
      this.controls.target.copy(this.cameraFollowTarget);
      this.camera.position.add(this.cameraFollowDelta);
    }
    this.requestRender();
  };

  private readonly handleControlsEnd = (): void => {
    this.controlsInteractionActive = false;
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = 0;
      return;
    }
    this.requestRender();
  };

  private resize(): void {
    if (this.disposed) {
      return;
    }
    const parent = this.canvas.parentElement;
    const width = Math.max(320, parent?.clientWidth ?? this.canvas.clientWidth);
    const height = Math.max(280, parent?.clientHeight ?? this.canvas.clientHeight);
    const nextAspect = width / height;
    const aspectChanged = Math.abs(this.camera.aspect - nextAspect) > 0.025;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = nextAspect;
    this.camera.updateProjectionMatrix();
    if (this.cameraInitialized && aspectChanged && this.activeCameraPreset !== "custom") {
      this.applyCameraPreset(this.activeCameraPreset, true);
      return;
    }
    this.requestRender();
  }

  private requestRender(): void {
    if (this.disposed || this.contextLost || document.hidden || this.animationFrame !== 0) {
      return;
    }
    this.animationFrame = requestAnimationFrame(this.renderFrame);
  }

  private renderFrame = (): void => {
    this.animationFrame = 0;
    if (this.disposed || this.contextLost) {
      return;
    }
    const cameraTransitionActive = this.updateCameraTransition(performance.now());
    const liveCameraTrackingActive = this.updateLiveCameraTracking(performance.now());
    const controlsChanged = this.controls.update();
    this.renderScene();
    if (controlsChanged || cameraTransitionActive || liveCameraTrackingActive) {
      this.requestRender();
    }
  };

  private renderScene(): void {
    this.debugGroup.visible = this.developerMode;
    this.renderer.render(this.scene, this.camera);
  }

  private disposeGpuResources(): void {
    const resources: ResourceTracker = {
      geometries: new Set(),
      materials: new Set(),
      textures: new Set(),
    };
    this.disposeObjectResources(this.scene, resources);
    for (const effect of [
      ...this.shotEffectPool,
      ...this.explosionEffectPool,
      ...this.bloodEffectPool,
      ...this.sparkEffectPool,
      ...this.scorchEffectPool,
    ]) {
      this.disposeObjectResources(effect, resources);
    }
    this.disposeGeometry(this.shotCoreGeometry, resources);
    this.disposeGeometry(this.shotGlowGeometry, resources);
    this.disposeGeometry(this.shotMuzzleGeometry, resources);
    this.disposeGeometry(this.explosionCoreGeometry, resources);
    this.disposeGeometry(this.explosionShellGeometry, resources);
    this.disposeGeometry(this.shockRingGeometry, resources);
    this.disposeGeometry(this.smokeGeometry, resources);
    this.disposeGeometry(this.bloodDecalGeometry, resources);
    this.disposeMaterial(this.bloodDecalMaterial, resources);
    this.disposeMaterial(this.scorchMaterial, resources);
  }

  private disposeObjectResources(root: THREE.Object3D, resources: ResourceTracker): void {
    root.traverse((object) => {
      const renderable = object as RenderableObject;
      if (renderable.geometry) {
        this.disposeGeometry(renderable.geometry, resources);
      }
      if (Array.isArray(renderable.material)) {
        for (const material of renderable.material) {
          this.disposeMaterial(material, resources);
        }
      } else if (renderable.material) {
        this.disposeMaterial(renderable.material, resources);
      }
    });
  }

  private disposeGeometry(geometry: THREE.BufferGeometry, resources: ResourceTracker): void {
    if (resources.geometries.has(geometry)) {
      return;
    }
    resources.geometries.add(geometry);
    geometry.dispose();
  }

  private disposeMaterial(material: THREE.Material, resources: ResourceTracker): void {
    if (resources.materials.has(material)) {
      return;
    }
    resources.materials.add(material);
    for (const value of Object.values(material) as unknown[]) {
      this.disposeTextureValue(value, resources);
    }
    if (material instanceof THREE.ShaderMaterial) {
      for (const uniform of Object.values(material.uniforms)) {
        this.disposeTextureValue(uniform.value, resources);
      }
    }
    material.dispose();
  }

  private disposeTextureValue(value: unknown, resources: ResourceTracker): void {
    if (isTexture(value)) {
      if (!resources.textures.has(value)) {
        resources.textures.add(value);
        value.dispose();
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        this.disposeTextureValue(item, resources);
      }
    }
  }
}
