import { describe, expect, it } from "vitest";
import {
  actionCode,
  healthStateCode,
  moraleStateCode,
  type BattleResult,
  type BattleTimeline,
  type HealthState,
  type MoraleState,
  type UnitAction,
} from "../../src/domain/battle";
import { unitStateAt } from "../../src/render/timelinePlayer";

type PackedState = {
  x: number;
  rotationY: number;
  health: number;
  morale: number;
  healthState: HealthState;
  moraleState: MoraleState;
  currentAction: UnitAction;
  formationCohesion: number;
};

const packState = (state: PackedState): number[] => [
  state.x,
  0,
  0,
  state.rotationY,
  state.health,
  state.morale,
  healthStateCode[state.healthState],
  moraleStateCode[state.moraleState],
  actionCode[state.currentAction],
  state.formationCohesion,
];

const makeResult = (): BattleResult => {
  const timeline: BattleTimeline = {
    sampleInterval: 1,
    unitIds: ["unit-a"],
    unitMeta: [
      {
        id: "unit-a",
        armyId: "A",
        squadId: "squad-a",
        unitTypeId: "test-unit",
        formationId: "test-formation",
        loadoutId: "test-loadout",
      },
    ],
    samples: [
      {
        time: 0,
        unitState: packState({
          x: 0,
          rotationY: 0,
          health: 100,
          morale: 80,
          healthState: "healthy",
          moraleState: "steady",
          currentAction: "waiting",
          formationCohesion: 1,
        }),
      },
      {
        time: 1,
        unitState: packState({
          x: 8,
          rotationY: 1,
          health: 60,
          morale: 40,
          healthState: "wounded",
          moraleState: "shaken",
          currentAction: "firing",
          formationCohesion: 0.5,
        }),
      },
      {
        time: 2,
        unitState: packState({
          x: 20,
          rotationY: 2,
          health: 0,
          morale: 10,
          healthState: "dead",
          moraleState: "routing",
          currentAction: "dead",
          formationCohesion: 0,
        }),
      },
    ],
    events: [],
    duration: 2,
  };

  return { timeline } as BattleResult;
};

describe("timeline playback interpolation", () => {
  it("holds discrete state from the current sample until the next boundary", () => {
    const state = unitStateAt(makeResult(), "unit-a", 0.999);

    expect(state).toMatchObject({
      healthState: "healthy",
      moraleState: "steady",
      currentAction: "waiting",
    });
    expect(state?.position.x).toBeCloseTo(7.992);
    expect(state?.health).toBeCloseTo(60.04);
    expect(state?.morale).toBeCloseTo(40.04);
    expect(state?.formationCohesion).toBeCloseTo(0.5005);
  });

  it("adopts the new discrete and numeric state at the exact sample boundary", () => {
    const state = unitStateAt(makeResult(), "unit-a", 1);

    expect(state).toMatchObject({
      position: { x: 8, y: 0, z: 0 },
      rotationY: 1,
      health: 60,
      morale: 40,
      healthState: "wounded",
      moraleState: "shaken",
      currentAction: "firing",
      formationCohesion: 0.5,
    });
  });

  it("interpolates numeric values while retaining the current discrete state", () => {
    const state = unitStateAt(makeResult(), "unit-a", 1.5);

    expect(state).toMatchObject({
      position: { x: 14, y: 0, z: 0 },
      rotationY: 1.5,
      health: 30,
      morale: 25,
      healthState: "wounded",
      moraleState: "shaken",
      currentAction: "firing",
      formationCohesion: 0.25,
    });
  });

  it("restores earlier discrete state when scrubbing backward", () => {
    const result = makeResult();

    expect(unitStateAt(result, "unit-a", 1.5)?.currentAction).toBe("firing");
    expect(unitStateAt(result, "unit-a", 0.5)).toMatchObject({
      position: { x: 4, y: 0, z: 0 },
      health: 80,
      morale: 60,
      healthState: "healthy",
      moraleState: "steady",
      currentAction: "waiting",
      formationCohesion: 0.75,
    });
  });
});
