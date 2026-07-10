import type { TerrainDefinition, TerrainObstacle, Vec3 } from "../domain/battle";
import { createRng, type DeterministicRng } from "../simulation/rng";
import { terrainHeightAt } from "../simulation/terrain";
import { isUrbanRoadPoint, isUrbanSidewalkPoint } from "../simulation/urbanLayout";

export const TERRAIN_VISUAL_VERSION = 2;

export type TerrainVisualGeometry =
  | "patch"
  | "tuft"
  | "flower"
  | "fern"
  | "shrub"
  | "stone"
  | "slab"
  | "box"
  | "disc";

export type TerrainVisualAlignment = "upright" | "surface";

export type TerrainVisualPlacement = Readonly<{
  position: Readonly<Vec3>;
  normal: Readonly<Vec3>;
  scale: Readonly<Vec3>;
  yaw: number;
  color: string;
}>;

export type TerrainVisualLayer = Readonly<{
  id: string;
  geometry: TerrainVisualGeometry;
  alignment: TerrainVisualAlignment;
  roughness: number;
  metalness: number;
  opacity: number;
  castShadow: boolean;
  receiveShadow: boolean;
  collisionSafe: boolean;
  placements: readonly TerrainVisualPlacement[];
}>;

export type TerrainVisualPlan = Readonly<{
  visualVersion: number;
  terrainId: string;
  layers: readonly TerrainVisualLayer[];
}>;

export type TerrainVisualInput = Readonly<{
  setupSeed: string;
  setupHash: string;
  terrain: TerrainDefinition;
  obstacles: readonly TerrainObstacle[];
  protectedPoints?: readonly Pick<Vec3, "x" | "z">[];
}>;

export type TerrainVisualStyle = Readonly<{
  skyStops: readonly [number, string][];
  cloudColor: string;
  fogColor: string;
  fogNearScale: number;
  fogFarScale: number;
  hemisphereSky: string;
  hemisphereGround: string;
  hemisphereIntensity: number;
  sunColor: string;
  sunIntensity: number;
  rimColor: string;
  rimIntensity: number;
  fillColor: string;
  fillIntensity: number;
  exposure: number;
}>;

export const terrainVisualStyles: Record<string, TerrainVisualStyle> = {
  open_field: {
    skyStops: [
      [0, "#75abc8"],
      [0.46, "#bfd4dc"],
      [0.76, "#e5d5b5"],
      [1, "#e8e7d5"],
    ],
    cloudColor: "#f6f4ea",
    fogColor: "#ccd2bd",
    fogNearScale: 0.82,
    fogFarScale: 2.35,
    hemisphereSky: "#edf2f1",
    hemisphereGround: "#4f563d",
    hemisphereIntensity: 1.12,
    sunColor: "#f7e8c9",
    sunIntensity: 2.42,
    rimColor: "#9ab7c5",
    rimIntensity: 0.46,
    fillColor: "#d5b889",
    fillIntensity: 0.24,
    exposure: 1.04,
  },
  forest: {
    skyStops: [
      [0, "#6b94a6"],
      [0.48, "#a9c2ba"],
      [0.76, "#d4d0a7"],
      [1, "#dce2d1"],
    ],
    cloudColor: "#e7efe4",
    fogColor: "#9eb39b",
    fogNearScale: 0.58,
    fogFarScale: 1.72,
    hemisphereSky: "#dfece4",
    hemisphereGround: "#243825",
    hemisphereIntensity: 1.08,
    sunColor: "#ffe8b5",
    sunIntensity: 2.6,
    rimColor: "#87af9f",
    rimIntensity: 0.48,
    fillColor: "#c7a66d",
    fillIntensity: 0.32,
    exposure: 1.1,
  },
  urban_blocks: {
    skyStops: [
      [0, "#6d7d91"],
      [0.46, "#aab4c0"],
      [0.76, "#d1d0c9"],
      [1, "#e5e1d8"],
    ],
    cloudColor: "#eef0f2",
    fogColor: "#b4bac1",
    fogNearScale: 0.68,
    fogFarScale: 1.82,
    hemisphereSky: "#e6ebf0",
    hemisphereGround: "#42454a",
    hemisphereIntensity: 1.1,
    sunColor: "#fff3db",
    sunIntensity: 2.35,
    rimColor: "#9db4ca",
    rimIntensity: 0.5,
    fillColor: "#d8b88b",
    fillIntensity: 0.3,
    exposure: 1.08,
  },
  rocky_hills: {
    skyStops: [
      [0, "#70a5c3"],
      [0.45, "#bed0d2"],
      [0.75, "#e1c392"],
      [1, "#eee0c1"],
    ],
    cloudColor: "#f7eee0",
    fogColor: "#c9c4b4",
    fogNearScale: 0.74,
    fogFarScale: 2.05,
    hemisphereSky: "#edf3f4",
    hemisphereGround: "#5d5548",
    hemisphereIntensity: 1.06,
    sunColor: "#ffe2af",
    sunIntensity: 2.7,
    rimColor: "#8fb4ca",
    rimIntensity: 0.5,
    fillColor: "#d69a62",
    fillIntensity: 0.38,
    exposure: 1.13,
  },
};

