import type { TerrainDefinition, TerrainObstacle, Vec3 } from "../domain/battle";
import { createRng, type DeterministicRng } from "../simulation/rng";
import { terrainHeightAt } from "../simulation/terrain";
import { isUrbanRoadPoint, isUrbanSidewalkPoint } from "../simulation/urbanLayout";

export const TERRAIN_VISUAL_VERSION = 1;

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
      [0, "#66b9e8"],
      [0.46, "#b9def0"],
      [0.76, "#f2d49a"],
      [1, "#edf0d8"],
    ],
    cloudColor: "#fffdf5",
    fogColor: "#d6dfc8",
    fogNearScale: 0.78,
    fogFarScale: 2.25,
    hemisphereSky: "#f8fafc",
    hemisphereGround: "#53633d",
    hemisphereIntensity: 1.36,
    sunColor: "#fff1cf",
    sunIntensity: 2.85,
    rimColor: "#9ac8e8",
    rimIntensity: 0.8,
    fillColor: "#f4c982",
    fillIntensity: 0.42,
    exposure: 1.11,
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
    hemisphereIntensity: 1.18,
    sunColor: "#ffe8b5",
    sunIntensity: 2.95,
    rimColor: "#87af9f",
    rimIntensity: 0.66,
    fillColor: "#c7a66d",
    fillIntensity: 0.46,
    exposure: 1.18,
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
    sunIntensity: 2.55,
    rimColor: "#9db4ca",
    rimIntensity: 0.72,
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
    sunIntensity: 3.05,
    rimColor: "#8fb4ca",
    rimIntensity: 0.68,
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

