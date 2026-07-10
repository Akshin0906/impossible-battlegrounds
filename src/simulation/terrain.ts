import type {
  CoverNode,
  NormalizedBattleSetup,
  RuntimeTerrain,
  TerrainDefinition,
  TerrainObstacle,
  Vec3,
} from "../domain/battle";
import type { ContentRegistry } from "../domain/content";
import { quantize, quantizeVec3 } from "./deterministicMath";
import { createRng } from "./rng";
import { URBAN_BUILDING_X, URBAN_BUILDING_Z } from "./urbanLayout";

export type TerrainAabb = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

export type TerrainPoint = Pick<Vec3, "x" | "z">;

const AABB_EPSILON = 1e-9;
const COVER_SLOT_SPACING = 1.4;
const COVER_STANDOFF = 1.4;

const boundedCoverCapacity = (span: number, maximum: number): number =>
  Math.max(1, Math.min(maximum, Math.floor(Math.abs(span) / COVER_SLOT_SPACING)));

export const obstacleCoverCapacity = (obstacle: TerrainObstacle): number => {
  if (obstacle.kind === "tree" || obstacle.kind === "building") {
    return 1;
  }
  const averageHorizontalSpan = (Math.abs(obstacle.size.x) + Math.abs(obstacle.size.z)) / 2;
  return boundedCoverCapacity(averageHorizontalSpan, obstacle.kind === "wall" ? 8 : 4);
};

const pushBuildingCornerCover = (nodes: CoverNode[], obstacle: TerrainObstacle): void => {
  const corners = [
    { sx: 1, sz: 1 },
    { sx: 1, sz: -1 },
    { sx: -1, sz: 1 },
    { sx: -1, sz: -1 },
  ];
  for (const [index, corner] of corners.entries()) {
    const id = `${obstacle.id}-corner-${index}`;
    nodes.push({
      id,
      capacityGroupId: id,
      capacity: 1,
      position: quantizeVec3({
        x: obstacle.position.x + corner.sx * (Math.abs(obstacle.size.x) / 2 + COVER_STANDOFF),
        y: obstacle.position.y,
        z: obstacle.position.z + corner.sz * (Math.abs(obstacle.size.z) / 2 + COVER_STANDOFF),
      }),
      normal: {
        x: corner.sx * Math.SQRT1_2,
        y: 0,
        z: corner.sz * Math.SQRT1_2,
      },
      coverQuality: obstacle.coverQuality,
      blocksLineOfSight: obstacle.blocksLineOfSight,
    });
  }
};

const pushDirectionalCover = (nodes: CoverNode[], obstacle: TerrainObstacle): void => {
  const capacity = obstacleCoverCapacity(obstacle);
  const faces = [
    {
      x: Math.abs(obstacle.size.x) / 2 + COVER_STANDOFF,
      z: 0,
      nx: 1,
      nz: 0,
      tangentSpan: Math.abs(obstacle.size.z),
      tx: 0,
      tz: 1,
    },
    {
      x: -Math.abs(obstacle.size.x) / 2 - COVER_STANDOFF,
      z: 0,
      nx: -1,
      nz: 0,
      tangentSpan: Math.abs(obstacle.size.z),
      tx: 0,
      tz: 1,
    },
    {
      x: 0,
      z: Math.abs(obstacle.size.z) / 2 + COVER_STANDOFF,
      nx: 0,
      nz: 1,
      tangentSpan: Math.abs(obstacle.size.x),
      tx: 1,
      tz: 0,
    },
    {
      x: 0,
      z: -Math.abs(obstacle.size.z) / 2 - COVER_STANDOFF,
      nx: 0,
      nz: -1,
      tangentSpan: Math.abs(obstacle.size.x),
      tx: 1,
      tz: 0,
    },
  ];
  for (const [faceIndex, face] of faces.entries()) {
    const slotCount = Math.min(capacity, boundedCoverCapacity(face.tangentSpan, capacity));
    for (let slotIndex = 0; slotIndex < slotCount; slotIndex += 1) {
      const tangentOffset = (slotIndex - (slotCount - 1) / 2) * COVER_SLOT_SPACING;
      nodes.push({
        id: `${obstacle.id}-cover-${faceIndex}-slot-${slotIndex}`,
        capacityGroupId: obstacle.id,
        capacity,
        position: quantizeVec3({
          x: obstacle.position.x + face.x + face.tx * tangentOffset,
          y: obstacle.position.y,
          z: obstacle.position.z + face.z + face.tz * tangentOffset,
        }),
        normal: { x: face.nx, y: 0, z: face.nz },
        coverQuality: obstacle.coverQuality,
        blocksLineOfSight: obstacle.blocksLineOfSight,
      });
    }
  }
};

