import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type {
  ArmyId,
  BattleEvent,
  BattleResult,
  BattleSetupDraft,
  DeploymentRole,
  SquadDraft,
  UnitAction,
} from "../src/domain/battle";
import { actionCode, codeToAction, healthStateCode, TIMELINE_STRIDE } from "../src/domain/battle";
import { loadContentRegistry, type ContentRegistry } from "../src/domain/content";
import { normalizeBattleSetup } from "../src/simulation/normalizeSetup";
import { simulateBattle } from "../src/simulation/simulateBattle";

type CombatantConfig = {
  unitTypeId: string;
  count: number;
  loadoutId: string;
  formationId: string;
  deploymentRole: DeploymentRole;
};

type Matchup = {
  id: string;
  startingDistance: number;
  armyA: CombatantConfig;
  armyB: CombatantConfig;
};

type MutableScalarStats = {
  sum: number;
  count: number;
  max: number;
};

type ScalarStats = {
  sum: number;
  count: number;
  mean: number | null;
  max: number | null;
};

type CombatEventMetric = {
  timeSeconds: number;
  distanceM: number | null;
  weaponId: string | null;
};

type UnitScenarioMetrics = {
  unitTypeId: string;
  displayName: string;
  armyId: ArmyId;
  startingUnits: number;
  survivors: number;
  dead: number;
  wounded: number;
  routed: number;
  downed: number;
  activeActionObservations: number;
  actionCounts: Record<UnitAction, number>;
  actionSharesPct: Record<UnitAction, number>;
  firstShot: CombatEventMetric | null;
  firstMelee: CombatEventMetric | null;
  forwardTravelM: ScalarStats;
  lateralTravelM: ScalarStats;
  lateralSpreadM: ScalarStats;
  formationRadiusM: ScalarStats;
  formationCohesion: ScalarStats;
};

type ScenarioMetrics = {
  id: string;
  matchupId: string;
  terrainId: string;
  startingDistanceM: number;
  durationSeconds: number;
  resultHash: string;
  outcome: BattleResult["outcome"];
  unitTypes: UnitScenarioMetrics[];
};

type MutableUnitAggregate = {
  unitTypeId: string;
  displayName: string;
  battles: number;
  wins: number;
  losses: number;
  draws: number;
  terrainIds: Set<string>;
  startingUnits: number;
  survivors: number;
  dead: number;
  wounded: number;
  routed: number;
  downed: number;
  activeActionObservations: number;
  actionCounts: Record<UnitAction, number>;
  firstShotTimeSeconds: MutableScalarStats;
  firstShotDistanceM: MutableScalarStats;
  firstMeleeTimeSeconds: MutableScalarStats;
  firstMeleeDistanceM: MutableScalarStats;
  forwardTravelM: MutableScalarStats;
  lateralTravelM: MutableScalarStats;
  lateralSpreadM: MutableScalarStats;
  formationRadiusM: MutableScalarStats;
  formationCohesion: MutableScalarStats;
};

type UnitAggregate = Omit<
  MutableUnitAggregate,
  | "terrainIds"
  | "firstShotTimeSeconds"
  | "firstShotDistanceM"
  | "firstMeleeTimeSeconds"
  | "firstMeleeDistanceM"
  | "forwardTravelM"
  | "lateralTravelM"
  | "lateralSpreadM"
  | "formationRadiusM"
  | "formationCohesion"
> & {
  terrainIds: string[];
  winRatePct: number;
  actionSharesPct: Record<UnitAction, number>;
  firstShotTimeSeconds: ScalarStats;
  firstShotDistanceM: ScalarStats;
  firstMeleeTimeSeconds: ScalarStats;
  firstMeleeDistanceM: ScalarStats;
  forwardTravelM: ScalarStats;
  lateralTravelM: ScalarStats;
  lateralSpreadM: ScalarStats;
  formationRadiusM: ScalarStats;
  formationCohesion: ScalarStats;
};