const choose = (rng: DeterministicRng, values: readonly string[]): string =>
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
): TerrainVisualLayer => {
  const placements = scatterPlacements(input, {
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
  });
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
  const tracksRng = layerRng(input, "open-tracks");
  const trackPlacements: TerrainVisualPlacement[] = [];
  const segments = 18;
  for (const laneZ of [-14, 14]) {
    for (let index = 0; index < segments; index += 1) {
      const x =
        -input.terrain.size.x * 0.38 + (index / (segments - 1)) * input.terrain.size.x * 0.76;
      const z = laneZ + randomBetween(tracksRng, -2.2, 2.2);
      trackPlacements.push(
        placementAt(
          input,
          x,
          z,
          { x: input.terrain.size.x * 0.05, y: randomBetween(tracksRng, 1.4, 2.4), z: 1 },
          randomBetween(tracksRng, -0.06, 0.06),
          choose(tracksRng, ["#897548", "#9b8350", "#74623c"]),
          "surface",
          true,
        ),
      );
    }
  }

  const grass = scatterPlacements(input, {
    layerId: "open-grass",
    count: 420,
    margin: 8,
    obstaclePadding: 1.2,
    protectedPadding: 3.2,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.32, 0.95);
      const width = randomBetween(rng, 0.16, 0.38);
      return placementAt(
        input,
        x,
        z,
        { x: width, y: height, z: width },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#557c36", "#6c8b44", "#839552", "#a2974f"]),
        "upright",
      );
    },
  });
  const flowers = scatterPlacements(input, {
    layerId: "open-flowers",
    count: 120,
    margin: 10,
    obstaclePadding: 1,
    protectedPadding: 4,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.08, 0.18);
      return placementAt(
        input,
        x,
        z,
        { x: size, y: size * 1.35, z: size },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#e9d88a", "#d8b4fe", "#f5b6a8", "#f7efc4"]),
        "upright",
      );
    },
  });
  const dryWeeds = scatterPlacements(input, {
    layerId: "open-dry-weeds",
    count: 105,
    margin: 8,
    obstaclePadding: 1.1,
    protectedPadding: 3.5,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.45, 1.15);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.12, 0.28), y: height, z: randomBetween(rng, 0.12, 0.28) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#a98b50", "#b39a5a", "#8f8245"]),
        "upright",
      );
    },
  });

  return [
    surfacePatchLayer(
      input,
      "open-soil-patches",
      42,
      ["#826f44", "#9b8450", "#60783b", "#6f6b36"],
      [5, 16],
      [5, 14],
      0.07,
    ),
    layer({
      id: "open-tracks",
      geometry: "patch",
      alignment: "surface",
      opacity: 0.08,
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
        7,
        ["#756e5f", "#8b806c", "#5f5a50"],
        [0.16, 0.48],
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

  const ferns = scatterPlacements(input, {
    layerId: "forest-ferns",
    count: 280,
    margin: 8,
    obstaclePadding: 1,
    protectedPadding: 4,
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.45, 1.15);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.45, 0.9), y: height, z: randomBetween(rng, 0.45, 0.9) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#2f7138", "#3f8142", "#4b8a49", "#607d43"]),
        "upright",
      );
    },
  });
  const shrubs = scatterPlacements(input, {
    layerId: "forest-shrubs",
    count: 125,
    margin: 10,
    obstaclePadding: 1.5,
    protectedPadding: 4.5,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.45, 1.1);
      return placementAt(
        input,
        x,
        z,
        { x: size * randomBetween(rng, 0.9, 1.5), y: size, z: size * randomBetween(rng, 0.9, 1.5) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#37663a", "#477543", "#527c47", "#46634a"]),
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
      58,
      ["#5c5236", "#61613b", "#3d6540", "#74613a"],
      [5, 14],
      [4, 11],
      0.06,
    ),
    layer({
      id: "forest-path",
      geometry: "patch",
      alignment: "surface",
      opacity: 0.08,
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
  const rubble = scatterPlacements(input, {
    layerId: "urban-rubble",
    count: 145,
    margin: 8,
    obstaclePadding: 1.2,
    protectedPadding: 3,
    accept: (x, z) => isUrbanSidewalkPoint(x, z) && !isUrbanRoadPoint(x, z),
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
        choose(rng, ["#5f5b56", "#77716a", "#4c5055", "#8b8175"]),
        "surface",
      );
    },
  });
  const manholes = scatterPlacements(input, {
    layerId: "urban-manholes",
    count: 22,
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
    count: 30,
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
  const crackWeeds = scatterPlacements(input, {
    layerId: "urban-crack-weeds",
    count: 80,
    margin: 10,
    obstaclePadding: 0.8,
    protectedPadding: 3,
    accept: (x, z) => isUrbanSidewalkPoint(x, z),
    create: (rng, x, z) => {
      const height = randomBetween(rng, 0.12, 0.4);
      return placementAt(
        input,
        x,
        z,
        { x: randomBetween(rng, 0.08, 0.18), y: height, z: randomBetween(rng, 0.08, 0.18) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#415f2f", "#586c39", "#354d2c"]),
        "upright",
      );
    },
  });

  return [
    surfacePatchLayer(
      input,
      "urban-road-wear",
      48,
      ["#1f2428", "#34383b", "#4a4540", "#2f3032"],
      [3.5, 11],
      [2.5, 8],
      0.1,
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
  const scree = scatterPlacements(input, {
    layerId: "rocky-scree",
    count: 310,
    margin: 8,
    obstaclePadding: 1,
    protectedPadding: 3.5,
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
        choose(rng, ["#746d61", "#918779", "#5c5954", "#a49a88"]),
        "surface",
      );
    },
  });
  const shrubs = scatterPlacements(input, {
    layerId: "rocky-shrubs",
    count: 92,
    margin: 10,
    obstaclePadding: 1.6,
    protectedPadding: 4,
    create: (rng, x, z) => {
      const size = randomBetween(rng, 0.3, 0.85);
      return placementAt(
        input,
        x,
        z,
        { x: size * randomBetween(rng, 1, 1.5), y: size, z: size * randomBetween(rng, 0.8, 1.35) },
        rng.nextFloat() * Math.PI * 2,
        choose(rng, ["#58613a", "#6e6a3b", "#4e5d3f", "#7b7142"]),
        "upright",
      );
    },
  });
  const slabs = scatterPlacements(input, {
    layerId: "rocky-slabs",
    count: 76,
    margin: 14,
    obstaclePadding: 1.8,
    protectedPadding: 4,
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
      64,
      ["#81796c", "#9b8e7a", "#6c675e", "#aa9d87"],
      [5, 16],
      [3.5, 10],
      0.08,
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
        6,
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