const pushCoverForObstacle = (nodes: CoverNode[], obstacle: TerrainObstacle): void => {
  if (obstacle.kind === "building") {
    pushBuildingCornerCover(nodes, obstacle);
    return;
  }
  pushDirectionalCover(nodes, obstacle);
};

const randomPosition = (
  terrain: TerrainDefinition,
  rng: ReturnType<typeof createRng>,
  margin: number,
): Vec3 => {
  const x = quantize(
    rng.intInclusive(-terrain.size.x / 2 + margin, terrain.size.x / 2 - margin),
    0.01,
  );
  const z = quantize(
    rng.intInclusive(-terrain.size.z / 2 + margin, terrain.size.z / 2 - margin),
    0.01,
  );
  return { x, y: terrainHeightAt(terrain, x, z), z };
};

const fade = (t: number): number => t * t * (3 - 2 * t);

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// Integer lattice hash built on Math.imul/bitwise ops only, so heights stay
// bit-identical across JS engines (Math.sin/cos give no such guarantee).
const latticeHash = (ix: number, iz: number, seed: number): number => {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (((h ^ (h >>> 16)) >>> 0) / 4294967295) * 2 - 1;
};

export const terrainNoise2D = (x: number, z: number, wavelength: number, seed: number): number => {
  const sx = x / wavelength;
  const sz = z / wavelength;
  const x0 = Math.floor(sx);
  const z0 = Math.floor(sz);
  const tx = fade(sx - x0);
  const tz = fade(sz - z0);
  const v00 = latticeHash(x0, z0, seed);
  const v10 = latticeHash(x0 + 1, z0, seed);
  const v01 = latticeHash(x0, z0 + 1, seed);
  const v11 = latticeHash(x0 + 1, z0 + 1, seed);
  const top = v00 + (v10 - v00) * tx;
  const bottom = v01 + (v11 - v01) * tx;
  return top + (bottom - top) * tz;
};

// Relief flattens to zero near the battlefield boundary so routed units exit
// over level ground and the field meets the surrounding apron seamlessly.
const EDGE_FLAT_MARGIN = 52;

export const terrainHeightAt = (terrain: TerrainDefinition, x: number, z: number): number => {
  if (terrain.id === "urban_blocks") {
    return 0;
  }
  const relief =
    terrain.id === "rocky_hills"
      ? terrainNoise2D(x, z, 86, 7) * 4.2 +
        terrainNoise2D(x, z, 33, 19) * 1.6 +
        terrainNoise2D(x, z, 13, 41) * 0.45
      : terrain.id === "forest"
        ? terrainNoise2D(x, z, 72, 11) * 2.1 + terrainNoise2D(x, z, 27, 29) * 0.65
        : terrainNoise2D(x, z, 94, 3) * 1.7 + terrainNoise2D(x, z, 31, 17) * 0.5;
  const edgeX = fade(clamp01((terrain.size.x / 2 - Math.abs(x)) / EDGE_FLAT_MARGIN));
  const edgeZ = fade(clamp01((terrain.size.z / 2 - Math.abs(z)) / EDGE_FLAT_MARGIN));
  return quantize(relief * edgeX * edgeZ, 0.05);
};