export const getTerrainVisualStyle = (terrainId: string): TerrainVisualStyle => {
  const style = terrainVisualStyles[terrainId];
  if (!style) {
    throw new Error(`Missing terrain visual style '${terrainId}'`);
  }
  return style;
};

const visualSeed = (input: TerrainVisualInput): string =>
  `${input.setupSeed}:${input.setupHash}:terrain-visual:v${TERRAIN_VISUAL_VERSION}:${input.terrain.id}`;

const layerRng = (input: TerrainVisualInput, layerId: string): DeterministicRng =>
  createRng(visualSeed(input), layerId);

const choose = <Value>(rng: DeterministicRng, values: readonly Value[]): Value =>
  values[Math.floor(rng.nextFloat() * values.length)]!;

const randomBetween = (rng: DeterministicRng, min: number, max: number): number =>
  min + (max - min) * rng.nextFloat();

export const sampleTerrainNormal = (
  terrain: TerrainDefinition,
  x: number,
  z: number,
  sampleDistance = 1.5,
): Vec3 => {
  const left = terrainHeightAt(terrain, x - sampleDistance, z);
  const right = terrainHeightAt(terrain, x + sampleDistance, z);
  const back = terrainHeightAt(terrain, x, z - sampleDistance);
  const front = terrainHeightAt(terrain, x, z + sampleDistance);
  const normal = {
    x: left - right,
    y: sampleDistance * 2,
    z: back - front,
  };
  const length = Math.hypot(normal.x, normal.y, normal.z) || 1;
  return { x: normal.x / length, y: normal.y / length, z: normal.z / length };
};

const intersectsObstacle = (
  input: TerrainVisualInput,
  x: number,
  z: number,
  padding: number,
): boolean =>
  input.obstacles.some(
    (obstacle) =>
      Math.abs(x - obstacle.position.x) <= Math.abs(obstacle.size.x) / 2 + padding &&
      Math.abs(z - obstacle.position.z) <= Math.abs(obstacle.size.z) / 2 + padding,
  );

const isNearProtectedPoint = (
  input: TerrainVisualInput,
  x: number,
  z: number,
  padding: number,
): boolean =>
  (input.protectedPoints ?? []).some((point) => Math.hypot(x - point.x, z - point.z) <= padding);

export const isTerrainVisualPlacementClear = (
  input: TerrainVisualInput,
  placement: Pick<TerrainVisualPlacement, "position">,
  padding = 0,
): boolean =>
  !intersectsObstacle(input, placement.position.x, placement.position.z, padding) &&
  !isNearProtectedPoint(input, placement.position.x, placement.position.z, padding + 2);

