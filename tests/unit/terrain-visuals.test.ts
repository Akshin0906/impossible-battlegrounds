import { describe, expect, it } from "vitest";
import type { TerrainObstacle } from "../../src/domain/battle";
import { loadContentRegistry } from "../../src/domain/content";
import {
  TERRAIN_VISUAL_VERSION,
  buildTerrainVisualPlan,
  isTerrainVisualPlacementClear,
  sampleTerrainNormal,
  terrainVisualStyles,
  type TerrainVisualInput,
} from "../../src/render/terrainVisuals";
import { hashObject } from "../../src/simulation/resultHash";

const registry = loadContentRegistry();
const terrainIds = ["open_field", "forest", "urban_blocks", "rocky_hills"] as const;

const obstacleFor = (terrainId: (typeof terrainIds)[number]): TerrainObstacle => ({
  id: `${terrainId}-fixture-obstacle`,
  kind: terrainId === "forest" ? "tree" : terrainId === "urban_blocks" ? "building" : "rock",
  position: { x: 24, y: 0, z: 22 },
  size: terrainId === "urban_blocks" ? { x: 30, y: 20, z: 24 } : { x: 4, y: 6, z: 4 },
  blocksMovement: true,
  blocksLineOfSight: terrainId !== "open_field",
  coverQuality: 0.5,
});

const inputFor = (terrainId: (typeof terrainIds)[number]): TerrainVisualInput => ({
  setupSeed: "terrain-visual-fixture",
  setupHash: "fixture-hash",
  terrain: registry.terrainMap.get(terrainId)!,
  obstacles: [obstacleFor(terrainId)],
  protectedPoints: [
    { x: -50, z: -10 },
    { x: 50, z: 10 },
  ],
});

describe("terrain visual planning", () => {
  it("provides a visual style and deterministic layered plan for every terrain", () => {
    expect(Object.keys(terrainVisualStyles).sort()).toEqual([...terrainIds].sort());
    for (const terrainId of terrainIds) {
      const input = inputFor(terrainId);
      const first = buildTerrainVisualPlan(input);
      const second = buildTerrainVisualPlan(input);

      expect(first).toEqual(second);
      expect(first.visualVersion).toBe(TERRAIN_VISUAL_VERSION);
      expect(first.terrainId).toBe(terrainId);
      expect(first.layers.length).toBeGreaterThanOrEqual(5);
      expect(new Set(first.layers.map((layer) => layer.id)).size).toBe(first.layers.length);
      expect(
        first.layers.reduce((total, layer) => total + layer.placements.length, 0),
      ).toBeGreaterThan(250);
    }
  });

  it("pins plan hashes so visual replay changes require an explicit version update", () => {
    const hashes = Object.fromEntries(
      terrainIds.map((terrainId) => [
        terrainId,
        hashObject(buildTerrainVisualPlan(inputFor(terrainId))),
      ]),
    );

    expect(hashes).toEqual({
      open_field: "f6937892",
      forest: "6a35ccef",
      urban_blocks: "efc9e80e",
      rocky_hills: "503a9e91",
    });
  });

  it("keeps transforms finite, normalized, in bounds, and clear where promised", () => {
    for (const terrainId of terrainIds) {
      const input = inputFor(terrainId);
      const plan = buildTerrainVisualPlan(input);
      for (const layer of plan.layers) {
        for (const placement of layer.placements) {
          expect(
            [
              placement.position.x,
              placement.position.y,
              placement.position.z,
              placement.normal.x,
              placement.normal.y,
              placement.normal.z,
              placement.scale.x,
              placement.scale.y,
              placement.scale.z,
              placement.yaw,
            ].every(Number.isFinite),
          ).toBe(true);
          expect(placement.scale.x).toBeGreaterThan(0);
          expect(placement.scale.y).toBeGreaterThan(0);
          expect(placement.scale.z).toBeGreaterThan(0);
          expect(
            Math.hypot(placement.normal.x, placement.normal.y, placement.normal.z),
          ).toBeCloseTo(1, 8);
          expect(Math.abs(placement.position.x)).toBeLessThanOrEqual(input.terrain.size.x / 2);
          expect(Math.abs(placement.position.z)).toBeLessThanOrEqual(input.terrain.size.z / 2);
          if (layer.collisionSafe) {
            expect(isTerrainVisualPlacementClear(input, placement)).toBe(true);
          }
        }
      }
    }
  });

  it("samples upward terrain normals at flat and relieved locations", () => {
    for (const terrainId of terrainIds) {
      const terrain = registry.terrainMap.get(terrainId)!;
      const normal = sampleTerrainNormal(terrain, 17, -23);
      expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 8);
      expect(normal.y).toBeGreaterThan(0.75);
      if (terrainId === "urban_blocks") {
        expect(normal).toEqual({ x: 0, y: 1, z: 0 });
      }
    }
  });
});