export const generateRuntimeTerrain = (
  setup: NormalizedBattleSetup,
  registry: ContentRegistry,
): RuntimeTerrain => {
  const definition = registry.terrainMap.get(setup.terrainId);
  if (!definition) {
    throw new Error(`Missing terrain '${setup.terrainId}'`);
  }
  const rng = createRng(`${setup.seed}:${setup.setupHash}`, `terrain:${definition.id}`);
  const obstacles: TerrainObstacle[] = [];
  const coverNodes: CoverNode[] = [];
  const warnings: string[] = [];

  if (definition.id === "open_field") {
    for (let index = 0; index < 8; index += 1) {
      const obstacle: TerrainObstacle = {
        id: `field-rock-${index}`,
        kind: "rock",
        position: randomPosition(definition, rng, 35),
        size: { x: 2.5, y: 1.2, z: 2.2 },
        blocksMovement: true,
        blocksLineOfSight: false,
        coverQuality: 0.22,
      };
      obstacles.push(obstacle);
      pushCoverForObstacle(coverNodes, obstacle);
    }
  }

  if (definition.id === "forest") {
    for (let index = 0; index < 72; index += 1) {
      const radius = rng.intInclusive(16, 34) / 10;
      const obstacle: TerrainObstacle = {
        id: `tree-${index}`,
        kind: "tree",
        position: randomPosition(definition, rng, 24),
        size: { x: radius, y: rng.intInclusive(55, 95) / 10, z: radius },
        blocksMovement: true,
        blocksLineOfSight: true,
        coverQuality: 0.58,
      };
      obstacles.push(obstacle);
      pushCoverForObstacle(coverNodes, obstacle);
    }
  }

  if (definition.id === "urban_blocks") {
    let index = 0;
    for (const x of URBAN_BUILDING_X) {
      for (const z of URBAN_BUILDING_Z) {
        if (rng.chance(0.12)) {
          continue;
        }
        const obstacle: TerrainObstacle = {
          id: `building-${index}`,
          kind: "building",
          position: { x: x + rng.intInclusive(-7, 7), y: 0, z: z + rng.intInclusive(-6, 6) },
          size: {
            x: rng.intInclusive(26, 42),
            y: rng.intInclusive(16, 34),
            z: rng.intInclusive(20, 36),
          },
          blocksMovement: true,
          blocksLineOfSight: true,
          coverQuality: 0.78,
        };
        obstacles.push(obstacle);
        pushCoverForObstacle(coverNodes, obstacle);
        index += 1;
      }
    }
  }

  if (definition.id === "rocky_hills") {
    for (let index = 0; index < 42; index += 1) {
      const position = randomPosition(definition, rng, 30);
      const obstacle: TerrainObstacle = {
        id: `rock-${index}`,
        kind: "rock",
        position,
        size: {
          x: rng.intInclusive(24, 58) / 10,
          y: rng.intInclusive(16, 45) / 10,
          z: rng.intInclusive(24, 58) / 10,
        },
        blocksMovement: true,
        blocksLineOfSight: rng.chance(0.65),
        coverQuality: 0.52,
      };
      obstacles.push(obstacle);
      pushCoverForObstacle(coverNodes, obstacle);
    }
  }

  if (coverNodes.length === 0 && definition.coverDensity > 0.1) {
    warnings.push(
      "Terrain requested cover but generated no cover nodes; units will use fallback movement.",
    );
  }

  return { definition, obstacles, coverNodes, warnings };
};

export const obstacleAabb = (obstacle: TerrainObstacle, padding = 0): TerrainAabb => {
  const halfX = Math.max(0, Math.abs(obstacle.size.x) / 2 + padding);
  const halfZ = Math.max(0, Math.abs(obstacle.size.z) / 2 + padding);
  return {
    minX: obstacle.position.x - halfX,
    maxX: obstacle.position.x + halfX,
    minZ: obstacle.position.z - halfZ,
    maxZ: obstacle.position.z + halfZ,
  };
};

export const pointInAabb = (point: TerrainPoint, aabb: TerrainAabb): boolean => {
  const minX = Math.min(aabb.minX, aabb.maxX);
  const maxX = Math.max(aabb.minX, aabb.maxX);
  const minZ = Math.min(aabb.minZ, aabb.maxZ);
  const maxZ = Math.max(aabb.minZ, aabb.maxZ);
  return (
    point.x >= minX - AABB_EPSILON &&
    point.x <= maxX + AABB_EPSILON &&
    point.z >= minZ - AABB_EPSILON &&
    point.z <= maxZ + AABB_EPSILON
  );
};