const placementAt = (
  input: TerrainVisualInput,
  x: number,
  z: number,
  scale: Vec3,
  yaw: number,
  color: string,
  alignment: TerrainVisualAlignment,
  planar = false,
): TerrainVisualPlacement => {
  const groundY = terrainHeightAt(input.terrain, x, z);
  return {
    position: {
      x,
      y: groundY + (planar ? 0.035 : scale.y * 0.5),
      z,
    },
    normal: sampleTerrainNormal(input.terrain, x, z),
    scale,
    yaw,
    color,
  };
};

type ScatterOptions = Readonly<{
  layerId: string;
  count: number;
  margin: number;
  obstaclePadding: number;
  protectedPadding: number;
  accept?: (x: number, z: number) => boolean;
  create: (rng: DeterministicRng, x: number, z: number) => TerrainVisualPlacement;
}>;

type CompositionCenter = Readonly<Pick<Vec3, "x" | "z">>;

type CompositionCenterOptions = Readonly<{
  id: string;
  count: number;
  margin: number;
  minimumSeparation: number;
  obstaclePadding?: number;
  protectedPadding?: number;
  accept?: (x: number, z: number) => boolean;
}>;

type ClusterOptions = Omit<ScatterOptions, "margin"> &
  Readonly<{
    centers: readonly CompositionCenter[];
    spreadX: number;
    spreadZ: number;
    margin: number;
  }>;

const scatterPlacements = (
  input: TerrainVisualInput,
  options: ScatterOptions,
): TerrainVisualPlacement[] => {
  const rng = layerRng(input, options.layerId);
  const placements: TerrainVisualPlacement[] = [];
  const maxAttempts = options.count * 32;
  for (let attempt = 0; attempt < maxAttempts && placements.length < options.count; attempt += 1) {
    const x = randomBetween(
      rng,
      -input.terrain.size.x / 2 + options.margin,
      input.terrain.size.x / 2 - options.margin,
    );
    const z = randomBetween(
      rng,
      -input.terrain.size.z / 2 + options.margin,
      input.terrain.size.z / 2 - options.margin,
    );
    if (
      intersectsObstacle(input, x, z, options.obstaclePadding) ||
      isNearProtectedPoint(input, x, z, options.protectedPadding) ||
      (options.accept && !options.accept(x, z))
    ) {
      continue;
    }
    placements.push(options.create(rng, x, z));
  }
  return placements;
};

const buildCompositionCenters = (
  input: TerrainVisualInput,
  options: CompositionCenterOptions,
): CompositionCenter[] => {
  const rng = layerRng(input, options.id);
  const centers: CompositionCenter[] = [];
  const maxAttempts = options.count * 96;
  for (let attempt = 0; attempt < maxAttempts && centers.length < options.count; attempt += 1) {
    const x = randomBetween(
      rng,
      -input.terrain.size.x / 2 + options.margin,
      input.terrain.size.x / 2 - options.margin,
    );
    const z = randomBetween(
      rng,
      -input.terrain.size.z / 2 + options.margin,
      input.terrain.size.z / 2 - options.margin,
    );
    if (
      intersectsObstacle(input, x, z, options.obstaclePadding ?? 2) ||
      isNearProtectedPoint(input, x, z, options.protectedPadding ?? 8) ||
      (options.accept && !options.accept(x, z)) ||
      centers.some((center) => Math.hypot(x - center.x, z - center.z) < options.minimumSeparation)
    ) {
      continue;
    }
    centers.push({ x, z });
  }
  return centers;
};

