import type { Vec2, Vec3 } from "../domain/battle";

export const CAMERA_PRESET_IDS = ["overview", "tactical", "cinematic", "selected"] as const;

export type CameraPresetId = (typeof CAMERA_PRESET_IDS)[number];

export type BattleCameraSubject = {
  position: Readonly<Vec3>;
  /** Rotation around the vertical axis, in radians. */
  heading?: number;
  /** Approximate visual height in world units. */
  height?: number;
  /** Extra horizontal space occupied by the subject. */
  radius?: number;
};

export type BattleCameraFocus = {
  center: Vec3;
  radius: number;
  subjectCount: number;
};

export type CameraZoomLimits = {
  minDistance: number;
  maxDistance: number;
};

export type CameraOrbitLimits = CameraZoomLimits & {
  minPolarAngle: number;
  maxPolarAngle: number;
};

export type CameraTargetBounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
};

export type BattleCameraPresetInput = {
  preset: CameraPresetId;
  terrainSize: Readonly<Vec2>;
  /** Camera viewport width divided by height. */
  aspect: number;
  /** Units to frame for the overview, tactical, and cinematic views. */
  subjects?: readonly BattleCameraSubject[];
  /** Required for a true selected-unit view; falls back to the subject focus if omitted. */
  selectedUnit?: BattleCameraSubject;
};

export type ResolvedBattleCameraPreset = {
  preset: CameraPresetId;
  position: Vec3;
  target: Vec3;
  distance: number;
  elevationDegrees: number;
  fieldOfView: number;
  focus: BattleCameraFocus;
  orbit: CameraOrbitLimits;
  targetBounds: CameraTargetBounds;
};

export type CameraPresetOption = {
  id: CameraPresetId;
  label: string;
  shortcut: string;
  requiresSelection: boolean;
};

export const cameraPresetOptions: readonly CameraPresetOption[] = [
  { id: "overview", label: "Overview", shortcut: "O", requiresSelection: false },
  { id: "tactical", label: "Tactical", shortcut: "T", requiresSelection: false },
  { id: "cinematic", label: "Cinematic", shortcut: "C", requiresSelection: false },
  { id: "selected", label: "Focus unit", shortcut: "F", requiresSelection: true },
] as const;

const DEFAULT_ASPECT = 16 / 9;
const MIN_ASPECT = 0.55;
const MAX_ASPECT = 2.4;
const MIN_TERRAIN_SPAN = 1;

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

const finiteOr = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) ? value : fallback;

const normalizeTerrainSize = (terrainSize: Readonly<Vec2>): Vec2 => ({
  x: Math.max(MIN_TERRAIN_SPAN, Math.abs(finiteOr(terrainSize.x, MIN_TERRAIN_SPAN))),
  z: Math.max(MIN_TERRAIN_SPAN, Math.abs(finiteOr(terrainSize.z, MIN_TERRAIN_SPAN))),
});

export const normalizeCameraAspect = (aspect: number): number =>
  clamp(finiteOr(aspect, DEFAULT_ASPECT), MIN_ASPECT, MAX_ASPECT);

const portraitScaleFor = (aspect: number, strength: number): number => {
  const safeAspect = normalizeCameraAspect(aspect);
  const portraitScale = clamp(1 / safeAspect, 1, 1.7);
  return 1 + (portraitScale - 1) * strength;
};

export const getBattleCameraZoomLimits = (
  terrainSize: Readonly<Vec2>,
  aspect = DEFAULT_ASPECT,
): CameraZoomLimits => {
  const size = normalizeTerrainSize(terrainSize);
  const diagonal = Math.hypot(size.x, size.z);
  const portraitAllowance = portraitScaleFor(aspect, 0.36);
  return {
    minDistance: clamp(diagonal * 0.008, 5.5, 8),
    maxDistance: clamp(diagonal * 0.55 * portraitAllowance, 220, 460),
  };
};