type AuditPayload = {
  schemaVersion: 1;
  simulationVersion: string;
  contentVersion: string;
  contentHash: string;
  actionNames: UnitAction[];
  coverage: {
    scenarioCount: number;
    unitTypeIds: string[];
    terrainIds: string[];
    battlesPerUnitType: Record<string, number>;
    terrainsPerUnitType: Record<string, string[]>;
  };
  scenarios: ScenarioMetrics[];
  unitTypes: UnitAggregate[];
};

const registry = loadContentRegistry();

const ACTION_NAMES = Object.keys(actionCode) as UnitAction[];

const TERRAIN_IDS = ["open_field", "forest", "urban_blocks", "rocky_hills"] as const;

const MATCHUPS: Matchup[] = [
  {
    id: "formation-versus-shock",
    startingDistance: 70,
    armyA: {
      unitTypeId: "roman_legionary",
      count: 16,
      loadoutId: "roman_standard",
      formationId: "shield_wall",
      deploymentRole: "front",
    },
    armyB: {
      unitTypeId: "medieval_knight",
      count: 12,
      loadoutId: "knight_sword",
      formationId: "line",
      deploymentRole: "front",
    },
  },
  {
    id: "skirmish-versus-pack",
    startingDistance: 80,
    armyA: {
      unitTypeId: "samurai",
      count: 12,
      loadoutId: "samurai_bow",
      formationId: "skirmish_spread",
      deploymentRole: "flank",
    },
    armyB: {
      unitTypeId: "wolf",
      count: 16,
      loadoutId: "wolf_natural",
      formationId: "pack_spread",
      deploymentRole: "flank",
    },
  },
  {
    id: "modern-fire-and-maneuver",
    startingDistance: 130,
    armyA: {
      unitTypeId: "us_army_infantry",
      count: 12,
      loadoutId: "army_rifleman_standard",
      formationId: "bounding_advance",
      deploymentRole: "support",
    },
    armyB: {
      unitTypeId: "us_marine",
      count: 12,
      loadoutId: "marine_rifleman_standard",
      formationId: "assault_line",
      deploymentRole: "front",
    },
  },
  {
    id: "elite-versus-machine",
    startingDistance: 120,
    armyA: {
      unitTypeId: "special_operations_soldier",
      count: 8,
      loadoutId: "sof_standard",
      formationId: "stealth_approach",
      deploymentRole: "flank",
    },
    armyB: {
      unitTypeId: "combat_android",
      count: 8,
      loadoutId: "android_standard",
      formationId: "suppression_spread",
      deploymentRole: "support",
    },
  },
  {
    id: "large-animal-contact",
    startingDistance: 65,
    armyA: {
      unitTypeId: "grizzly_bear",
      count: 4,
      loadoutId: "bear_natural",
      formationId: "scattered_charge",
      deploymentRole: "front",
    },
    armyB: {
      unitTypeId: "african_elephant",
      count: 3,
      loadoutId: "elephant_natural",
      formationId: "loose_herd",
      deploymentRole: "front",
    },
  },
  {
    id: "fictional-ranged-duel",
    startingDistance: 140,
    armyA: {
      unitTypeId: "dark_space_warlord",
      count: 2,
      loadoutId: "warlord_standard",
      formationId: "defensive_stance",
      deploymentRole: "front",
    },
    armyB: {
      unitTypeId: "powered_armor_champion",
      count: 2,
      loadoutId: "powered_armor_standard",
      formationId: "rear_support",
      deploymentRole: "support",
    },
  },
];

const emptyActionCounts = (): Record<UnitAction, number> =>
  Object.fromEntries(ACTION_NAMES.map((action) => [action, 0])) as Record<UnitAction, number>;

const actionShares = (
  counts: Record<UnitAction, number>,
  total: number,
): Record<UnitAction, number> =>
  Object.fromEntries(
    ACTION_NAMES.map((action) => [action, total > 0 ? (counts[action] / total) * 100 : 0]),
  ) as Record<UnitAction, number>;

