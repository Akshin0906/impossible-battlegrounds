import { describe, expect, it } from "vitest";
import type {
  BattleResult,
  BattleSetupDraft,
  TimelineSample,
  UnitAction,
} from "../../src/domain/battle";
import { codeToAction, TIMELINE_STRIDE } from "../../src/domain/battle";
import { loadContentRegistry } from "../../src/domain/content";
import { normalizeBattleSetup } from "../../src/simulation/normalizeSetup";
import { simulateBattle } from "../../src/simulation/simulateBattle";

const registry = loadContentRegistry();

type SquadDraft = BattleSetupDraft["armyA"]["squads"][number];

type PackedState = {
  x: number;
  z: number;
  healthCode: number;
  action: UnitAction;
  cohesion: number;
};

const squad = (
  id: string,
  unitTypeId: string,
  count: number,
  loadoutId: string,
  formationId: string,
  deploymentRole: SquadDraft["deploymentRole"],
  toggles: SquadDraft["toggles"],
): SquadDraft => ({
  id,
  unitTypeId,
  count,
  loadoutId,
  formationId,
  deploymentRole,
  toggles,
});

const runBattle = (
  seed: string,
  startingDistance: number,
  armyA: SquadDraft[],
  armyB: SquadDraft[],
  terrainId = "open_field",
): BattleResult => {
  const draft: BattleSetupDraft = {
    seed,
    terrainId,
    startingDistance,
    armyA: { squads: armyA },
    armyB: { squads: armyB },
  };
  return simulateBattle(normalizeBattleSetup(draft, registry), registry);
};

const unitIndices = (result: BattleResult, unitTypeId: string): number[] =>
  result.timeline.unitMeta.flatMap((meta, index) =>
    meta.unitTypeId === unitTypeId ? [index] : [],
  );

const stateAt = (sample: TimelineSample, unitIndex: number): PackedState => {
  const offset = unitIndex * TIMELINE_STRIDE;
  return {
    x: sample.unitState[offset]!,
    z: sample.unitState[offset + 2]!,
    healthCode: sample.unitState[offset + 6]!,
    action: codeToAction[sample.unitState[offset + 8]!]!,
    cohesion: sample.unitState[offset + 9]!,
  };
};

const sampleAtOrBefore = (result: BattleResult, time: number): TimelineSample =>
  [...result.timeline.samples].reverse().find((sample) => sample.time <= time) ??
  result.timeline.samples[0]!;

const actionCount = (
  result: BattleResult,
  indices: number[],
  action: UnitAction,
  until = Number.POSITIVE_INFINITY,
): number =>
  result.timeline.samples
    .filter((sample) => sample.time <= until)
    .reduce(
      (count, sample) =>
        count +
        indices.filter((index) => {
          const state = stateAt(sample, index);
          return state.healthCode < 3 && state.action === action;
        }).length,
      0,
    );

const centroid = (states: PackedState[]): { x: number; z: number } => ({
  x: states.reduce((sum, state) => sum + state.x, 0) / states.length,
  z: states.reduce((sum, state) => sum + state.z, 0) / states.length,
});

const formationRadius = (states: PackedState[]): number => {
  const center = centroid(states);
  return Math.max(...states.map((state) => Math.hypot(state.x - center.x, state.z - center.z)));
};

const statesFor = (
  sample: TimelineSample,
  indices: number[],
  onlyCombatEffective = false,
): PackedState[] =>
  indices
    .map((index) => stateAt(sample, index))
    .filter((state) => !onlyCombatEffective || state.healthCode < 3);

const maximumForwardDisplacement = (
  result: BattleResult,
  indices: number[],
  until: number,
): number => {
  const initial = result.timeline.samples[0]!;
  return Math.max(
    ...result.timeline.samples
      .filter((sample) => sample.time <= until)
      .flatMap((sample) =>
        indices.map((index) => stateAt(sample, index).x - stateAt(initial, index).x),
      ),
  );
};

const modernCases: Array<{
  label: string;
  unitTypeId: string;
  loadoutId: string;
  formationId: string;
  toggles: SquadDraft["toggles"];
}> = [
  {
    label: "Army",
    unitTypeId: "us_army_infantry",
    loadoutId: "army_rifleman_standard",
    formationId: "bounding_advance",
    toggles: { grenades: true, extraAmmo: false, armor: "medium" },
  },
  {
    label: "Marines",
    unitTypeId: "us_marine",
    loadoutId: "marine_rifleman_standard",
    formationId: "assault_line",
    toggles: { grenades: true, extraAmmo: false, armor: "medium" },
  },
  {
    label: "special operations",
    unitTypeId: "special_operations_soldier",
    loadoutId: "sof_standard",
    formationId: "stealth_approach",
    toggles: { grenades: true, extraAmmo: false, heavyArmor: false },
  },
];