const clusteredPlacements = (
  input: TerrainVisualInput,
  options: ClusterOptions,
): TerrainVisualPlacement[] => {
  if (options.centers.length === 0) {
    return scatterPlacements(input, options);
  }
  const rng = layerRng(input, options.layerId);
  const placements: TerrainVisualPlacement[] = [];
  const maxAttempts = options.count * 64;
  const halfWidth = input.terrain.size.x / 2 - options.margin;
  const halfDepth = input.terrain.size.z / 2 - options.margin;
  for (let attempt = 0; attempt < maxAttempts && placements.length < options.count; attempt += 1) {
    const center = choose(rng, options.centers);
    const x = center.x + (rng.nextFloat() + rng.nextFloat() - 1) * options.spreadX;
    const z = center.z + (rng.nextFloat() + rng.nextFloat() - 1) * options.spreadZ;
    if (
      Math.abs(x) > halfWidth ||
      Math.abs(z) > halfDepth ||
      intersectsObstacle(input, x, z, options.obstaclePadding) ||
      isNearProtectedPoint(input, x, z, options.protectedPadding) ||
      (options.accept && !options.accept(x, z))
    ) {
      continue;
    }
    placements.push(options.create(rng, x, z));
  }
  return placements;
};

type LayerOptions = Readonly<{
  id: string;
  geometry: TerrainVisualGeometry;
  alignment?: TerrainVisualAlignment;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  collisionSafe?: boolean;
  placements: readonly TerrainVisualPlacement[];
}>;

const layer = (options: LayerOptions): TerrainVisualLayer => ({
  id: options.id,
  geometry: options.geometry,
  alignment: options.alignment ?? "upright",
  roughness: options.roughness ?? 0.9,
  metalness: options.metalness ?? 0,
  opacity: options.opacity ?? 1,
  castShadow: options.castShadow ?? false,
  receiveShadow: options.receiveShadow ?? false,
  collisionSafe: options.collisionSafe ?? true,
  placements: options.placements,
});

const surfacePatchLayer = (
  input: TerrainVisualInput,
  id: string,
  count: number,
  palette: readonly string[],
  width: readonly [number, number],
  depth: readonly [number, number],
  opacity: number,
  accept?: (x: number, z: number) => boolean,
  composition?: Readonly<{
    centers: readonly CompositionCenter[];
    spreadX: number;
    spreadZ: number;
  }>,
): TerrainVisualLayer => {
  const placementOptions: ScatterOptions = {
    layerId: id,
    count,
    margin: 12,
    obstaclePadding: -0.2,
    protectedPadding: 0,
    accept,
    create: (rng, x, z) =>
      placementAt(
        input,
        x,
        z,
        {
          x: randomBetween(rng, width[0], width[1]),
          y: randomBetween(rng, depth[0], depth[1]),
          z: 1,
        },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, palette),
        "surface",
        true,
      ),
  };
  const placements = composition
    ? clusteredPlacements(input, { ...placementOptions, ...composition })
    : scatterPlacements(input, placementOptions);
  return layer({
    id,
    geometry: "patch",
    alignment: "surface",
    roughness: 0.96,
    opacity,
    collisionSafe: false,
    placements,
  });
};

const obstacleBasePlacements = (
  input: TerrainVisualInput,
  layerId: string,
  obstacleKind: TerrainObstacle["kind"],
  perObstacle: number,
  palette: readonly string[],
  scaleRange: readonly [number, number],
): TerrainVisualPlacement[] => {
  const placements: TerrainVisualPlacement[] = [];
  for (const obstacle of input.obstacles.filter((candidate) => candidate.kind === obstacleKind)) {
    const rng = createRng(visualSeed(input), `${layerId}:${obstacle.id}`);
    const baseRadius = Math.max(Math.abs(obstacle.size.x), Math.abs(obstacle.size.z)) * 0.42;
    for (let index = 0; index < perObstacle; index += 1) {
      const angle = rng.nextFloat() * Math.PI * 2;
      const distance = baseRadius + randomBetween(rng, 0.25, 1.65);
      const x = obstacle.position.x + Math.cos(angle) * distance;
      const z = obstacle.position.z + Math.sin(angle) * distance;
      const size = randomBetween(rng, scaleRange[0], scaleRange[1]);
      placements.push(
        placementAt(
          input,
          x,
          z,
          {
            x: size * randomBetween(rng, 0.75, 1.35),
            y: size * randomBetween(rng, 0.5, 0.9),
            z: size,
          },
          rng.nextFloat() * Math.PI * 2,
          choose(rng, palette),
          "surface",
        ),
      );
    }
  }
  return placements;
};