const emptyScalarStats = (): MutableScalarStats => ({ sum: 0, count: 0, max: -Infinity });

const addScalar = (stats: MutableScalarStats, value: number): void => {
  if (!Number.isFinite(value)) {
    throw new Error(`Audit observed a non-finite scalar: ${value}`);
  }
  stats.sum += value;
  stats.count += 1;
  stats.max = Math.max(stats.max, value);
};

const mergeScalar = (target: MutableScalarStats, source: ScalarStats): void => {
  target.sum += source.sum;
  target.count += source.count;
  if (source.max !== null) {
    target.max = Math.max(target.max, source.max);
  }
};

const finalizeScalar = (stats: MutableScalarStats): ScalarStats => ({
  sum: stats.sum,
  count: stats.count,
  mean: stats.count > 0 ? stats.sum / stats.count : null,
  max: stats.count > 0 ? stats.max : null,
});

const makeSquad = (
  config: CombatantConfig,
  armyId: ArmyId,
  content: ContentRegistry,
): SquadDraft => {
  const loadout = content.loadoutMap.get(config.loadoutId);
  if (!loadout) {
    throw new Error(`Audit matchup references unknown loadout '${config.loadoutId}'`);
  }
  return {
    id: `${armyId}-${config.unitTypeId}`,
    unitTypeId: config.unitTypeId,
    count: config.count,
    loadoutId: config.loadoutId,
    formationId: config.formationId,
    deploymentRole: config.deploymentRole,
    toggles: { ...loadout.toggles },
  };
};

const makeDraft = (matchup: Matchup, terrainId: string): BattleSetupDraft => ({
  seed: `tactics-audit-v1:${matchup.id}:${terrainId}`,
  terrainId,
  startingDistance: matchup.startingDistance,
  armyA: { squads: [makeSquad(matchup.armyA, "A", registry)] },
  armyB: { squads: [makeSquad(matchup.armyB, "B", registry)] },
});

const nearestSampleIndex = (result: BattleResult, time: number): number => {
  const samples = result.timeline.samples;
  if (samples.length <= 1) {
    return 0;
  }
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle]!.time < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const after = low;
  const before = Math.max(0, after - 1);
  return Math.abs(samples[after]!.time - time) < Math.abs(samples[before]!.time - time)
    ? after
    : before;
};

const eventDistance = (
  result: BattleResult,
  event: BattleEvent,
  unitIndexById: Map<string, number>,
): number | null => {
  if (!event.actorUnitId || !event.targetUnitId) {
    return null;
  }
  const actorIndex = unitIndexById.get(event.actorUnitId);
  const targetIndex = unitIndexById.get(event.targetUnitId);
  if (actorIndex === undefined || targetIndex === undefined) {
    return null;
  }
  const sample = result.timeline.samples[nearestSampleIndex(result, event.time)];
  if (!sample) {
    return null;
  }
  const actorOffset = actorIndex * TIMELINE_STRIDE;
  const targetOffset = targetIndex * TIMELINE_STRIDE;
  const dx = sample.unitState[actorOffset]! - sample.unitState[targetOffset]!;
  const dy = sample.unitState[actorOffset + 1]! - sample.unitState[targetOffset + 1]!;
  const dz = sample.unitState[actorOffset + 2]! - sample.unitState[targetOffset + 2]!;
  return Math.hypot(dx, dy, dz);
};

const firstCombatEvent = (
  result: BattleResult,
  unitTypeId: string,
  eventTypes: Set<BattleEvent["type"]>,
  unitTypeById: Map<string, string>,
  unitIndexById: Map<string, number>,
): CombatEventMetric | null => {
  const event = result.timeline.events.find(
    (candidate) =>
      eventTypes.has(candidate.type) &&
      candidate.actorUnitId !== undefined &&
      unitTypeById.get(candidate.actorUnitId) === unitTypeId,
  );
  if (!event) {
    return null;
  }
  return {
    timeSeconds: event.time,
    distanceM: eventDistance(result, event, unitIndexById),
    weaponId: event.weaponId ?? null,
  };
};