export const segmentIntersectsAabb = (
  a: TerrainPoint,
  b: TerrainPoint,
  aabb: TerrainAabb,
): boolean => {
  const minX = Math.min(aabb.minX, aabb.maxX);
  const maxX = Math.max(aabb.minX, aabb.maxX);
  const minZ = Math.min(aabb.minZ, aabb.maxZ);
  const maxZ = Math.max(aabb.minZ, aabb.maxZ);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let enter = 0;
  let exit = 1;

  if (Math.abs(dx) <= AABB_EPSILON) {
    if (a.x < minX - AABB_EPSILON || a.x > maxX + AABB_EPSILON) {
      return false;
    }
  } else {
    let axisEnter = (minX - a.x) / dx;
    let axisExit = (maxX - a.x) / dx;
    if (axisEnter > axisExit) {
      [axisEnter, axisExit] = [axisExit, axisEnter];
    }
    enter = Math.max(enter, axisEnter);
    exit = Math.min(exit, axisExit);
    if (enter > exit + AABB_EPSILON) {
      return false;
    }
  }

  if (Math.abs(dz) <= AABB_EPSILON) {
    if (a.z < minZ - AABB_EPSILON || a.z > maxZ + AABB_EPSILON) {
      return false;
    }
  } else {
    let axisEnter = (minZ - a.z) / dz;
    let axisExit = (maxZ - a.z) / dz;
    if (axisEnter > axisExit) {
      [axisEnter, axisExit] = [axisExit, axisEnter];
    }
    enter = Math.max(enter, axisEnter);
    exit = Math.min(exit, axisExit);
    if (enter > exit + AABB_EPSILON) {
      return false;
    }
  }

  return exit >= -AABB_EPSILON && enter <= 1 + AABB_EPSILON;
};

export const segmentIntersectsObstacle = (
  a: TerrainPoint,
  b: TerrainPoint,
  obstacle: TerrainObstacle,
  padding = 0,
): boolean => segmentIntersectsAabb(a, b, obstacleAabb(obstacle, padding));

export const obstacleOccupiesPoint = (
  obstacle: TerrainObstacle,
  point: TerrainPoint,
  padding = 0,
): boolean => pointInAabb(point, obstacleAabb(obstacle, padding));

export const lineOfSightBlockersBetween = (
  terrain: RuntimeTerrain,
  a: TerrainPoint,
  b: TerrainPoint,
): TerrainObstacle[] => {
  return terrain.obstacles.filter(
    (obstacle) => obstacle.blocksLineOfSight && segmentIntersectsObstacle(a, b, obstacle),
  );
};

export const hasLineOfSight = (terrain: RuntimeTerrain, a: Vec3, b: Vec3): boolean => {
  for (const obstacle of terrain.obstacles) {
    if (obstacle.blocksLineOfSight && segmentIntersectsObstacle(a, b, obstacle)) {
      return false;
    }
  }
  return true;
};

export const movementBlockersAt = (
  terrain: RuntimeTerrain,
  point: TerrainPoint,
  padding = 0,
): TerrainObstacle[] => {
  return terrain.obstacles.filter(
    (obstacle) => obstacle.blocksMovement && obstacleOccupiesPoint(obstacle, point, padding),
  );
};

export const movementBlockersBetween = (
  terrain: RuntimeTerrain,
  a: TerrainPoint,
  b: TerrainPoint,
  padding = 0,
): TerrainObstacle[] => {
  return terrain.obstacles.filter(
    (obstacle) => obstacle.blocksMovement && segmentIntersectsObstacle(a, b, obstacle, padding),
  );
};

export const isMovementBlockedAt = (
  terrain: RuntimeTerrain,
  point: TerrainPoint,
  padding = 0,
): boolean => {
  for (const obstacle of terrain.obstacles) {
    if (obstacle.blocksMovement && obstacleOccupiesPoint(obstacle, point, padding)) {
      return true;
    }
  }
  return false;
};

export const nearestCover = (
  terrain: RuntimeTerrain,
  position: Vec3,
  threat: Vec3,
  maxDistance: number,
  canUse: (node: CoverNode) => boolean = () => true,
): CoverNode | undefined => {
  let best: CoverNode | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const node of terrain.coverNodes) {
    if (!canUse(node)) {
      continue;
    }
    const dx = node.position.x - position.x;
    const dz = node.position.z - position.z;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq > maxDistance * maxDistance) {
      continue;
    }
    const threatDot =
      (threat.x - node.position.x) * node.normal.x + (threat.z - node.position.z) * node.normal.z;
    if (threatDot >= -AABB_EPSILON) {
      continue;
    }
    const score = distanceSq - node.coverQuality * 120 - 50;
    if (score < bestScore) {
      best = node;
      bestScore = score;
    }
  }
  return best;
};