const buildOpenFieldLayers = (input: TerrainVisualInput): TerrainVisualLayer[] => {
  const meadowCenters = buildCompositionCenters(input, {
    id: "open-meadow-composition",
    count: 14,
    margin: 28,
    minimumSeparation: 28,
    obstaclePadding: 4,
    protectedPadding: 12,
    accept: (_x, z) => Math.abs(z) > input.terrain.size.z * 0.18,
  });
  const tracksRng = layerRng(input, "open-tracks");
  const trackPlacements: TerrainVisualPlacement[] = [];
  const segments = 14;
  for (const laneZ of [-67, -61]) {
    for (let index = 0; index < segments; index += 1) {
      const x =
        -input.terrain.size.x * 0.38 + (index / (segments - 1)) * input.terrain.size.x * 0.76;
      const z = laneZ + Math.sin(index * 0.62) * 3 + randomBetween(tracksRng, -0.8, 0.8);
      trackPlacements.push(
        placementAt(
          input,
          x,
          z,
          { x: input.terrain.size.x * 0.06, y: randomBetween(tracksRng, 0.7, 1.15), z: 1 },
          randomBetween(tracksRng, -0.025, 0.025),
          choose(tracksRng, ["#756b4a", "#817550", "#696143"]),
          "surface",
          true,
        ),
      );
    }
  }

  const grass = clusteredPlacements(input, {
    layerId: "open-grass",
    count: 280,
    margin: 8,
    obstaclePadding: 1.2,
    protectedPadding: 3.2,
    centers: meadowCenters,
    spreadX: 28,
    spreadZ: 18,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.28, 0.72);
      const width = randomBetween(rng, 0.13, 0.3);
      return placementAt(
        input,
        x,
        z,
        { x: width, y: height, z: width },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#5f7342", "#70804c", "#7c8753", "#8c8450"]),
        "upright",
      );
    },
  });
  const flowers = clusteredPlacements(input, {
    layerId: "open-flowers",
    count: 36,
    margin: 10,
    obstaclePadding: 1,
    protectedPadding: 4,
    centers: meadowCenters,
    spreadX: 20,
    spreadZ: 13,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.08, 0.16);
      return placementAt(
        input,
        x,
        z,
        { x: size, y: size * 1.35, z: size },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#d8ca8b", "#b7a9c5", "#cfaa94", "#dfd8b4"]),
        "upright",
      );
    },
  });
  const dryWeeds = clusteredPlacements(input, {
    layerId: "open-dry-weeds",
    count: 56,
    margin: 8,
    obstaclePadding: 1.1,
    protectedPadding: 3.5,
    centers: meadowCenters,
    spreadX: 24,
    spreadZ: 15,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.38, 0.9);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.12, 0.24), y: height, z: randomBetween(rng, 0.12, 0.24) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#948053", "#9d8b5c", "#7f784d"]),
        "upright",
      );
    },
  });

  return [
    surfacePatchLayer(
      input,
      "open-soil-patches",
      20,
      ["#74694a", "#81734f", "#66734b", "#6c6946"],
      [7, 18],
      [5, 12],
      0.045,
      undefined,
      { centers: meadowCenters, spreadX: 20, spreadZ: 13 },
    ),
    layer({
      id: "open-tracks",
      geometry: "patch",
      alignment: "surface",
      opacity: 0.045,
      roughness: 0.98,
      collisionSafe: false,
      placements: trackPlacements,
    }),
    layer({ id: "open-grass", geometry: "tuft", placements: grass }),
    layer({ id: "open-dry-weeds", geometry: "tuft", placements: dryWeeds }),
    layer({ id: "open-flowers", geometry: "flower", placements: flowers }),
    layer({
      id: "open-rock-scree",
      geometry: "stone",
      alignment: "surface",
      roughness: 0.94,
      collisionSafe: false,
      placements: obstacleBasePlacements(
        input,
        "open-rock-scree",
        "rock",
        4,
        ["#716d62", "#80796d", "#5f5d56"],
        [0.14, 0.38],
      ),
    }),
  ];
};