type MutableScenarioUnit = {
  activeActionObservations: number;
  actionCounts: Record<UnitAction, number>;
  forwardTravelM: MutableScalarStats;
  lateralTravelM: MutableScalarStats;
  lateralSpreadM: MutableScalarStats;
  formationRadiusM: MutableScalarStats;
  formationCohesion: MutableScalarStats;
};

type ActivePosition = {
  unitTypeId: string;
  squadId: string;
  x: number;
  z: number;
};

const analyzeScenario = (
  matchup: Matchup,
  terrainId: string,
  result: BattleResult,
): ScenarioMetrics => {
  const unitTypeIds = [matchup.armyA.unitTypeId, matchup.armyB.unitTypeId];
  const mutableByType = new Map<string, MutableScenarioUnit>(
    unitTypeIds.map((unitTypeId) => [
      unitTypeId,
      {
        activeActionObservations: 0,
        actionCounts: emptyActionCounts(),
        forwardTravelM: emptyScalarStats(),
        lateralTravelM: emptyScalarStats(),
        lateralSpreadM: emptyScalarStats(),
        formationRadiusM: emptyScalarStats(),
        formationCohesion: emptyScalarStats(),
      },
    ]),
  );
  const initialX = result.timeline.unitMeta.map(
    (_meta, unitIndex) => result.timeline.samples[0]!.unitState[unitIndex * TIMELINE_STRIDE]!,
  );
  const initialZ = result.timeline.unitMeta.map(
    (_meta, unitIndex) => result.timeline.samples[0]!.unitState[unitIndex * TIMELINE_STRIDE + 2]!,
  );

  for (const sample of result.timeline.samples) {
    const positionsBySquad = new Map<string, ActivePosition[]>();
    result.timeline.unitMeta.forEach((meta, unitIndex) => {
      const offset = unitIndex * TIMELINE_STRIDE;
      const healthCode = Math.round(sample.unitState[offset + 6]!);
      if (healthCode >= healthStateCode.downed) {
        return;
      }
      const metrics = mutableByType.get(meta.unitTypeId);
      if (!metrics) {
        throw new Error(`Unexpected unit type '${meta.unitTypeId}' in tactics audit`);
      }
      const decodedAction = codeToAction[Math.round(sample.unitState[offset + 8]!)];
      if (!decodedAction) {
        throw new Error(`Unknown action code '${sample.unitState[offset + 8]}' in tactics audit`);
      }
      metrics.activeActionObservations += 1;
      metrics.actionCounts[decodedAction] += 1;
      const x = sample.unitState[offset]!;
      const z = sample.unitState[offset + 2]!;
      addScalar(metrics.forwardTravelM, Math.abs(x - initialX[unitIndex]!));
      addScalar(metrics.lateralTravelM, Math.abs(z - initialZ[unitIndex]!));
      addScalar(metrics.formationCohesion, sample.unitState[offset + 9]!);

      const key = `${meta.unitTypeId}\u0000${meta.squadId}`;
      const positions = positionsBySquad.get(key) ?? [];
      positions.push({ unitTypeId: meta.unitTypeId, squadId: meta.squadId, x, z });
      positionsBySquad.set(key, positions);
    });

    for (const positions of positionsBySquad.values()) {
      const metrics = mutableByType.get(positions[0]!.unitTypeId)!;
      const centroidX = positions.reduce((sum, position) => sum + position.x, 0) / positions.length;
      const centroidZ = positions.reduce((sum, position) => sum + position.z, 0) / positions.length;
      const lateralVariance =
        positions.reduce((sum, position) => sum + (position.z - centroidZ) ** 2, 0) /
        positions.length;
      const radialMeanSquare =
        positions.reduce(
          (sum, position) => sum + (position.x - centroidX) ** 2 + (position.z - centroidZ) ** 2,
          0,
        ) / positions.length;
      addScalar(metrics.lateralSpreadM, Math.sqrt(lateralVariance));
      addScalar(metrics.formationRadiusM, Math.sqrt(radialMeanSquare));
    }
  }

  const unitTypeById = new Map(result.timeline.unitMeta.map((meta) => [meta.id, meta.unitTypeId]));
  const unitIndexById = new Map(result.timeline.unitIds.map((id, index) => [id, index]));
  const unitTypes = (["A", "B"] as const).map((armyId): UnitScenarioMetrics => {
    const config = armyId === "A" ? matchup.armyA : matchup.armyB;
    const metrics = mutableByType.get(config.unitTypeId)!;
    const report = result.report.armies[armyId];
    return {
      unitTypeId: config.unitTypeId,
      displayName: registry.unitMap.get(config.unitTypeId)!.displayName,
      armyId,
      startingUnits: report.startingUnits,
      survivors: report.survivors,
      dead: report.dead,
      wounded: report.wounded,
      routed: report.routed,
      downed: report.downed,
      activeActionObservations: metrics.activeActionObservations,
      actionCounts: metrics.actionCounts,
      actionSharesPct: actionShares(metrics.actionCounts, metrics.activeActionObservations),
      firstShot: firstCombatEvent(
        result,
        config.unitTypeId,
        new Set(["shot_fired", "explosion"]),
        unitTypeById,
        unitIndexById,
      ),
      firstMelee: firstCombatEvent(
        result,
        config.unitTypeId,
        new Set(["melee_attack"]),
        unitTypeById,
        unitIndexById,
      ),
      forwardTravelM: finalizeScalar(metrics.forwardTravelM),
      lateralTravelM: finalizeScalar(metrics.lateralTravelM),
      lateralSpreadM: finalizeScalar(metrics.lateralSpreadM),
      formationRadiusM: finalizeScalar(metrics.formationRadiusM),
      formationCohesion: finalizeScalar(metrics.formationCohesion),
    };
  });

  return {
    id: `${matchup.id}:${terrainId}`,
    matchupId: matchup.id,
    terrainId,
    startingDistanceM: matchup.startingDistance,
    durationSeconds: result.timeline.duration,
    resultHash: result.resultHash,
    outcome: result.outcome,
    unitTypes,
  };
};