export const getBattleCameraOrbitLimits = (
  terrainSize: Readonly<Vec2>,
  aspect = DEFAULT_ASPECT,
): CameraOrbitLimits => ({
  ...getBattleCameraZoomLimits(terrainSize, aspect),
  minPolarAngle: Math.PI * 0.12,
  maxPolarAngle: Math.PI * 0.47,
});

export const getBattleCameraTargetBounds = (terrainSize: Readonly<Vec2>): CameraTargetBounds => {
  const size = normalizeTerrainSize(terrainSize);
  const edgeInset = Math.min(
    clamp(Math.min(size.x, size.z) * 0.005, 1, 3),
    size.x * 0.45,
    size.z * 0.45,
  );
  return {
    minX: -size.x / 2 + edgeInset,
    maxX: size.x / 2 - edgeInset,
    minY: -2,
    maxY: clamp(Math.min(size.x, size.z) * 0.12, 20, 48),
    minZ: -size.z / 2 + edgeInset,
    maxZ: size.z / 2 - edgeInset,
  };
};

export const clampBattleCameraTarget = (
  target: Readonly<Vec3>,
  bounds: Readonly<CameraTargetBounds>,
): Vec3 => ({
  x: clamp(finiteOr(target.x, 0), bounds.minX, bounds.maxX),
  y: clamp(finiteOr(target.y, 0), bounds.minY, bounds.maxY),
  z: clamp(finiteOr(target.z, 0), bounds.minZ, bounds.maxZ),
});

const validSubjects = (subjects: readonly BattleCameraSubject[]): BattleCameraSubject[] =>
  subjects.filter(
    ({ position }) =>
      Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z),
  );