const buildForestLayers = (input: TerrainVisualInput): TerrainVisualLayer[] => {
  const pathRng = layerRng(input, "forest-path");
  const pathPlacements: TerrainVisualPlacement[] = [];
  let pathZ = randomBetween(pathRng, -6, 6);
  const segments = 24;
  for (let index = 0; index < segments; index += 1) {
    pathZ += randomBetween(pathRng, -2.4, 2.4);
    const x = -input.terrain.size.x * 0.4 + (index / (segments - 1)) * input.terrain.size.x * 0.8;
    pathPlacements.push(
      placementAt(
        input,
        x,
        pathZ,
        { x: input.terrain.size.x * 0.043, y: randomBetween(pathRng, 4.5, 6.5), z: 1 },
        randomBetween(pathRng, -0.08, 0.08),
        choose(pathRng, ["#705d3f", "#66553a", "#7a6544"]),
        "surface",
        true,
      ),
    );
  }

  const outsidePath = (x: number, z: number): boolean =>
    pathPlacements.every(
      (placement) => Math.hypot(x - placement.position.x, z - placement.position.z) > 11,
    );
  const understoryCenters = buildCompositionCenters(input, {
    id: "forest-understory-composition",
    count: 18,
    margin: 24,
    minimumSeparation: 22,
    obstaclePadding: 2,
    protectedPadding: 10,
    accept: outsidePath,
  });

  const ferns = clusteredPlacements(input, {
    layerId: "forest-ferns",
    count: 220,
    margin: 8,
    obstaclePadding: 1,
    protectedPadding: 4,
    centers: understoryCenters,
    spreadX: 22,
    spreadZ: 16,
    accept: outsidePath,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.45, 1.15);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.45, 0.9), y: height, z: randomBetween(rng, 0.45, 0.9) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#365f38", "#426b3f", "#4c7146", "#5c7048"]),
        "upright",
      );
    },
  });
  const shrubs = clusteredPlacements(input, {
    layerId: "forest-shrubs",
    count: 88,
    margin: 10,
    obstaclePadding: 1.5,
    protectedPadding: 4.5,
    centers: understoryCenters,
    spreadX: 20,
    spreadZ: 14,
    accept: outsidePath,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.45, 1.1);
      return placementAt(
        input,
        x,
        z,
        { x: size * randomBetween(rng, 0.9, 1.5), y: size, z: size * randomBetween(rng, 0.9, 1.5) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#3d5f3d", "#496845", "#526e4a", "#485d49"]),
        "upright",
      );
    },
  });
  const sticks = obstacleBasePlacements(
    input,
    "forest-root-stones",
    "tree",
    3,
    ["#70523b", "#816a4e", "#566346"],
    [0.12, 0.35],
  );

  return [
    surfacePatchLayer(
      input,
      "forest-floor-patches",
      34,
      ["#57513d", "#5d5b42", "#465d43", "#6b5e40"],
      [5, 14],
      [4, 11],
      0.045,
      outsidePath,
      { centers: understoryCenters, spreadX: 18, spreadZ: 13 },
    ),
    layer({
      id: "forest-path",
      geometry: "patch",
      alignment: "surface",
      opacity: 0.055,
      roughness: 0.98,
      collisionSafe: false,
      placements: pathPlacements,
    }),
    layer({ id: "forest-ferns", geometry: "fern", placements: ferns }),
    layer({ id: "forest-shrubs", geometry: "shrub", castShadow: true, placements: shrubs }),
    layer({
      id: "forest-root-stones",
      geometry: "stone",
      alignment: "surface",
      collisionSafe: false,
      placements: sticks,
    }),
  ];
};