const emptyUnitAggregate = (unitTypeId: string): MutableUnitAggregate => ({
  unitTypeId,
  displayName: registry.unitMap.get(unitTypeId)!.displayName,
  battles: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  terrainIds: new Set(),
  startingUnits: 0,
  survivors: 0,
  dead: 0,
  wounded: 0,
  routed: 0,
  downed: 0,
  activeActionObservations: 0,
  actionCounts: emptyActionCounts(),
  firstShotTimeSeconds: emptyScalarStats(),
  firstShotDistanceM: emptyScalarStats(),
  firstMeleeTimeSeconds: emptyScalarStats(),
  firstMeleeDistanceM: emptyScalarStats(),
  forwardTravelM: emptyScalarStats(),
  lateralTravelM: emptyScalarStats(),
  lateralSpreadM: emptyScalarStats(),
  formationRadiusM: emptyScalarStats(),
  formationCohesion: emptyScalarStats(),
});

const winningArmy = (outcome: BattleResult["outcome"]): ArmyId | null => {
  if (outcome.kind === "army_a_victory") {
    return "A";
  }
  if (outcome.kind === "army_b_victory") {
    return "B";
  }
  return null;
};

const aggregateUnitTypes = (scenarios: ScenarioMetrics[]): UnitAggregate[] => {
  const aggregates = new Map<string, MutableUnitAggregate>();
  for (const scenario of scenarios) {
    const winner = winningArmy(scenario.outcome);
    for (const unit of scenario.unitTypes) {
      const aggregate = aggregates.get(unit.unitTypeId) ?? emptyUnitAggregate(unit.unitTypeId);
      aggregates.set(unit.unitTypeId, aggregate);
      aggregate.battles += 1;
      aggregate.terrainIds.add(scenario.terrainId);
      if (winner === null) {
        aggregate.draws += 1;
      } else if (winner === unit.armyId) {
        aggregate.wins += 1;
      } else {
        aggregate.losses += 1;
      }
      aggregate.startingUnits += unit.startingUnits;
      aggregate.survivors += unit.survivors;
      aggregate.dead += unit.dead;
      aggregate.wounded += unit.wounded;
      aggregate.routed += unit.routed;
      aggregate.downed += unit.downed;
      aggregate.activeActionObservations += unit.activeActionObservations;
      for (const action of ACTION_NAMES) {
        aggregate.actionCounts[action] += unit.actionCounts[action];
      }
      if (unit.firstShot) {
        addScalar(aggregate.firstShotTimeSeconds, unit.firstShot.timeSeconds);
        if (unit.firstShot.distanceM !== null) {
          addScalar(aggregate.firstShotDistanceM, unit.firstShot.distanceM);
        }
      }
      if (unit.firstMelee) {
        addScalar(aggregate.firstMeleeTimeSeconds, unit.firstMelee.timeSeconds);
        if (unit.firstMelee.distanceM !== null) {
          addScalar(aggregate.firstMeleeDistanceM, unit.firstMelee.distanceM);
        }
      }
      mergeScalar(aggregate.forwardTravelM, unit.forwardTravelM);
      mergeScalar(aggregate.lateralTravelM, unit.lateralTravelM);
      mergeScalar(aggregate.lateralSpreadM, unit.lateralSpreadM);
      mergeScalar(aggregate.formationRadiusM, unit.formationRadiusM);
      mergeScalar(aggregate.formationCohesion, unit.formationCohesion);
    }
  }

  return [...aggregates.values()]
    .sort((left, right) => left.unitTypeId.localeCompare(right.unitTypeId))
    .map(
      (aggregate): UnitAggregate => ({
        ...aggregate,
        terrainIds: [...aggregate.terrainIds].sort(),
        winRatePct: aggregate.battles > 0 ? (aggregate.wins / aggregate.battles) * 100 : 0,
        actionSharesPct: actionShares(aggregate.actionCounts, aggregate.activeActionObservations),
        firstShotTimeSeconds: finalizeScalar(aggregate.firstShotTimeSeconds),
        firstShotDistanceM: finalizeScalar(aggregate.firstShotDistanceM),
        firstMeleeTimeSeconds: finalizeScalar(aggregate.firstMeleeTimeSeconds),
        firstMeleeDistanceM: finalizeScalar(aggregate.firstMeleeDistanceM),
        forwardTravelM: finalizeScalar(aggregate.forwardTravelM),
        lateralTravelM: finalizeScalar(aggregate.lateralTravelM),
        lateralSpreadM: finalizeScalar(aggregate.lateralSpreadM),
        formationRadiusM: finalizeScalar(aggregate.formationRadiusM),
        formationCohesion: finalizeScalar(aggregate.formationCohesion),
      }),
    );
};