export const computeBattleCameraFocus = (
  terrainSize: Readonly<Vec2>,
  subjects: readonly BattleCameraSubject[] = [],
): BattleCameraFocus => {
  const size = normalizeTerrainSize(terrainSize);
  const usableSubjects = validSubjects(subjects);
  if (usableSubjects.length === 0) {
    return {
      center: { x: 0, y: 0, z: 0 },
      radius: Math.min(size.x, size.z) * 0.18,
      subjectCount: 0,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let totalY = 0;
  for (const subject of usableSubjects) {
    const subjectRadius = Math.max(0, finiteOr(subject.radius, 0));
    minX = Math.min(minX, subject.position.x - subjectRadius);
    maxX = Math.max(maxX, subject.position.x + subjectRadius);
    minZ = Math.min(minZ, subject.position.z - subjectRadius);
    maxZ = Math.max(maxZ, subject.position.z + subjectRadius);
    totalY += subject.position.y;
  }
  const center = {
    x: (minX + maxX) / 2,
    y: totalY / usableSubjects.length,
    z: (minZ + maxZ) / 2,
  };
  let radius = 1;
  for (const subject of usableSubjects) {
    const subjectRadius = Math.max(0, finiteOr(subject.radius, 0));
    radius = Math.max(
      radius,
      Math.hypot(subject.position.x - center.x, subject.position.z - center.z) + subjectRadius,
    );
  }
  return { center, radius, subjectCount: usableSubjects.length };
};

const normalizedDirection = (direction: Readonly<Vec3>): Vec3 => {
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(length) || length <= Number.EPSILON) {
    return { x: 0, y: 0.6, z: 0.8 };
  }
  return { x: direction.x / length, y: direction.y / length, z: direction.z / length };
};

const directionFor = (
  preset: CameraPresetId,
  selectedUnit: BattleCameraSubject | undefined,
): Vec3 => {
  if (preset === "overview") {
    return normalizedDirection({ x: -0.38, y: 0.68, z: 0.82 });
  }
  if (preset === "tactical") {
    return normalizedDirection({ x: -0.52, y: 0.82, z: 0.58 });
  }
  if (preset === "cinematic") {
    return normalizedDirection({ x: -0.88, y: 0.34, z: 0.38 });
  }

  const heading = finiteOr(selectedUnit?.heading, 0);
  const elevation = 0.46;
  const horizontal = Math.sqrt(1 - elevation * elevation);
  const azimuth = heading + Math.PI + 0.35;
  return {
    x: Math.sin(azimuth) * horizontal,
    y: elevation,
    z: Math.cos(azimuth) * horizontal,
  };
};

const targetFor = (
  preset: CameraPresetId,
  focus: Readonly<BattleCameraFocus>,
  selectedUnit: BattleCameraSubject | undefined,
  bounds: Readonly<CameraTargetBounds>,
): Vec3 => {
  if (preset === "selected" && selectedUnit) {
    const height = Math.max(0.5, finiteOr(selectedUnit.height, 2));
    return clampBattleCameraTarget(
      {
        x: selectedUnit.position.x,
        y: selectedUnit.position.y + Math.max(1.35, height * 0.68),
        z: selectedUnit.position.z,
      },
      bounds,
    );
  }

  const targetLift =
    preset === "overview"
      ? clamp(focus.radius * 0.025, 2.8, 7)
      : preset === "tactical"
        ? 2.2
        : preset === "cinematic"
          ? 1.5
          : 2.2;
  return clampBattleCameraTarget(
    {
      x: focus.center.x,
      y: focus.center.y + targetLift,
      z: focus.center.z,
    },
    bounds,
  );
};

const distanceFor = (
  preset: CameraPresetId,
  terrainSize: Readonly<Vec2>,
  focus: Readonly<BattleCameraFocus>,
  selectedUnit: BattleCameraSubject | undefined,
  aspect: number,
  zoom: Readonly<CameraZoomLimits>,
): number => {
  const size = normalizeTerrainSize(terrainSize);
  const shortSpan = Math.min(size.x, size.z);
  let distance: number;
  let portraitStrength: number;
  if (preset === "overview") {
    distance = Math.max(focus.radius * 1.55, shortSpan * 0.38, 120);
    portraitStrength = 0.8;
  } else if (preset === "tactical") {
    distance = clamp(Math.max(focus.radius * 0.92, shortSpan * 0.2), 64, 180);
    portraitStrength = 0.65;
  } else if (preset === "cinematic") {
    distance = clamp(Math.max(focus.radius * 0.7, shortSpan * 0.16), 52, 150);
    portraitStrength = 0.5;
  } else {
    const selectedHeight = Math.max(0.5, finiteOr(selectedUnit?.height, 2));
    distance = clamp(Math.max(13, selectedHeight * 7), 12, 28);
    portraitStrength = 0.2;
  }
  return clamp(
    distance * portraitScaleFor(aspect, portraitStrength),
    zoom.minDistance,
    zoom.maxDistance,
  );
};

const fieldOfViewFor = (preset: CameraPresetId): number => {
  if (preset === "overview") return 46;
  if (preset === "tactical") return 38;
  if (preset === "cinematic") return 34;
  return 32;
};

export const resolveBattleCameraPreset = (
  input: Readonly<BattleCameraPresetInput>,
): ResolvedBattleCameraPreset => {
  const subjects = input.subjects ?? [];
  const focus = computeBattleCameraFocus(input.terrainSize, subjects);
  const targetBounds = getBattleCameraTargetBounds(input.terrainSize);
  const orbit = getBattleCameraOrbitLimits(input.terrainSize, input.aspect);
  const target = targetFor(input.preset, focus, input.selectedUnit, targetBounds);
  const direction = directionFor(input.preset, input.selectedUnit);
  const distance = distanceFor(
    input.preset,
    input.terrainSize,
    focus,
    input.selectedUnit,
    input.aspect,
    orbit,
  );
  const position = {
    x: target.x + direction.x * distance,
    y: target.y + direction.y * distance,
    z: target.z + direction.z * distance,
  };
  return {
    preset: input.preset,
    position,
    target,
    distance,
    elevationDegrees: (Math.asin(direction.y) * 180) / Math.PI,
    fieldOfView: fieldOfViewFor(input.preset),
    focus,
    orbit,
    targetBounds,
  };
};