const buildUrbanLayers = (input: TerrainVisualInput): TerrainVisualLayer[] => {
  const sidewalkOnly = (x: number, z: number): boolean =>
    isUrbanSidewalkPoint(x, z) && !isUrbanRoadPoint(x, z);
  const wearCenters = buildCompositionCenters(input, {
    id: "urban-wear-composition",
    count: 16,
    margin: 18,
    minimumSeparation: 18,
    obstaclePadding: 0.6,
    protectedPadding: 8,
    accept: sidewalkOnly,
  });
  const rubble = clusteredPlacements(input, {
    layerId: "urban-rubble",
    count: 115,
    margin: 8,
    obstaclePadding: 1.2,
    protectedPadding: 3,
    centers: wearCenters,
    spreadX: 14,
    spreadZ: 11,
    accept: sidewalkOnly,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.18, 0.7);
      return placementAt(
        input,
        x,
        z,
        {
          x: size * randomBetween(rng, 0.7, 1.8),
          y: size * randomBetween(rng, 0.35, 0.8),
          z: size,
        },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#5c5a57", "#706d68", "#505358", "#7b756d"]),
        "surface",
      );
    },
  });
  const manholes = scatterPlacements(input, {
    layerId: "urban-manholes",
    count: 18,
    margin: 16,
    obstaclePadding: -1,
    protectedPadding: 2,
    accept: (x, z) => isUrbanRoadPoint(x, z, -2.4),
    create: (rng, x, z) =>
      placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.7, 1.05), y: randomBetween(rng, 0.7, 1.05), z: 1 },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#2d3135", "#3d4145", "#24272a"]),
        "surface",
        true,
      ),
  });
  const drains = scatterPlacements(input, {
    layerId: "urban-drains",
    count: 24,
    margin: 14,
    obstaclePadding: 0.5,
    protectedPadding: 2.5,
    accept: (x, z) => isUrbanSidewalkPoint(x, z),
    create: (rng, x, z) =>
      placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.45, 0.9), y: 0.08, z: randomBetween(rng, 0.22, 0.42) },
        rng.nextFloat() * Math.PI * 2,
        "#2f3438",
        "upright",
      ),
  });
  const crackWeeds = clusteredPlacements(input, {
    layerId: "urban-crack-weeds",
    count: 60,
    margin: 10,
    obstaclePadding: 0.8,
    protectedPadding: 3,
    centers: wearCenters,
    spreadX: 12,
    spreadZ: 9,
    accept: sidewalkOnly,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.12, 0.4);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.08, 0.18), y: height, z: randomBetween(rng, 0.08, 0.18) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#455a35", "#566342", "#3c4e34"]),
        "upright",
      );
    },
  });

  return [
    surfacePatchLayer(
      input,
      "urban-road-wear",
      36,
      ["#292d30", "#383a3b", "#46423e", "#323334"],
      [3.5, 11],
      [2.5, 8],
      0.065,
      (x, z) => isUrbanRoadPoint(x, z),
    ),
    layer({
      id: "urban-manholes",
      geometry: "disc",
      alignment: "surface",
      roughness: 0.68,
      metalness: 0.35,
      placements: manholes,
    }),
    layer({
      id: "urban-drains",
      geometry: "box",
      roughness: 0.72,
      metalness: 0.3,
      placements: drains,
    }),
    layer({ id: "urban-rubble", geometry: "box", alignment: "surface", placements: rubble }),
    layer({ id: "urban-crack-weeds", geometry: "tuft", placements: crackWeeds }),
  ];
};