const buildPayload = (): AuditPayload => {
  const scenarios: ScenarioMetrics[] = [];
  let simulationVersion = "";
  for (const matchup of MATCHUPS) {
    for (const terrainId of TERRAIN_IDS) {
      const result = simulateBattle(
        normalizeBattleSetup(makeDraft(matchup, terrainId), registry),
        registry,
      );
      simulationVersion = result.report.simulationVersion;
      scenarios.push(analyzeScenario(matchup, terrainId, result));
    }
  }
  const unitTypes = aggregateUnitTypes(scenarios);
  return {
    schemaVersion: 1,
    simulationVersion,
    contentVersion: registry.version,
    contentHash: registry.hash,
    actionNames: ACTION_NAMES,
    coverage: {
      scenarioCount: scenarios.length,
      unitTypeIds: unitTypes.map((unit) => unit.unitTypeId),
      terrainIds: [...TERRAIN_IDS].sort(),
      battlesPerUnitType: Object.fromEntries(
        unitTypes.map((unit) => [unit.unitTypeId, unit.battles]),
      ),
      terrainsPerUnitType: Object.fromEntries(
        unitTypes.map((unit) => [unit.unitTypeId, unit.terrainIds]),
      ),
    },
    scenarios,
    unitTypes,
  };
};

const rounded = (value: number | null, digits = 1): number | string =>
  value === null ? "-" : Number(value.toFixed(digits));