describe("doctrine-specific tactical behavior", () => {
  it("keeps Roman and dismounted knight formations deliberate until a short final assault", () => {
    const result = runBattle(
      "tactics-roman-knight",
      72,
      [
        squad("roman-line", "roman_legionary", 8, "roman_standard", "shield_wall", "front", {
          shield: true,
        }),
      ],
      [
        squad("knight-line", "medieval_knight", 8, "knight_lance", "wedge", "front", {
          lanceCharge: true,
          heavierArmor: true,
        }),
      ],
    );
    const romanIndices = unitIndices(result, "roman_legionary");
    const knightIndices = unitIndices(result, "medieval_knight");
    const earlySamples = result.timeline.samples.filter((sample) => sample.time <= 4);

    for (const sample of earlySamples) {
      expect(
        statesFor(sample, [...romanIndices, ...knightIndices]).map((state) => state.action),
      ).not.toContain("charging");
    }

    const pila = result.timeline.events.filter(
      (event) =>
        event.type === "shot_fired" &&
        event.weaponId === "pilum" &&
        event.actorUnitId?.startsWith("A-") === true,
    );
    const firstRomanMelee = result.timeline.events.find(
      (event) => event.type === "melee_attack" && event.actorUnitId?.startsWith("A-") === true,
    );

    expect(pila.length).toBeGreaterThanOrEqual(6);
    expect(pila.at(-1)!.time - pila[0]!.time).toBeLessThanOrEqual(1.2);
    expect(firstRomanMelee).toBeDefined();
    expect(pila.at(-1)!.time).toBeLessThanOrEqual(firstRomanMelee!.time);

    const initialRomans = statesFor(result.timeline.samples[0]!, romanIndices);
    const preContactRomans = statesFor(
      sampleAtOrBefore(result, Math.max(0, firstRomanMelee!.time - result.timeline.sampleInterval)),
      romanIndices,
      true,
    );
    expect(formationRadius(preContactRomans)).toBeLessThanOrEqual(
      formationRadius(initialRomans) + 3.5,
    );
    expect(Math.min(...preContactRomans.map((state) => state.cohesion))).toBeGreaterThanOrEqual(75);
  });

  it("lets bow samurai skirmish at standoff while katana and yari formations close", () => {
    const enemy = () => [squad("wolf-pack", "wolf", 8, "wolf_natural", "pack_spread", "front", {})];
    const samurai = (loadoutId: string, formationId: string, toggles: SquadDraft["toggles"]) => [
      squad("samurai", "samurai", 6, loadoutId, formationId, "front", toggles),
    ];
    const bow = runBattle(
      "tactics-samurai-bow",
      90,
      samurai("samurai_bow", "skirmish_spread", { bow: true, spear: false }),
      enemy(),
    );
    const katana = runBattle(
      "tactics-samurai-katana",
      90,
      samurai("samurai_katana", "loose_line", { bow: false, spear: false }),
      enemy(),
    );
    const yari = runBattle(
      "tactics-samurai-yari",
      90,
      samurai("samurai_spear", "loose_line", { bow: false, spear: true }),
      enemy(),
    );
    const bowIndices = unitIndices(bow, "samurai");
    const katanaIndices = unitIndices(katana, "samurai");
    const yariIndices = unitIndices(yari, "samurai");

    expect(actionCount(bow, bowIndices, "repositioning", 32)).toBeGreaterThanOrEqual(6);
    expect(
      bow.timeline.events.filter(
        (event) => event.type === "shot_fired" && event.weaponId === "yumi_bow" && event.time <= 32,
      ).length,
    ).toBeGreaterThanOrEqual(6);

    const bowAdvance = maximumForwardDisplacement(bow, bowIndices, 20);
    expect(maximumForwardDisplacement(katana, katanaIndices, 20)).toBeGreaterThan(bowAdvance + 8);
    expect(maximumForwardDisplacement(yari, yariIndices, 20)).toBeGreaterThan(bowAdvance + 8);
  });

  it.each(modernCases)(
    "gives $label a support element while only part of the squad bounds",
    (profile) => {
      const result = runBattle(
        `tactics-modern-${profile.unitTypeId}`,
        150,
        [
          squad(
            "modern-team",
            profile.unitTypeId,
            8,
            profile.loadoutId,
            profile.formationId,
            "support",
            profile.toggles,
          ),
        ],
        [
          squad(
            "elephant-herd",
            "african_elephant",
            3,
            "elephant_natural",
            "loose_herd",
            "front",
            {},
          ),
        ],
      );
      const indices = unitIndices(result, profile.unitTypeId);
      const maneuverSamples = result.timeline.samples.filter((sample) => {
        const aliveStates = statesFor(sample, indices, true);
        const repositioning = aliveStates.filter(
          (state) => state.action === "repositioning",
        ).length;
        return repositioning > 0 && repositioning < aliveStates.length;
      });

      expect(maneuverSamples.length).toBeGreaterThanOrEqual(2);
      expect(
        maneuverSamples.some((sample) =>
          result.timeline.events.some(
            (event) => event.type === "shot_fired" && Math.abs(event.time - sample.time) <= 0.4,
          ),
        ),
      ).toBe(true);
      expect(
        result.timeline.events.some(
          (event) => event.type === "formation_break" && event.armyId === "A",
        ),
      ).toBe(false);
    },
  );

  it("fans a wolf pack around the enemy approach instead of following one bearing", () => {
    const result = runBattle(
      "tactics-wolf-encirclement",
      84,
      [squad("wolf-pack", "wolf", 10, "wolf_natural", "pack_spread", "front", {})],
      [
        squad("roman-line", "roman_legionary", 8, "roman_standard", "shield_wall", "front", {
          shield: true,
        }),
      ],
    );
    const wolfIndices = unitIndices(result, "wolf");
    const initial = result.timeline.samples[0]!;
    const flankSample = sampleAtOrBefore(result, 4.8);
    const lateralMoves = wolfIndices.map(
      (index) => stateAt(flankSample, index).z - stateAt(initial, index).z,
    );

    expect(actionCount(result, wolfIndices, "repositioning", 8)).toBeGreaterThan(0);
    expect(
      lateralMoves.filter((distance) => Math.abs(distance) >= 3).length,
    ).toBeGreaterThanOrEqual(6);
    expect(lateralMoves.some((distance) => distance >= 3)).toBe(true);
    expect(lateralMoves.some((distance) => distance <= -3)).toBe(true);
  });

  it.each([
    {
      label: "bears",
      unitTypeId: "grizzly_bear",
      loadoutId: "bear_natural",
      formationId: "scattered_charge",
      count: 4,
    },
    {
      label: "elephants",
      unitTypeId: "african_elephant",
      loadoutId: "elephant_natural",
      formationId: "loose_herd",
      count: 4,
    },
  ])("keeps distant $label defensive instead of coordinating a spawn charge", (animal) => {
    const result = runBattle(
      `tactics-defensive-${animal.unitTypeId}`,
      120,
      [
        squad(
          "animals",
          animal.unitTypeId,
          animal.count,
          animal.loadoutId,
          animal.formationId,
          "front",
          {},
        ),
      ],
      [
        squad("roman-line", "roman_legionary", 4, "roman_standard", "shield_wall", "front", {
          shield: true,
        }),
      ],
    );
    const indices = unitIndices(result, animal.unitTypeId);
    const earlySamples = result.timeline.samples.filter((sample) => sample.time <= 6);

    expect(actionCount(result, indices, "charging", 6)).toBe(0);
    expect(maximumForwardDisplacement(result, indices, 6)).toBeLessThanOrEqual(2.5);
    expect(
      earlySamples.some((sample) =>
        statesFor(sample, indices, true).some((state) => state.action === "waiting"),
      ),
    ).toBe(true);

    if (animal.unitTypeId === "african_elephant") {
      const initialRadius = formationRadius(statesFor(result.timeline.samples[0]!, indices));
      for (const sample of earlySamples) {
        expect(formationRadius(statesFor(sample, indices, true))).toBeLessThanOrEqual(
          initialRadius + 2,
        );
      }
    }
  });

  it.each([
    {
      label: "bear",
      unitTypeId: "grizzly_bear",
      loadoutId: "bear_natural",
      formationId: "scattered_charge",
    },
    {
      label: "elephant",
      unitTypeId: "african_elephant",
      loadoutId: "elephant_natural",
      formationId: "loose_herd",
    },
  ])("makes a $label flee distant fire but countercharge a nearby threat", (animal) => {
    const rifleTeam = () => [
      squad(
        "rifle-team",
        "us_army_infantry",
        1,
        "army_rifleman_no_grenades",
        "defensive_line",
        "support",
        { grenades: false, extraAmmo: false, armor: "medium" },
      ),
    ];
    const animalSquad = () => [
      squad("animal", animal.unitTypeId, 1, animal.loadoutId, animal.formationId, "front", {}),
    ];
    const distant = runBattle(`diag-${animal.unitTypeId}-120`, 120, rifleTeam(), animalSquad());
    const nearby = runBattle(`diag-${animal.unitTypeId}-25`, 25, rifleTeam(), animalSquad());
    const distantIndices = unitIndices(distant, animal.unitTypeId);
    const nearbyIndices = unitIndices(nearby, animal.unitTypeId);

    expect(
      distant.timeline.events.some(
        (event) => event.type === "shot_fired" && event.actorUnitId?.startsWith("A-") === true,
      ),
    ).toBe(true);
    expect(actionCount(distant, distantIndices, "repositioning", 8)).toBeGreaterThan(0);
    expect(actionCount(distant, distantIndices, "charging", 8)).toBe(0);
    expect(actionCount(nearby, nearbyIndices, "charging", 8)).toBeGreaterThan(0);
  });

  it("keeps powered armor at weapons-platform range", () => {
    const result = runBattle(
      "tactics-powered-range",
      130,
      [
        squad(
          "powered-team",
          "powered_armor_champion",
          2,
          "powered_armor_standard",
          "rear_support",
          "support",
          { moreMissiles: false, moreArmor: false, moreMobility: false },
        ),
      ],
      [
        squad("roman-line", "roman_legionary", 12, "roman_standard", "shield_wall", "front", {
          shield: true,
        }),
      ],
    );
    const poweredIndices = unitIndices(result, "powered_armor_champion");

    expect(actionCount(result, poweredIndices, "repositioning", 24)).toBeGreaterThan(0);
    expect(maximumForwardDisplacement(result, poweredIndices, 24)).toBeLessThanOrEqual(3);
    expect(actionCount(result, poweredIndices, "melee", 24)).toBe(0);
  });

  it("uses the warlord's telekinetic attack before committing its blade", () => {
    const result = runBattle(
      "tactics-warlord-sequence",
      58,
      [
        squad("warlord", "dark_space_warlord", 1, "warlord_standard", "solo_advance", "front", {
          strongerFearAura: false,
          higherDeflection: false,
          slowerHeavier: false,
        }),
      ],
      [
        squad("roman-line", "roman_legionary", 6, "roman_standard", "shield_wall", "front", {
          shield: true,
        }),
      ],
    );
    const telekineticAttack = result.timeline.events.find(
      (event) =>
        event.type === "shot_fired" &&
        event.weaponId === "telekinetic_throw" &&
        event.actorUnitId?.startsWith("A-") === true,
    );
    const bladeAttack = result.timeline.events.find(
      (event) =>
        event.type === "melee_attack" &&
        event.weaponId === "energy_blade" &&
        event.actorUnitId?.startsWith("A-") === true,
    );

    expect(telekineticAttack).toBeDefined();
    expect(bladeAttack).toBeDefined();
    expect(telekineticAttack!.time).toBeLessThan(bladeAttack!.time);
  });

  it("never routes no-morale combat androids", () => {
    const result = runBattle(
      "tactics-android-morale",
      48,
      [
        squad("android-line", "combat_android", 6, "android_standard", "machine_line", "support", {
          heavyWeapon: false,
          heavyArmor: false,
          fasterMobility: false,
        }),
      ],
      [squad("bear-group", "grizzly_bear", 8, "bear_natural", "direct_charge", "front", {})],
    );
    const androidIndices = unitIndices(result, "combat_android");
    const androidIds = new Set(androidIndices.map((index) => result.timeline.unitIds[index]!));

    expect(actionCount(result, androidIndices, "routing")).toBe(0);
    expect(
      result.timeline.events.filter(
        (event) => event.type === "rout" && event.actorUnitId && androidIds.has(event.actorUnitId),
      ),
    ).toEqual([]);
    expect(
      result.finalUnits
        .filter((unit) => unit.unitTypeId === "combat_android")
        .some((unit) => unit.moraleState === "routing"),
    ).toBe(false);
  });
});