const buildRockyLayers = (input: TerrainVisualInput): TerrainVisualLayer[] => {
  const outsideCombatLane = (x: number, z: number): boolean =>
    Math.abs(z) > 42 || Math.abs(x) > input.terrain.size.x * 0.3;
  const rockyCenters = buildCompositionCenters(input, {
    id: "rocky-outcrop-composition",
    count: 18,
    margin: 26,
    minimumSeparation: 24,
    obstaclePadding: 3,
    protectedPadding: 10,
    accept: outsideCombatLane,
  });
  const scree = clusteredPlacements(input, {
    layerId: "rocky-scree",
    count: 210,
    margin: 8,
    obstaclePadding: 1,
    protectedPadding: 3.5,
    centers: rockyCenters,
    spreadX: 24,
    spreadZ: 17,
    accept: outsideCombatLane,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.12, 0.52);
      return placementAt(
        input,
        x,
        z,
        {
          x: size * randomBetween(rng, 0.75, 1.5),
          y: size * randomBetween(rng, 0.38, 0.85),
          z: size,
        },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#716c63", "#877f74", "#605d58", "#958d7e"]),
        "surface",
      );
    },
  });
  const shrubs = clusteredPlacements(input, {
    layerId: "rocky-shrubs",
    count: 54,
    margin: 10,
    obstaclePadding: 1.6,
    protectedPadding: 4,
    centers: rockyCenters,
    spreadX: 20,
    spreadZ: 14,
    accept: outsideCombatLane,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.3, 0.85);
      return placementAt(
        input,
        x,
        z,
        { x: size * randomBetween(rng, 1, 1.5), y: size, z: size * randomBetween(rng, 0.8, 1.35) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#5b6042", "#696648", "#515b45", "#746c49"]),
        "upright",
      );
    },
  });
  const slabs = clusteredPlacements(input, {
    layerId: "rocky-slabs",
    count: 44,
    margin: 14,
    obstaclePadding: 1.8,
    protectedPadding: 4,
    centers: rockyCenters,
    spreadX: 21,
    spreadZ: 15,
    accept: outsideCombatLane,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.55, 1.55);
      return placementAt(
        input,
        x,
        z,
        { x: size * randomBetween(rng, 1.1, 2), y: size * randomBetween(rng, 0.18, 0.4), z: size },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#716b61", "#8c8375", "#5c5851"]),
        "surface",
      );
    },
  });

  return [
    surfacePatchLayer(
      input,
      "rocky-gravel-fans",
      36,
      ["#7a756c", "#8d8579", "#6c6861", "#999082"],
      [5, 16],
      [3.5, 10],
      0.055,
      outsideCombatLane,
      { centers: rockyCenters, spreadX: 19, spreadZ: 13 },
    ),
    layer({ id: "rocky-scree", geometry: "stone", alignment: "surface", placements: scree }),
    layer({ id: "rocky-slabs", geometry: "slab", alignment: "surface", placements: slabs }),
    layer({ id: "rocky-shrubs", geometry: "shrub", placements: shrubs }),
    layer({
      id: "rocky-talus",
      geometry: "stone",
      alignment: "surface",
      collisionSafe: false,
      placements: obstacleBasePlacements(
        input,
        "rocky-talus",
        "rock",
        5,
        ["#6b655c", "#857b6d", "#9a8f7c"],
        [0.18, 0.58],
      ),
    }),
  ];
};

export const buildTerrainVisualPlan = (input: TerrainVisualInput): TerrainVisualPlan => {
  let layers: TerrainVisualLayer[];
  switch (input.terrain.id) {
    case "open_field":
      layers = buildOpenFieldLayers(input);
      break;
    case "forest":
      layers = buildForestLayers(input);
      break;
    case "urban_blocks":
      layers = buildUrbanLayers(input);
      break;
    case "rocky_hills":
      layers = buildRockyLayers(input);
      break;
    default:
      throw new Error(`Missing terrain visual planner '${input.terrain.id}'`);
  }
  return {
    visualVersion: TERRAIN_VISUAL_VERSION,
    terrainId: input.terrain.id,
    layers,
  };
};