const printTables = (payload: AuditPayload): void => {
  console.log("\nTactics audit coverage");
  console.table([
    {
      scenarios: payload.coverage.scenarioCount,
      unitTypes: payload.coverage.unitTypeIds.length,
      terrains: payload.coverage.terrainIds.length,
      simulation: payload.simulationVersion,
      content: payload.contentVersion,
    },
  ]);

  console.log("\nAggregate active action shares and movement");
  console.table(
    payload.unitTypes.map((unit) => ({
      unit: unit.displayName,
      battles: unit.battles,
      W_L_D: `${unit.wins}-${unit.losses}-${unit.draws}`,
      advance_pct: rounded(unit.actionSharesPct.advancing),
      charge_pct: rounded(unit.actionSharesPct.charging),
      reposition_pct: rounded(unit.actionSharesPct.repositioning),
      fire_pct: rounded(unit.actionSharesPct.firing),
      cover_pct: rounded(unit.actionSharesPct.seeking_cover),
      wait_pct: rounded(unit.actionSharesPct.waiting),
      melee_pct: rounded(unit.actionSharesPct.melee),
      forward_travel_m: rounded(unit.forwardTravelM.mean),
      lateral_travel_m: rounded(unit.lateralTravelM.mean),
      lateral_spread_m: rounded(unit.lateralSpreadM.mean),
      formation_radius_m: rounded(unit.formationRadiusM.mean),
      cohesion: rounded(unit.formationCohesion.mean, 2),
    })),
  );

  console.log("\nFirst engagement by unit type (mean across terrains)");
  console.table(
    payload.unitTypes.map((unit) => ({
      unit: unit.displayName,
      first_shot_s: rounded(unit.firstShotTimeSeconds.mean),
      first_shot_m: rounded(unit.firstShotDistanceM.mean),
      first_melee_s: rounded(unit.firstMeleeTimeSeconds.mean),
      first_melee_m: rounded(unit.firstMeleeDistanceM.mean),
      survivors: `${unit.survivors}/${unit.startingUnits}`,
      routed: unit.routed,
    })),
  );

  console.log("\nScenario outcomes");
  console.table(
    payload.scenarios.map((scenario) => ({
      scenario: scenario.matchupId,
      terrain: scenario.terrainId,
      outcome: scenario.outcome.kind,
      duration_s: rounded(scenario.durationSeconds),
      A_survivors: `${scenario.unitTypes[0]!.survivors}/${scenario.unitTypes[0]!.startingUnits}`,
      B_survivors: `${scenario.unitTypes[1]!.survivors}/${scenario.unitTypes[1]!.startingUnits}`,
      hash: scenario.resultHash,
    })),
  );
};

const payload = buildPayload();
printTables(payload);
const compactJson = JSON.stringify(payload);
console.log(`TACTICS_AUDIT_JSON=${compactJson}`);

if (process.argv.includes("--verify")) {
  const verifierPath = fileURLToPath(new URL("./verifyTacticsAudit.py", import.meta.url));
  const verification = spawnSync("python3", [verifierPath], {
    input: compactJson,
    encoding: "utf8",
  });
  if (verification.stdout) {
    process.stdout.write(verification.stdout);
  }
  if (verification.stderr) {
    process.stderr.write(verification.stderr);
  }
  if (verification.error) {
    throw verification.error;
  }
  if (verification.status !== 0) {
    process.exitCode = verification.status ?? 1;
  }
}
