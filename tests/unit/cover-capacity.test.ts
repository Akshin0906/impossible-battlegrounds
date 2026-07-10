import { describe, expect, it } from "vitest";
import type {
  CoverNode,
  NormalizedBattleSetup,
  RuntimeTerrain,
  TerrainObstacle,
} from "../../src/domain/battle";
import { loadContentRegistry } from "../../src/domain/content";
import {
  generateRuntimeTerrain,
  nearestCover,
  obstacleCoverCapacity,
} from "../../src/simulation/terrain";

const obstacle = (
  kind: TerrainObstacle["kind"],
  size: TerrainObstacle["size"],
): TerrainObstacle => ({
  id: `${kind}-test`,
  kind,
  position: { x: 0, y: 0, z: 0 },
  size,
  blocksMovement: true,
  blocksLineOfSight: true,
  coverQuality: 0.6,
});

const node = (patch: Partial<CoverNode>): CoverNode => ({
  id: "node",
  capacityGroupId: "group",
  capacity: 1,
  position: { x: 0, y: 0, z: 0 },
  normal: { x: -1, y: 0, z: 0 },
  coverQuality: 0.6,
  blocksLineOfSight: true,
  ...patch,
});

const terrainWithNodes = (coverNodes: CoverNode[]): RuntimeTerrain => ({
  definition: {
    id: "test",
    displayName: "Test",
    size: { x: 100, z: 100 },
    movementModifier: 1,
    visibilityModifier: 1,
    coverDensity: 1,
    elevationModifier: 0,
    obstacleDensity: 1,
    description: "Test terrain",
  },
  obstacles: [],
  coverNodes,
  warnings: [],
});

const setupForTerrain = (terrainId: string): NormalizedBattleSetup => ({
  schemaVersion: 1,
  simulationVersion: "test",
  contentVersion: "test",
  contentHash: "test",
  seed: "cover-capacity-test",
  terrainId,
  startingDistance: 100,
  armyA: { armyId: "A", squads: [] },
  armyB: { armyId: "B", squads: [] },
  setupHash: `cover-capacity-${terrainId}`,
});

describe("physical cover capacity", () => {
  it("limits trees and corners to one soldier and scales rocks by horizontal span", () => {
    expect(obstacleCoverCapacity(obstacle("tree", { x: 3.4, y: 9, z: 3.4 }))).toBe(1);
    expect(obstacleCoverCapacity(obstacle("rock", { x: 2.5, y: 1.2, z: 2.2 }))).toBe(1);
    expect(obstacleCoverCapacity(obstacle("rock", { x: 3.8, y: 3, z: 3.8 }))).toBe(2);
    expect(obstacleCoverCapacity(obstacle("rock", { x: 5.8, y: 4.5, z: 5.8 }))).toBe(4);
    expect(obstacleCoverCapacity(obstacle("building", { x: 42, y: 30, z: 36 }))).toBe(1);
  });

  it("generates one shared-capacity group per tree and one slot per building corner", () => {
    const registry = loadContentRegistry();
    const forest = generateRuntimeTerrain(setupForTerrain("forest"), registry);
    const firstTree = forest.obstacles.find((entry) => entry.kind === "tree")!;
    const treeNodes = forest.coverNodes.filter((entry) => entry.capacityGroupId === firstTree.id);

    expect(treeNodes).toHaveLength(4);
    expect(treeNodes.every((entry) => entry.capacity === 1)).toBe(true);

    const urban = generateRuntimeTerrain(setupForTerrain("urban_blocks"), registry);
    const firstBuilding = urban.obstacles.find((entry) => entry.kind === "building")!;
    const buildingNodes = urban.coverNodes.filter((entry) =>
      entry.id.startsWith(`${firstBuilding.id}-corner-`),
    );

    expect(buildingNodes).toHaveLength(4);
    expect(new Set(buildingNodes.map((entry) => entry.capacityGroupId)).size).toBe(4);
    expect(buildingNodes.every((entry) => entry.capacity === 1)).toBe(true);
  });

  it("rejects exposed or reserved nodes when choosing cover", () => {
    const protectedNear = node({
      id: "protected-near",
      capacityGroupId: "near-rock",
      position: { x: -4, y: 0, z: 0 },
      normal: { x: -1, y: 0, z: 0 },
    });
    const exposed = node({
      id: "exposed",
      capacityGroupId: "exposed-rock",
      position: { x: 2, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 },
    });
    const protectedFar = node({
      id: "protected-far",
      capacityGroupId: "far-rock",
      position: { x: -8, y: 0, z: 0 },
      normal: { x: -1, y: 0, z: 0 },
    });
    const terrain = terrainWithNodes([exposed, protectedNear, protectedFar]);
    const threat = { x: 20, y: 0, z: 0 };

    expect(nearestCover(terrain, { x: 0, y: 0, z: 0 }, threat, 20)?.id).toBe("protected-near");
    expect(
      nearestCover(
        terrain,
        { x: 0, y: 0, z: 0 },
        threat,
        20,
        (entry) => entry.id !== "protected-near",
      )?.id,
    ).toBe("protected-far");
  });
});
