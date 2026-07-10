import { describe, expect, it } from "vitest";
import type { Vec2 } from "../../src/domain/battle";
import {
  CAMERA_PRESET_IDS,
  cameraPresetOptions,
  clampBattleCameraTarget,
  computeBattleCameraFocus,
  getBattleCameraTargetBounds,
  getBattleCameraZoomLimits,
  normalizeCameraAspect,
  resolveBattleCameraPreset,
  type BattleCameraSubject,
  type CameraPresetId,
} from "../../src/render/battleCamera";

const terrainSize: Vec2 = { x: 640, z: 360 };
const subjects: BattleCameraSubject[] = [
  { position: { x: -72, y: 0, z: -48 }, height: 2, radius: 1 },
  { position: { x: -54, y: 1, z: 38 }, height: 2, radius: 1 },
  { position: { x: 58, y: 0, z: -35 }, height: 2, radius: 1 },
  { position: { x: 76, y: 1, z: 44 }, height: 2, radius: 1 },
];

const resolve = (preset: CameraPresetId, aspect = 16 / 9) =>
  resolveBattleCameraPreset({ preset, terrainSize, aspect, subjects });

describe("battle camera presets", () => {
  it("exposes the four deliberate views with stable integration metadata", () => {
    expect(CAMERA_PRESET_IDS).toEqual(["overview", "tactical", "cinematic", "selected"]);
    expect(cameraPresetOptions.map(({ id, label, shortcut }) => ({ id, label, shortcut }))).toEqual(
      [
        { id: "overview", label: "Overview", shortcut: "O" },
        { id: "tactical", label: "Tactical", shortcut: "T" },
        { id: "cinematic", label: "Cinematic", shortcut: "C" },
        { id: "selected", label: "Focus unit", shortcut: "F" },
      ],
    );
    expect(cameraPresetOptions.find(({ id }) => id === "selected")?.requiresSelection).toBe(true);
  });

  it("resolves distinct overview, tactical, and cinematic compositions", () => {
    const overview = resolve("overview");
    const tactical = resolve("tactical");
    const cinematic = resolve("cinematic");

    expect(overview.distance).toBeGreaterThan(tactical.distance);
    expect(tactical.distance).toBeGreaterThan(cinematic.distance);
    expect(tactical.elevationDegrees).toBeGreaterThan(overview.elevationDegrees);
    expect(overview.elevationDegrees).toBeGreaterThan(cinematic.elevationDegrees);
    expect([overview.fieldOfView, tactical.fieldOfView, cinematic.fieldOfView]).toEqual([
      46, 38, 34,
    ]);
    expect({ x: overview.target.x, z: overview.target.z }).toEqual({
      x: tactical.target.x,
      z: tactical.target.z,
    });
    expect(overview.target.y).toBeGreaterThan(tactical.target.y);
    expect(cinematic.target.y).toBeLessThan(tactical.target.y);
  });

  it("is deterministic, finite, and does not mutate subject inputs", () => {
    const before = structuredClone(subjects);
    const first = resolve("cinematic", 1.25);
    const second = resolve("cinematic", 1.25);

    expect(first).toEqual(second);
    expect(subjects).toEqual(before);
    expect(
      [
        first.position.x,
        first.position.y,
        first.position.z,
        first.target.x,
        first.target.y,
        first.target.z,
        first.distance,
        first.elevationDegrees,
      ].every(Number.isFinite),
    ).toBe(true);
    expect(
      Math.hypot(
        first.position.x - first.target.x,
        first.position.y - first.target.y,
        first.position.z - first.target.z,
      ),
    ).toBeCloseTo(first.distance, 10);
  });

  it("backs portrait views out while preserving their target and zoom limits", () => {
    const landscape = resolve("overview", 16 / 9);
    const portrait = resolve("overview", 9 / 16);

    expect(portrait.distance).toBeGreaterThan(landscape.distance * 1.4);
    expect(portrait.target).toEqual(landscape.target);
    expect(portrait.distance).toBeLessThanOrEqual(portrait.orbit.maxDistance);
    expect(normalizeCameraAspect(Number.NaN)).toBeCloseTo(16 / 9);
    expect(normalizeCameraAspect(0.1)).toBe(0.55);
    expect(normalizeCameraAspect(9)).toBe(2.4);
  });

  it("allows close unit inspection without allowing a postage-stamp battlefield", () => {
    const landscape = getBattleCameraZoomLimits(terrainSize, 16 / 9);
    const portrait = getBattleCameraZoomLimits(terrainSize, 9 / 16);

    expect(landscape.minDistance).toBeGreaterThanOrEqual(5.5);
    expect(landscape.minDistance).toBeLessThan(9);
    expect(landscape.maxDistance).toBeLessThan(460);
    expect(landscape.maxDistance).toBeLessThan(terrainSize.x * 0.75);
    expect(portrait.maxDistance).toBeGreaterThan(landscape.maxDistance);
    for (const preset of CAMERA_PRESET_IDS) {
      const resolved = resolve(preset);
      expect(resolved.distance).toBeGreaterThanOrEqual(resolved.orbit.minDistance);
      expect(resolved.distance).toBeLessThanOrEqual(resolved.orbit.maxDistance);
    }
  });

  it("builds a heading-aware close view around the selected unit", () => {
    const selectedUnit: BattleCameraSubject = {
      position: { x: 42, y: 3, z: -27 },
      heading: 0,
      height: 2.4,
      radius: 1.2,
    };
    const facingNorth = resolveBattleCameraPreset({
      preset: "selected",
      terrainSize,
      aspect: 16 / 9,
      subjects,
      selectedUnit,
    });
    const facingEast = resolveBattleCameraPreset({
      preset: "selected",
      terrainSize,
      aspect: 16 / 9,
      subjects,
      selectedUnit: { ...selectedUnit, heading: Math.PI / 2 },
    });

    expect(facingNorth.target).toEqual({ x: 42, y: 4.632, z: -27 });
    expect(facingNorth.distance).toBeLessThanOrEqual(20);
    expect(facingNorth.distance).toBeGreaterThan(facingNorth.orbit.minDistance);
    expect(facingNorth.elevationDegrees).toBeCloseTo(27.39, 1);
    expect(facingNorth.position.x - facingNorth.target.x).toBeCloseTo(
      -(facingEast.position.z - facingEast.target.z),
      10,
    );
    expect(facingNorth.position.z - facingNorth.target.z).toBeCloseTo(
      facingEast.position.x - facingEast.target.x,
      10,
    );
  });

  it("uses bounds rather than unit density to find the battle focus", () => {
    const sparse = computeBattleCameraFocus(terrainSize, [subjects[0]!, subjects[3]!]);
    const duplicateNearFirst = computeBattleCameraFocus(terrainSize, [
      subjects[0]!,
      subjects[0]!,
      subjects[0]!,
      subjects[3]!,
    ]);

    expect(duplicateNearFirst.center.x).toBe(sparse.center.x);
    expect(duplicateNearFirst.center.z).toBe(sparse.center.z);
    expect(duplicateNearFirst.radius).toBe(sparse.radius);
    expect(duplicateNearFirst.subjectCount).toBe(4);
  });

  it("clamps orbit targets to playable terrain bounds", () => {
    const bounds = getBattleCameraTargetBounds(terrainSize);
    expect(clampBattleCameraTarget({ x: -900, y: 100, z: 900 }, bounds)).toEqual({
      x: bounds.minX,
      y: bounds.maxY,
      z: bounds.maxZ,
    });
    expect(bounds.minX).toBeLessThan(0);
    expect(bounds.maxX).toBeGreaterThan(0);
    expect(bounds.minZ).toBeLessThan(0);
    expect(bounds.maxZ).toBeGreaterThan(0);

    const tinyBounds = getBattleCameraTargetBounds({ x: 0, z: Number.NaN });
    expect(tinyBounds.minX).toBeLessThan(tinyBounds.maxX);
    expect(tinyBounds.minZ).toBeLessThan(tinyBounds.maxZ);
  });
});
