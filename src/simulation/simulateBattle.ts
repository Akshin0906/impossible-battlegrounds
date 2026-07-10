import type {
  AiProfileDefinition,
  ArmyId,
  BattleEvent,
  BattleOutcome,
  BattleReport,
  BattleResult,
  BattleTimeline,
  BleedingState,
  CasualtySummary,
  CoverNode,
  DamageCause,
  FormationDefinition,
  HealthState,
  LoadoutDefinition,
  NormalizedBattleSetup,
  NormalizedSquad,
  RuntimeTerrain,
  UnitAction,
  UnitDefinition,
  UnitFinalState,
  Vec3,
  WeaponDefinition,
  WoundLocation,
  WoundState,
} from "../domain/battle";
import { actionCode, healthStateCode, moraleStateCode } from "../domain/battle";
import type { ContentRegistry } from "../domain/content";
import { DAMAGE_CAUSE_LABEL } from "../domain/report";
import {
  clamp,
  distance2,
  distanceSq2,
  headingTo,
  percent,
  quantize,
  quantizeVec3,
} from "./deterministicMath";
import { hashObject } from "./resultHash";
import { createRngStreams, type DeterministicRng } from "./rng";
import {
  generateRuntimeTerrain,
  hasLineOfSight,
  isMovementBlockedAt,
  movementBlockersBetween,
  nearestCover,
  obstacleAabb,
  terrainHeightAt,
} from "./terrain";

const TICK_SECONDS = 0.2;
const SAMPLE_INTERVAL = 0.4;
const SAMPLE_TICKS = 2;
const MAX_TICKS = 6000;
const NO_PROGRESS_CHECK_TICKS = 50;
const NO_PROGRESS_CHECK_LIMIT = 8;
const NO_TACTICAL_PROGRESS_CHECK_LIMIT = 8;
const NO_MEANINGFUL_PROGRESS_TICKS = NO_PROGRESS_CHECK_TICKS * NO_PROGRESS_CHECK_LIMIT;
const NO_TACTICAL_PROGRESS_TICKS = NO_PROGRESS_CHECK_TICKS * NO_TACTICAL_PROGRESS_CHECK_LIMIT;
const keyFactorNumberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

const formatKeyFactorNumber = (value: number): string => keyFactorNumberFormatter.format(value);

type WeaponRuntime = {
  weapon: WeaponDefinition;
  ammoRemaining: number;
  magazineRemaining: number;
  reloadUntil: number;
  cooldownUntil: number;
  shotsFired: number;
  hits: number;
  reloads: number;
  explosivesUsed: number;
  friendlyCasualties: number;
  ammoLowEmitted: boolean;
};

type SimUnit = UnitFinalState & {
  definition: UnitDefinition;
  loadout: LoadoutDefinition;
  formation: FormationDefinition;
  aiProfile: AiProfileDefinition;
  weaponRuntimes: WeaponRuntime[];
  coverQuality: number;
  desiredCoverNodeId?: string;
  lastDamageTime: number;
  actionLockUntil: number;
  deflectionBoost: number;
  fearBoost: number;
  speedBoost: number;
  armorBoost: number;
  initialHealth: number;
  squadInitialCount: number;
  rampageAlerted: boolean;
  squadOrdinal: number;
  formationSlot: { depth: number; lateral: number };
  formationHandedness: -1 | 1;
  maneuverTeam: 0 | 1;
};

type TacticalPhase =
  | "holding"
  | "advancing"
  | "bounding"
  | "flanking"
  | "encircling"
  | "withdrawing"
  | "regrouping"
  | "charging"
  | "engaging";

type SquadRuntime = {
  id: string;
  armyId: ArmyId;
  chunkIndex: number;
  unitTypeId: string;
  formationId: string;
  initialCount: number;
  formationBroken: boolean;
  definition: UnitDefinition;
  formation: FormationDefinition;
  aiProfile: AiProfileDefinition;
  memberIndexes: number[];
  anchor: Vec3;
  facingPoint: Vec3;
  phase: TacticalPhase;
  objectiveSquadId?: string;
  flankSide: -1 | 1;
  activeManeuverTeam: 0 | 1;
  lastBoundTick: number;
  committedCharge: boolean;
};

type SquadSnapshot = {
  id: string;
  armyId: ArmyId;
  centroid: Vec3;
  effectiveMemberIndexes: number[];
  casualtyRatio: number;
  averageSuppression: number;
  averageSlotError: number;
  hasRanged: boolean;
  rangedEffectiveRange: number;
  underAttack: boolean;
};

type TacticalDirective = {
  destination?: Vec3;
  moveFirst: boolean;
  mayFire: boolean;
  speedModifier: number;
  action: "advancing" | "repositioning" | "charging" | "waiting";
};

type CoverReservations = {
  nodeById: ReadonlyMap<string, CoverNode>;
  nodeOwners: Map<string, string>;
  groupCounts: Map<string, number>;
};

type AmmoMetric = {
  armyId: ArmyId;
  weaponId: string;
  shotsFired: number;
  hits: number;
  reloads: number;
  explosivesUsed: number;
  friendlyCasualties: number;
};

type SimulationMetrics = {
  firstMeleeContactTime?: number;
  casualtiesBeforeMelee: number;
  effectiveRangeTicks: Record<ArmyId, number>;
  coverFireTicks: Record<ArmyId, number>;
  effectiveRangeSum: Record<ArmyId, number>;
  effectiveRangeSamples: Record<ArmyId, number>;
  formationBreaks: number;
  fearEvents: number;
  suppressionApplied: Record<ArmyId, number>;
  preventedDamage: Record<ArmyId, number>;
  damageByCause: Record<DamageCause, number>;
  ammo: Map<string, AmmoMetric>;
  firstRout?: { squadId: string; time: number };
  routAlertEmitted: Partial<Record<ArmyId, boolean>>;
  armyCollapse: Partial<Record<ArmyId, { armyId: ArmyId; time: number }>>;
  armyAttrition: Record<ArmyId, number>;
};

type RngStreams = ReturnType<typeof createRngStreams>;

const oppositeArmy = (armyId: ArmyId): ArmyId => (armyId === "A" ? "B" : "A");

const emptyCasualtySummary = (): CasualtySummary => ({
  rifle_fire: 0,
  melee: 0,
  explosion: 0,
  trampling: 0,
  energy_weapon: 0,
  telekinetic_attack: 0,
  bleed_out: 0,
  rout_combat_ineffective: 0,
});

const createMetrics = (): SimulationMetrics => ({
  casualtiesBeforeMelee: 0,
  effectiveRangeTicks: { A: 0, B: 0 },
  coverFireTicks: { A: 0, B: 0 },
  effectiveRangeSum: { A: 0, B: 0 },
  effectiveRangeSamples: { A: 0, B: 0 },
  formationBreaks: 0,
  fearEvents: 0,
  suppressionApplied: { A: 0, B: 0 },
  preventedDamage: { A: 0, B: 0 },
  damageByCause: emptyCasualtySummary(),
  ammo: new Map(),
  routAlertEmitted: {},
  armyCollapse: {},
  armyAttrition: { A: 0, B: 0 },
});

const metricKey = (armyId: ArmyId, weaponId: string): string => `${armyId}:${weaponId}`;

const getAmmoMetric = (
  metrics: SimulationMetrics,
  armyId: ArmyId,
  weaponId: string,
): AmmoMetric => {
  const key = metricKey(armyId, weaponId);
  const existing = metrics.ammo.get(key);
  if (existing) {
    return existing;
  }
  const created: AmmoMetric = {
    armyId,
    weaponId,
    shotsFired: 0,
    hits: 0,
    reloads: 0,
    explosivesUsed: 0,
    friendlyCasualties: 0,
  };
  metrics.ammo.set(key, created);
  return created;
};

const isAlive = (unit: SimUnit): boolean => unit.healthState !== "dead";

const isCombatEffective = (unit: SimUnit): boolean =>
  unit.healthState !== "dead" && unit.healthState !== "downed";

const isRoutedSurvivor = (unit: { moraleState: string; healthState: string }): boolean =>
  unit.moraleState === "routing" && unit.healthState !== "dead" && unit.healthState !== "downed";

const hasCombatEffectiveArmy = (units: SimUnit[], armyId: ArmyId): boolean =>
  units.some((unit) => unit.armyId === armyId && isCombatEffective(unit));

const hasLivingArmy = (units: SimUnit[], armyId: ArmyId): boolean =>
  units.some((unit) => unit.armyId === armyId && isAlive(unit));

const canAct = (unit: SimUnit): boolean => isCombatEffective(unit);

const buildCoverReservations = (
  units: SimUnit[],
  squads: Map<string, SquadRuntime>,
  terrain: RuntimeTerrain,
): CoverReservations => {
  const nodeById = new Map(terrain.coverNodes.map((node) => [node.id, node]));
  const nodeOwners = new Map<string, string>();
  const groupCounts = new Map<string, number>();
  for (const unit of units) {
    const node = unit.desiredCoverNodeId ? nodeById.get(unit.desiredCoverNodeId) : undefined;
    if (!canAct(unit) || squads.get(unit.squadId)?.phase !== "holding" || !node) {
      unit.desiredCoverNodeId = undefined;
      continue;
    }
    const groupCount = groupCounts.get(node.capacityGroupId) ?? 0;
    if (nodeOwners.has(node.id) || groupCount >= node.capacity) {
      unit.desiredCoverNodeId = undefined;
      continue;
    }
    nodeOwners.set(node.id, unit.id);
    groupCounts.set(node.capacityGroupId, groupCount + 1);
  }
  return { nodeById, nodeOwners, groupCounts };
};

const releaseCoverReservation = (unit: SimUnit, reservations: CoverReservations): void => {
  if (!unit.desiredCoverNodeId) {
    return;
  }
  const node = reservations.nodeById.get(unit.desiredCoverNodeId);
  if (node && reservations.nodeOwners.get(node.id) === unit.id) {
    reservations.nodeOwners.delete(node.id);
    const nextCount = Math.max(0, (reservations.groupCounts.get(node.capacityGroupId) ?? 1) - 1);
    if (nextCount === 0) {
      reservations.groupCounts.delete(node.capacityGroupId);
    } else {
      reservations.groupCounts.set(node.capacityGroupId, nextCount);
    }
  }
  unit.desiredCoverNodeId = undefined;
};

const coverIsAvailable = (node: CoverNode, reservations: CoverReservations): boolean =>
  !reservations.nodeOwners.has(node.id) &&
  (reservations.groupCounts.get(node.capacityGroupId) ?? 0) < node.capacity;

const reserveCover = (unit: SimUnit, node: CoverNode, reservations: CoverReservations): boolean => {
  if (!coverIsAvailable(node, reservations)) {
    return false;
  }
  releaseCoverReservation(unit, reservations);
  unit.desiredCoverNodeId = node.id;
  reservations.nodeOwners.set(node.id, unit.id);
  reservations.groupCounts.set(
    node.capacityGroupId,
    (reservations.groupCounts.get(node.capacityGroupId) ?? 0) + 1,
  );
  return true;
};

const coverProtectsFrom = (cover: CoverNode, threat: Vec3): boolean =>
  (threat.x - cover.position.x) * cover.normal.x + (threat.z - cover.position.z) * cover.normal.z <
  0;

const hasNoMorale = (unit: SimUnit): boolean => unit.definition.traits.includes("no_morale");

const armorForCause = (unit: SimUnit, cause: DamageCause): number => {
  const armor = unit.definition.armor;
  if (cause === "rifle_fire") {
    return armor.ballistic + unit.armorBoost;
  }
  if (cause === "explosion") {
    return armor.explosive + unit.armorBoost * 0.6;
  }
  if (cause === "energy_weapon" || cause === "telekinetic_attack") {
    return armor.energy + unit.armorBoost * 0.45;
  }
  return armor.melee + unit.armorBoost * 0.7;
};

const healthStateForHealth = (health: number, wounds: WoundState[]): HealthState => {
  if (health <= 0) {
    return "downed";
  }
  if (wounds.some((wound) => wound.severity === "critical")) {
    return "critically_wounded";
  }
  if (health < 72 || wounds.length > 0) {
    return "wounded";
  }
  return "healthy";
};

const uniqueWeaponIds = (weaponIds: string[]): string[] => [...new Set(weaponIds)];

const withoutWeapon = (weaponIds: string[], weaponId: string): string[] =>
  weaponIds.filter((candidate) => candidate !== weaponId);

const withWeapon = (weaponIds: string[], weaponId: string): string[] =>
  uniqueWeaponIds([...weaponIds, weaponId]);

const resolveRuntimeLoadout = (
  loadout: LoadoutDefinition,
  squad: NormalizedSquad,
): LoadoutDefinition => {
  const toggles = { ...loadout.toggles, ...squad.toggles };
  let weapons = [...loadout.weapons];
  if ("grenades" in toggles) {
    weapons =
      toggles.grenades === true
        ? withWeapon(weapons, "grenade_m67")
        : withoutWeapon(weapons, "grenade_m67");
  }
  if ("bow" in toggles) {
    weapons =
      toggles.bow === true ? withWeapon(weapons, "yumi_bow") : withoutWeapon(weapons, "yumi_bow");
  }
  if ("spear" in toggles) {
    weapons = toggles.spear === true ? withWeapon(weapons, "yari") : withoutWeapon(weapons, "yari");
  }
  if ("lanceCharge" in toggles) {
    weapons =
      toggles.lanceCharge === true ? withWeapon(weapons, "lance") : withoutWeapon(weapons, "lance");
  }
  if ("heavyWeapon" in toggles) {
    weapons = withoutWeapon(withoutWeapon(weapons, "android_rifle"), "android_heavy_rifle");
    weapons.unshift(toggles.heavyWeapon === true ? "android_heavy_rifle" : "android_rifle");
  }
  return { ...loadout, weapons: uniqueWeaponIds(weapons), toggles };
};

const initialAmmoForWeapon = (weapon: WeaponDefinition, loadout: LoadoutDefinition): number => {
  if (weapon.magazineSize <= 0) {
    return 0;
  }
  const extraAmmo = loadout.toggles.extraAmmo === true ? 1.45 : 1;
  const moreMissiles =
    loadout.toggles.moreMissiles === true && weapon.id === "micro_missiles" ? 1.75 : 1;
  return Math.round(weapon.defaultAmmo * extraAmmo * moreMissiles);
};

const buildWeaponRuntime = (
  weapon: WeaponDefinition,
  loadout: LoadoutDefinition,
): WeaponRuntime => {
  const ammoRemaining = initialAmmoForWeapon(weapon, loadout);
  return {
    weapon,
    ammoRemaining,
    magazineRemaining: weapon.magazineSize > 0 ? Math.min(weapon.magazineSize, ammoRemaining) : 0,
    reloadUntil: 0,
    cooldownUntil: 0,
    shotsFired: 0,
    hits: 0,
    reloads: 0,
    explosivesUsed: 0,
    friendlyCasualties: 0,
    ammoLowEmitted: false,
  };
};

const formationColumns = (count: number, formation: FormationDefinition): number => {
  if (formation.widthPreference === "column") {
    return Math.max(1, Math.min(3, count));
  }
  if (formation.widthPreference === "tight") {
    return Math.max(1, Math.ceil(Math.sqrt(count)));
  }
  if (formation.widthPreference === "wedge") {
    return Math.max(1, Math.ceil(Math.sqrt(count * 1.4)));
  }
  if (formation.widthPreference === "loose") {
    return Math.max(1, Math.ceil(Math.sqrt(count * 2.2)));
  }
  return Math.max(1, Math.ceil(Math.sqrt(count * 2)));
};

const wedgeRowForIndex = (indexInSquad: number): number =>
  Math.floor((Math.sqrt(indexInSquad * 8 + 1) - 1) / 2);

const formationOffset = (
  indexInSquad: number,
  count: number,
  formation: FormationDefinition,
  directionToEnemy: number,
): Vec3 => {
  const spacing = formation.spacing;
  if (formation.widthPreference === "wedge") {
    const row = wedgeRowForIndex(indexInSquad);
    const rowStartIndex = (row * (row + 1)) / 2;
    const rowWidth = row + 1;
    const localColumn = indexInSquad - rowStartIndex;
    return {
      x: -directionToEnemy * row * spacing,
      y: 0,
      z: (localColumn - (rowWidth - 1) / 2) * spacing,
    };
  }
  const columns = formationColumns(count, formation);
  const row = Math.floor(indexInSquad / columns);
  const column = indexInSquad % columns;
  const centeredColumn = column - (Math.min(columns, count) - 1) / 2;
  return {
    x: -directionToEnemy * row * spacing,
    y: 0,
    z: centeredColumn * spacing,
  };
};

const formationRearDepth = (count: number, formation: FormationDefinition): number => {
  const lastUnitIndex = Math.max(0, count - 1);
  const rearRow =
    formation.widthPreference === "wedge"
      ? wedgeRowForIndex(lastUnitIndex)
      : Math.floor(lastUnitIndex / formationColumns(count, formation));
  return rearRow * formation.spacing;
};

const roleDepth = (role: NormalizedSquad["deploymentRole"]): number => {
  if (role === "support") {
    return 22;
  }
  if (role === "flank") {
    return 10;
  }
  return 0;
};

const roleChunkDepth = (
  role: NormalizedSquad["deploymentRole"],
  squadOrdinal: number,
  formation: FormationDefinition,
  definition: UnitDefinition,
): number => {
  if (role === "flank") {
    return 0;
  }
  const lanes = role === "support" ? 5 : 7;
  const row = Math.floor(squadOrdinal / lanes);
  const rowSpacing = Math.max(
    role === "support" ? 12 : 8,
    formation.spacing * 3,
    definition.size * 4,
  );
  return row * rowSpacing;
};

const roleLane = (
  role: NormalizedSquad["deploymentRole"],
  squadOrdinal: number,
  armyId: ArmyId,
): number => {
  if (role === "flank") {
    const side = squadOrdinal % 2 === 0 ? -1 : 1;
    return side * (72 + Math.floor(squadOrdinal / 2) * 18) * (armyId === "A" ? 1 : -1);
  }
  if (role === "support") {
    return ((squadOrdinal % 5) - 2) * 15;
  }
  return ((squadOrdinal % 7) - 3) * 10;
};

const deploymentRearDepth = (squads: NormalizedSquad[], registry: ContentRegistry): number =>
  squads.reduce((deepest, squad, squadOrdinal) => {
    const definition = registry.unitMap.get(squad.unitTypeId)!;
    const formation = registry.formationMap.get(squad.formationId)!;
    return Math.max(
      deepest,
      roleDepth(squad.deploymentRole) +
        roleChunkDepth(squad.deploymentRole, squadOrdinal, formation, definition) +
        formationRearDepth(squad.count, formation),
    );
  }, 0);

const clampToTerrain = (terrain: RuntimeTerrain, position: Vec3, margin = 4): Vec3 => {
  const halfX = terrain.definition.size.x / 2 - margin;
  const halfZ = terrain.definition.size.z / 2 - margin;
  const x = clamp(position.x, -halfX, halfX);
  const z = clamp(position.z, -halfZ, halfZ);
  return quantizeVec3({ x, y: terrainHeightAt(terrain.definition, x, z), z });
};

const findOpenPosition = (terrain: RuntimeTerrain, desired: Vec3, padding = 0.8): Vec3 => {
  const clamped = clampToTerrain(terrain, desired);
  if (!isMovementBlockedAt(terrain, clamped, padding)) {
    return clamped;
  }
  for (let ring = 1; ring <= 12; ring += 1) {
    const radius = ring * 2.5;
    const samples = 8 + ring * 4;
    for (let sample = 0; sample < samples; sample += 1) {
      const angle = (Math.PI * 2 * sample) / samples;
      const candidate = clampToTerrain(terrain, {
        x: desired.x + Math.cos(angle) * radius,
        y: desired.y,
        z: desired.z + Math.sin(angle) * radius,
      });
      if (!isMovementBlockedAt(terrain, candidate, padding)) {
        return candidate;
      }
    }
  }
  return clamped;
};

const movementPathClear = (
  terrain: RuntimeTerrain,
  current: Vec3,
  destination: Vec3,
  padding = 0.6,
): boolean =>
  !isMovementBlockedAt(terrain, destination, padding) &&
  movementBlockersBetween(terrain, current, destination, padding).length === 0;

const MOVEMENT_FALLBACK_ANGLES = [
  0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 120, -120, 150, -150, 180,
] as const;

const moveDirectionalOpen = (
  terrain: RuntimeTerrain,
  current: Vec3,
  directionX: number,
  directionZ: number,
  maxDistance: number,
  scoreCandidate: (candidate: Vec3) => number,
): Vec3 => {
  const length = Math.hypot(directionX, directionZ);
  if (length <= 0.001 || maxDistance <= 0) {
    return current;
  }
  const unitX = directionX / length;
  const unitZ = directionZ / length;
  let best: Vec3 | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const angle of MOVEMENT_FALLBACK_ANGLES) {
    const radians = (angle * Math.PI) / 180;
    const rotatedX = unitX * Math.cos(radians) - unitZ * Math.sin(radians);
    const rotatedZ = unitX * Math.sin(radians) + unitZ * Math.cos(radians);
    const candidate = clampToTerrain(terrain, {
      x: current.x + rotatedX * maxDistance,
      y: current.y,
      z: current.z + rotatedZ * maxDistance,
    });
    if (
      distanceSq2(candidate, current) < 0.01 ||
      !movementPathClear(terrain, current, candidate, 0.6)
    ) {
      continue;
    }
    const score = scoreCandidate(candidate) + Math.abs(angle) * 0.015;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best ?? current;
};

const cornerWaypointAroundBlocker = (
  terrain: RuntimeTerrain,
  current: Vec3,
  target: Vec3,
  padding = 0.6,
): Vec3 | undefined => {
  let best: Vec3 | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const blocker of movementBlockersBetween(terrain, current, target, padding)) {
    const bounds = obstacleAabb(blocker, padding + 4);
    const corners = [
      { x: bounds.minX, z: bounds.minZ },
      { x: bounds.minX, z: bounds.maxZ },
      { x: bounds.maxX, z: bounds.minZ },
      { x: bounds.maxX, z: bounds.maxZ },
    ];
    for (const corner of corners) {
      const candidate = clampToTerrain(terrain, { ...corner, y: current.y });
      if (
        distanceSq2(candidate, current) < 1 ||
        !movementPathClear(terrain, current, candidate, padding)
      ) {
        continue;
      }
      const score = distanceSq2(candidate, target) + distanceSq2(candidate, current) * 0.05;
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
  }
  return best;
};

const moveTowardOpen = (
  terrain: RuntimeTerrain,
  current: Vec3,
  target: Vec3,
  maxDistance: number,
): Vec3 => {
  const directDistance = distance2(current, target);
  const step = Math.min(maxDistance, directDistance);
  const waypoint = cornerWaypointAroundBlocker(terrain, current, target);
  if (waypoint) {
    return moveDirectionalOpen(
      terrain,
      current,
      waypoint.x - current.x,
      waypoint.z - current.z,
      step,
      (candidate) => distanceSq2(candidate, waypoint) + distanceSq2(candidate, target) * 0.1,
    );
  }
  return moveDirectionalOpen(
    terrain,
    current,
    target.x - current.x,
    target.z - current.z,
    step,
    (candidate) => distanceSq2(candidate, target),
  );
};

const instantiateArmy = (
  setup: NormalizedBattleSetup,
  registry: ContentRegistry,
  terrain: RuntimeTerrain,
  armyId: ArmyId,
  unitStartIndex: number,
): { units: SimUnit[]; squads: SquadRuntime[] } => {
  const normalizedArmy = armyId === "A" ? setup.armyA : setup.armyB;
  const directionToEnemy = armyId === "A" ? 1 : -1;
  const roleOrder = { front: 0, support: 1, flank: 2 };
  const sortedSquads = [...normalizedArmy.squads].sort(
    (a, b) =>
      roleOrder[a.deploymentRole] - roleOrder[b.deploymentRole] ||
      a.normalizedId.localeCompare(b.normalizedId),
  );
  const terrainHalfX = terrain.definition.size.x / 2 - 4;
  const frontDistance = Math.min(
    setup.startingDistance / 2,
    Math.max(0, terrainHalfX - deploymentRearDepth(sortedSquads, registry)),
  );
  const frontX = (armyId === "A" ? -1 : 1) * frontDistance;
  const units: SimUnit[] = [];
  const squads: SquadRuntime[] = [];
  let currentIndex = unitStartIndex;
  sortedSquads.forEach((squad, squadOrdinal) => {
    const definition = registry.unitMap.get(squad.unitTypeId)!;
    const loadout = resolveRuntimeLoadout(registry.loadoutMap.get(squad.loadoutId)!, squad);
    const formation = registry.formationMap.get(squad.formationId)!;
    const aiProfile = registry.aiProfileMap.get(definition.aiProfile)!;
    const baseZ = roleLane(squad.deploymentRole, squadOrdinal, armyId);
    const baseX =
      frontX -
      directionToEnemy *
        (roleDepth(squad.deploymentRole) +
          roleChunkDepth(squad.deploymentRole, squadOrdinal, formation, definition));
    const anchor = findOpenPosition(terrain, {
      x: baseX,
      y: terrainHeightAt(terrain.definition, baseX, baseZ),
      z: baseZ,
    });
    const explicitFlankSide =
      formation.id === "flank_left" ? -1 : formation.id === "flank_right" ? 1 : undefined;
    const squadRuntime: SquadRuntime = {
      id: squad.normalizedId,
      armyId,
      chunkIndex: squad.chunkIndex,
      unitTypeId: squad.unitTypeId,
      formationId: squad.formationId,
      initialCount: squad.count,
      formationBroken: false,
      definition,
      formation,
      aiProfile,
      memberIndexes: [],
      anchor,
      facingPoint: {
        x: -baseX,
        y: terrainHeightAt(terrain.definition, -baseX, baseZ),
        z: baseZ,
      },
      phase: "holding",
      flankSide:
        explicitFlankSide ?? (baseZ < 0 || (baseZ === 0 && squadOrdinal % 2 === 0) ? -1 : 1),
      activeManeuverTeam: 0,
      lastBoundTick: 0,
      committedCharge: false,
    };
    squads.push(squadRuntime);
    for (let index = 0; index < squad.count; index += 1) {
      const offset = formationOffset(index, squad.count, formation, directionToEnemy);
      const x = baseX + offset.x;
      const z = baseZ + offset.z;
      const position = findOpenPosition(terrain, {
        x,
        y: terrainHeightAt(terrain.definition, x, z),
        z,
      });
      const weaponRuntimes = loadout.weapons.map((weaponId) =>
        buildWeaponRuntime(registry.weaponMap.get(weaponId)!, loadout),
      );
      const armorBoost =
        loadout.toggles.heavyArmor === true || loadout.toggles.heavierArmor === true
          ? 10
          : loadout.toggles.armor === "heavy"
            ? 8
            : loadout.toggles.armor === "light"
              ? -6
              : loadout.toggles.moreArmor === true
                ? 18
                : 0;
      const speedBoost =
        loadout.toggles.fasterMobility === true || loadout.toggles.moreMobility === true
          ? 0.7
          : loadout.toggles.slowerHeavier === true || loadout.toggles.moreArmor === true
            ? -0.45
            : loadout.toggles.heavyArmor === true
              ? -0.25
              : 0;
      const id = `${armyId}-U${String(currentIndex).padStart(4, "0")}`;
      squadRuntime.memberIndexes.push(currentIndex);
      units.push({
        index: currentIndex,
        id,
        armyId,
        squadId: squadRuntime.id,
        unitTypeId: definition.id,
        position,
        rotationY: armyId === "A" ? Math.PI / 2 : -Math.PI / 2,
        velocity: { x: 0, y: 0, z: 0 },
        healthState: "healthy",
        moraleState: "steady",
        bleedingState: "none",
        health: definition.baseHealth,
        morale: definition.traits.includes("no_morale") ? 100 : definition.baseMorale,
        stamina: 100,
        suppression: 0,
        ammo: Object.fromEntries(
          weaponRuntimes.map((runtime) => [runtime.weapon.id, runtime.ammoRemaining]),
        ),
        currentWeaponId: weaponRuntimes[0]?.weapon.id ?? "unarmed",
        wounds: [],
        currentAction: "waiting",
        isInFormation: true,
        formationCohesion: clamp(82 * formation.cohesionModifier, 0, 100),
        kills: 0,
        definition,
        loadout,
        formation,
        aiProfile,
        weaponRuntimes,
        coverQuality: 0,
        lastDamageTime: -999,
        actionLockUntil: 0,
        deflectionBoost: loadout.toggles.higherDeflection === true ? 0.18 : 0,
        fearBoost: loadout.toggles.strongerFearAura === true ? 18 : 0,
        speedBoost,
        armorBoost,
        initialHealth: definition.baseHealth,
        squadInitialCount: squad.count,
        rampageAlerted: false,
        squadOrdinal: index,
        formationSlot: {
          depth: -offset.x * directionToEnemy,
          lateral: offset.z,
        },
        formationHandedness: directionToEnemy,
        maneuverTeam: (index % 2) as 0 | 1,
      });
      currentIndex += 1;
    }
  });
  return { units, squads };
};

const createInitialState = (
  setup: NormalizedBattleSetup,
  registry: ContentRegistry,
  terrain: RuntimeTerrain,
): { units: SimUnit[]; squads: Map<string, SquadRuntime> } => {
  const armyA = instantiateArmy(setup, registry, terrain, "A", 0);
  const armyB = instantiateArmy(setup, registry, terrain, "B", armyA.units.length);
  const units = [...armyA.units, ...armyB.units].sort((a, b) => a.index - b.index);
  const squads = new Map([...armyA.squads, ...armyB.squads].map((squad) => [squad.id, squad]));
  return { units, squads };
};

const updateReloads = (unit: SimUnit, time: number, metrics: SimulationMetrics): void => {
  for (const runtime of unit.weaponRuntimes) {
    if (
      runtime.weapon.magazineSize > 0 &&
      runtime.magazineRemaining === 0 &&
      runtime.ammoRemaining > 0 &&
      runtime.reloadUntil === 0
    ) {
      runtime.reloadUntil = quantize(time + runtime.weapon.reloadTime, 0.01);
      unit.currentAction = "reloading";
    }
    if (runtime.reloadUntil > 0 && runtime.reloadUntil <= time) {
      runtime.magazineRemaining = Math.min(runtime.weapon.magazineSize, runtime.ammoRemaining);
      runtime.reloadUntil = 0;
      runtime.reloads += 1;
      getAmmoMetric(metrics, unit.armyId, runtime.weapon.id).reloads += 1;
    }
  }
};

const canUseWeapon = (runtime: WeaponRuntime, distance: number, time: number): boolean => {
  const weapon = runtime.weapon;
  if (time < runtime.cooldownUntil || time < runtime.reloadUntil) {
    return false;
  }
  if (weapon.magazineSize > 0 && runtime.magazineRemaining <= 0) {
    return false;
  }
  if (weapon.magazineSize > 0 && runtime.ammoRemaining <= 0) {
    return false;
  }
  if (weapon.meleeReach > 0 && distance <= weapon.meleeReach + 0.25) {
    return true;
  }
  return distance <= weapon.rangeMax && weapon.rangeMax > 0 && weapon.magazineSize > 0;
};

const hasUsableRangedWeapon = (unit: SimUnit): boolean =>
  unit.weaponRuntimes.some(
    (runtime) =>
      runtime.weapon.rangeMax > 2 && runtime.weapon.magazineSize > 0 && runtime.ammoRemaining > 0,
  );

const chooseWeapon = (
  unit: SimUnit,
  target: SimUnit,
  units: SimUnit[],
  distance: number,
  time: number,
): WeaponRuntime | undefined => {
  const usable = unit.weaponRuntimes.filter((runtime) => canUseWeapon(runtime, distance, time));
  if (usable.length === 0) {
    return undefined;
  }
  const enemiesNearTarget = units.filter(
    (candidate) =>
      candidate.armyId !== unit.armyId &&
      isAlive(candidate) &&
      distanceSq2(candidate.position, target.position) <= 16 * 16,
  ).length;
  const explosive = usable.find(
    (runtime) => runtime.weapon.isExplosive && enemiesNearTarget >= 3 && distance > 8,
  );
  if (explosive) {
    return explosive;
  }
  const ranged = usable
    .filter((runtime) => runtime.weapon.rangeMax > 2)
    .sort((a, b) => b.weapon.rangeEffective - a.weapon.rangeEffective)[0];
  if (ranged && distance > 2.2) {
    return ranged;
  }
  return usable
    .filter((runtime) => runtime.weapon.meleeReach > 0)
    .sort((a, b) => b.weapon.damage - a.weapon.damage)[0];
};

const targetScore = (
  unit: SimUnit,
  candidate: SimUnit,
  distanceSquared: number,
  profile: AiProfileDefinition,
): number => {
  let score = distanceSquared;
  if (profile.targetPriority === "wounded" && candidate.healthState !== "healthy") {
    score -= 900;
  }
  if (profile.targetPriority === "threat" && hasUsableRangedWeapon(candidate)) {
    score -= 600 + unit.definition.awareness * 9;
  }
  if (profile.targetPriority === "cluster") {
    score -= candidate.definition.size * (110 + unit.definition.awareness);
  }
  if (profile.targetPriority === "isolated") {
    score -= candidate.isInFormation ? 0 : 1400;
  }
  if (candidate.moraleState === "routing") {
    score += 4000;
  }
  return score;
};

const findTarget = (
  unit: SimUnit,
  units: SimUnit[],
  terrain: RuntimeTerrain,
  preferredSquadId?: string,
): SimUnit | undefined => {
  let best: SimUnit | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of units) {
    if (candidate.armyId === unit.armyId || !isCombatEffective(candidate)) {
      continue;
    }
    const distanceSquared = distanceSq2(unit.position, candidate.position);
    if (preferredSquadId && candidate.squadId !== preferredSquadId && distanceSquared > 30 * 30) {
      continue;
    }
    if (distanceSquared > 700 * 700) {
      continue;
    }
    if (
      hasUsableRangedWeapon(unit) &&
      !hasLineOfSight(terrain, unit.position, candidate.position)
    ) {
      continue;
    }
    const score = targetScore(unit, candidate, distanceSquared, unit.aiProfile);
    if (
      score < bestScore ||
      (score === bestScore && candidate.index < (best?.index ?? Number.POSITIVE_INFINITY))
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
};

const findNearestActiveEnemy = (unit: SimUnit, units: SimUnit[]): SimUnit | undefined => {
  let best: SimUnit | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of units) {
    if (candidate.armyId === unit.armyId || !isCombatEffective(candidate)) {
      continue;
    }
    const distanceSquared = distanceSq2(unit.position, candidate.position);
    if (
      distanceSquared < bestDistance ||
      (distanceSquared === bestDistance &&
        candidate.index < (best?.index ?? Number.POSITIVE_INFINITY))
    ) {
      best = candidate;
      bestDistance = distanceSquared;
    }
  }
  return best;
};

const pickWoundLocation = (rng: DeterministicRng): WoundLocation => {
  const roll = rng.intInclusive(0, 99);
  if (roll < 8) {
    return "head";
  }
  if (roll < 42) {
    return "torso";
  }
  if (roll < 56) {
    return "left_arm";
  }
  if (roll < 70) {
    return "right_arm";
  }
  if (roll < 85) {
    return "left_leg";
  }
  return "right_leg";
};

const routThresholdFor = (unit: SimUnit): number =>
  unit.aiProfile.moraleStyle === "fearless" ? 8 : unit.aiProfile.moraleStyle === "animal" ? 24 : 18;

// Individual morale failure only becomes a rout once this fraction of the
// unit's army is dead or downed; until then broken units hold as "shaken".
const ARMY_SHATTER_ATTRITION = 0.7;

const applyMoraleLoss = (
  unit: SimUnit,
  amount: number,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  if (hasNoMorale(unit) || unit.healthState === "dead" || unit.healthState === "downed") {
    return;
  }
  const styleModifier =
    unit.aiProfile.moraleStyle === "fearless"
      ? 0.28
      : unit.aiProfile.moraleStyle === "disciplined"
        ? 0.72
        : unit.aiProfile.moraleStyle === "animal"
          ? 1.08
          : 1;
  const resistanceModifier = clamp(1 - unit.definition.suppressionResistance / 185, 0.32, 1);
  const formationModifier = unit.isInFormation ? 1 / unit.formation.moraleModifier : 1;
  const adjustedAmount = amount * styleModifier * resistanceModifier * formationModifier;
  const routeThreshold = routThresholdFor(unit);
  unit.morale = quantize(clamp(unit.morale - adjustedAmount, 0, 100), 0.01);
  if (unit.morale < 42 && unit.moraleState === "steady") {
    unit.moraleState = "shaken";
  }
  if (unit.morale <= routeThreshold && unit.definition.traits.includes("rampage")) {
    unit.morale = Math.max(unit.morale, routeThreshold + 6);
    unit.moraleState = "shaken";
    unit.currentAction = "charging";
    unit.actionLockUntil = Math.max(unit.actionLockUntil, time + 8);
    if (!unit.rampageAlerted) {
      unit.rampageAlerted = true;
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        actorUnitId: unit.id,
        squadId: unit.squadId,
        armyId: unit.armyId,
        position: unit.position,
        message: `${unit.definition.displayName} rampaged under morale pressure.`,
      });
    }
    return;
  }
  if (
    unit.morale <= routeThreshold &&
    unit.moraleState !== "routing" &&
    metrics.armyAttrition[unit.armyId] < ARMY_SHATTER_ATTRITION
  ) {
    unit.morale = Math.max(unit.morale, quantize(routeThreshold + 0.5, 0.01));
    unit.moraleState = "shaken";
    return;
  }
  if (unit.morale <= routeThreshold && unit.moraleState !== "routing") {
    unit.moraleState = "routing";
    unit.currentAction = "routing";
    unit.isInFormation = false;
    metrics.firstRout ??= { squadId: unit.squadId, time };
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "rout",
      actorUnitId: unit.id,
      squadId: unit.squadId,
      armyId: unit.armyId,
      position: unit.position,
      message: `${unit.definition.displayName} broke and is routing.`,
    });
    if (!metrics.routAlertEmitted[unit.armyId]) {
      metrics.routAlertEmitted[unit.armyId] = true;
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        squadId: unit.squadId,
        armyId: unit.armyId,
        position: unit.position,
        message: `Army ${unit.armyId} units are breaking and routing.`,
      });
    }
  }
};

const moraleShockNearby = (
  source: SimUnit,
  units: SimUnit[],
  amount: number,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  for (const unit of units) {
    if (unit.armyId === source.armyId || !isAlive(unit)) {
      continue;
    }
    const range = source.definition.fear > 40 ? 38 : 22;
    if (distanceSq2(source.position, unit.position) <= range * range) {
      applyMoraleLoss(unit, amount, time, events, metrics);
    }
  }
};

const applyCasualtyShock = (
  shockEvents: BattleEvent[],
  units: SimUnit[],
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  if (shockEvents.length === 0) {
    return;
  }
  const squadLosses = new Map<string, { dead: number; initial: number }>();
  for (const unit of units) {
    const entry = squadLosses.get(unit.squadId) ?? { dead: 0, initial: unit.squadInitialCount };
    if (!isCombatEffective(unit)) {
      entry.dead += 1;
    }
    squadLosses.set(unit.squadId, entry);
  }
  for (const shock of shockEvents) {
    if (!shock.position || !shock.armyId) {
      continue;
    }
    const isRoutShock = shock.type === "rout";
    const radius = isRoutShock ? 14 : 20;
    for (const ally of units) {
      if (
        ally.armyId !== shock.armyId ||
        !isAlive(ally) ||
        ally.id === shock.targetUnitId ||
        ally.id === shock.actorUnitId
      ) {
        continue;
      }
      if (distanceSq2(ally.position, shock.position) > radius * radius) {
        continue;
      }
      const losses = squadLosses.get(ally.squadId);
      const decimation = losses ? 1 + losses.dead / Math.max(1, losses.initial) : 1;
      const sameSquad = ally.squadId === shock.squadId;
      const base = isRoutShock ? (sameSquad ? 3 : 1.5) : sameSquad ? 6 : 3;
      applyMoraleLoss(ally, base * decimation, time, events, metrics);
    }
  }
};

const setDead = (
  unit: SimUnit,
  cause: DamageCause,
  time: number,
  events: BattleEvent[],
  actor?: SimUnit,
): void => {
  if (unit.healthState === "dead") {
    return;
  }
  unit.health = 0;
  unit.healthState = "dead";
  unit.currentAction = "dead";
  unit.timeOfDeath = time;
  unit.deathCause = cause;
  actor && (actor.kills += 1);
  events.push({
    time,
    tick: Math.round(time / TICK_SECONDS),
    type: "death",
    actorUnitId: actor?.id,
    targetUnitId: unit.id,
    armyId: unit.armyId,
    squadId: unit.squadId,
    position: unit.position,
    damageCause: cause,
    message: `${unit.definition.displayName} killed by ${DAMAGE_CAUSE_LABEL[cause]}.`,
  });
};

const setDowned = (
  unit: SimUnit,
  cause: DamageCause,
  time: number,
  events: BattleEvent[],
  rng: DeterministicRng,
): void => {
  unit.health = 0;
  unit.healthState = "downed";
  unit.currentAction = "downed";
  unit.timeDowned = time;
  unit.isInFormation = false;
  if (unit.bleedingState === "none") {
    unit.bleedingState = "light";
  }
  if (rng.chance(0.3)) {
    unit.bleedingState = unit.bleedingState === "severe" ? "light" : "none";
  }
  events.push({
    time,
    tick: Math.round(time / TICK_SECONDS),
    type: "unit_down",
    targetUnitId: unit.id,
    armyId: unit.armyId,
    squadId: unit.squadId,
    position: unit.position,
    damageCause: cause,
    message: `${unit.definition.displayName} is down and out of the fight.`,
  });
};

const formationDamageMultiplier = (
  target: SimUnit,
  cause: DamageCause,
  actor?: SimUnit,
): number => {
  if (!target.isInFormation) {
    return 1;
  }
  let multiplier = cause === "explosion" ? target.formation.explosiveVulnerabilityModifier : 1;
  if (actor) {
    const dx = Math.abs(actor.position.x - target.position.x);
    const dz = Math.abs(actor.position.z - target.position.z);
    if (dz > dx * 0.85) {
      multiplier *= target.formation.flankVulnerabilityModifier;
    }
  }
  return multiplier;
};

const applyDamage = (
  target: SimUnit,
  rawDamage: number,
  cause: DamageCause,
  penetration: number,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
  rng: DeterministicRng,
  actor?: SimUnit,
): void => {
  if (!isAlive(target)) {
    return;
  }
  const adjustedRawDamage = rawDamage * formationDamageMultiplier(target, cause, actor);
  const armor = armorForCause(target, cause);
  const effectiveArmor = armor * clamp(1 - penetration / 140, 0.25, 1);
  const reduction = clamp((effectiveArmor - adjustedRawDamage * 0.24) / 135, 0, 0.72);
  const coverReduction =
    cause === "rifle_fire" || cause === "explosion" ? target.coverQuality * 0.44 : 0;
  const formationReduction = target.isInFormation
    ? (target.formation.frontDefenseModifier - 1) * 0.22
    : 0;
  const prevented =
    adjustedRawDamage * clamp(reduction + coverReduction + formationReduction, 0, 0.82);
  metrics.preventedDamage[target.armyId] += prevented;
  const damage = quantize(
    Math.max(1, adjustedRawDamage - prevented) * (0.86 + rng.nextFloat() * 0.28),
    0.01,
  );
  metrics.damageByCause[cause] = quantize(metrics.damageByCause[cause] + damage, 0.01);
  target.health = quantize(clamp(target.health - damage, -100, target.initialHealth), 0.01);
  target.lastDamageTime = time;
  const suppressionTaken =
    damage * 0.28 * clamp(1 - target.definition.suppressionResistance / 180, 0.32, 1);
  target.suppression = clamp(target.suppression + suppressionTaken, 0, 100);

  if (damage > 14 && rng.chance(clamp(damage / 130, 0.08, 0.8))) {
    const location = pickWoundLocation(rng);
    const critical = damage > 45 || location === "head" || rng.chance(0.18);
    const bleeding =
      location === "torso" || critical
        ? critical
          ? "severe"
          : "light"
        : rng.chance(0.22)
          ? "light"
          : "none";
    const wound: WoundState = {
      location,
      severity: critical ? "critical" : "light",
      bleeding,
      time,
      cause,
    };
    target.wounds.push(wound);
    target.bleedingState =
      target.bleedingState === "severe" || bleeding === "severe"
        ? "severe"
        : target.bleedingState === "light" || bleeding === "light"
          ? "light"
          : "none";
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "wound",
      actorUnitId: actor?.id,
      targetUnitId: target.id,
      armyId: target.armyId,
      squadId: target.squadId,
      position: target.position,
      damageCause: cause,
      message: `${target.definition.displayName} suffered a ${critical ? "critical" : "light"} ${location.replace("_", " ")} wound.`,
    });
    if (location.includes("leg")) {
      target.stamina = clamp(target.stamina - 18, 0, 100);
    }
  }

  const wasDownedBeforeHit = target.healthState === "downed";
  const headCritical = target.wounds.some(
    (wound) => wound.location === "head" && wound.severity === "critical",
  );
  if (target.health <= 0) {
    const overkill = -target.health;
    const catastrophic = cause === "explosion" || cause === "trampling";
    const downedChance =
      headCritical || wasDownedBeforeHit
        ? 0
        : clamp(0.5 - overkill / (catastrophic ? 60 : 110), 0, 0.5);
    if (downedChance > 0 && rng.chance(downedChance)) {
      setDowned(target, cause, time, events, rng);
    } else {
      setDead(target, cause, time, events, actor);
    }
  } else if (headCritical) {
    setDead(target, cause, time, events, actor);
  } else if (!wasDownedBeforeHit) {
    target.healthState = healthStateForHealth(target.health, target.wounds);
  }
  applyMoraleLoss(target, damage * 0.16 + target.suppression * 0.025, time, events, metrics);
};

const DOWNED_BLEED_OUT_SECONDS: Record<Exclude<BleedingState, "none">, number> = {
  severe: 10,
  light: 32,
};

const applyBleeding = (
  unit: SimUnit,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  if (!isAlive(unit) || unit.bleedingState === "none") {
    return;
  }
  if (unit.healthState === "downed") {
    if (
      unit.timeDowned !== undefined &&
      time - unit.timeDowned >= DOWNED_BLEED_OUT_SECONDS[unit.bleedingState]
    ) {
      setDead(unit, "bleed_out", time, events);
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "bleed_out",
        targetUnitId: unit.id,
        armyId: unit.armyId,
        squadId: unit.squadId,
        position: unit.position,
        damageCause: "bleed_out",
        message: `${unit.definition.displayName} bled out while down.`,
      });
    }
    return;
  }
  const loss = unit.bleedingState === "severe" ? 0.52 : 0.12;
  unit.health = quantize(unit.health - loss, 0.01);
  if (unit.health <= 0) {
    const bleedDamage = Math.abs(unit.health);
    setDead(unit, "bleed_out", time, events);
    metrics.damageByCause.bleed_out += bleedDamage;
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "bleed_out",
      targetUnitId: unit.id,
      armyId: unit.armyId,
      squadId: unit.squadId,
      position: unit.position,
      damageCause: "bleed_out",
      message: `${unit.definition.displayName} died from bleeding.`,
    });
  } else {
    unit.healthState = healthStateForHealth(unit.health, unit.wounds);
  }
};

const hitChance = (
  attacker: SimUnit,
  target: SimUnit,
  weapon: WeaponDefinition,
  distance: number,
  terrain: RuntimeTerrain,
): number => {
  const rangeModifier =
    distance <= weapon.rangeEffective
      ? 1
      : clamp(
          1 -
            ((distance - weapon.rangeEffective) /
              Math.max(1, weapon.rangeMax - weapon.rangeEffective)) *
              0.78,
          0.12,
          1,
        );
  const moraleModifier = attacker.moraleState === "steady" ? 1 : 0.72;
  const woundModifier =
    attacker.healthState === "healthy" ? 1 : attacker.healthState === "wounded" ? 0.82 : 0.62;
  const suppressionModifier = clamp(1 - attacker.suppression / 150, 0.35, 1);
  const coverModifier = clamp(1 - target.coverQuality * 0.55, 0.32, 1);
  const visibilityRangeWeight = clamp(distance / Math.max(1, weapon.rangeMax), 0.2, 1);
  const visibilityModifier =
    weapon.rangeMax > 3
      ? 1 - (1 - terrain.definition.visibilityModifier) * visibilityRangeWeight
      : clamp(0.9 + terrain.definition.visibilityModifier * 0.1, 0.8, 1);
  const targetMovementModifier =
    target.currentAction === "charging" || target.currentAction === "advancing" ? 0.82 : 1;
  const targetSizeModifier = clamp(target.definition.size, 0.55, 2.4);
  const elevationModifier =
    terrain.definition.id === "rocky_hills" && attacker.position.y > target.position.y ? 1.12 : 1;
  const trainingModifier = clamp(attacker.definition.training / 72, 0.35, 1.38);
  return clamp(
    weapon.baseAccuracy *
      trainingModifier *
      moraleModifier *
      woundModifier *
      rangeModifier *
      visibilityModifier *
      coverModifier *
      targetMovementModifier *
      targetSizeModifier *
      suppressionModifier *
      elevationModifier,
    0.01,
    0.95,
  );
};

const consumeShot = (
  runtime: WeaponRuntime,
  attacker: SimUnit,
  metrics: SimulationMetrics,
  time: number,
  events: BattleEvent[],
): void => {
  const weapon = runtime.weapon;
  runtime.cooldownUntil = quantize(
    time + Math.max(weapon.cooldown, 60 / Math.max(1, weapon.fireRatePerMinute)),
    0.01,
  );
  if (weapon.magazineSize > 0) {
    runtime.magazineRemaining = Math.max(0, runtime.magazineRemaining - 1);
    runtime.ammoRemaining = Math.max(0, runtime.ammoRemaining - 1);
    attacker.ammo[weapon.id] = runtime.ammoRemaining;
  }
  runtime.shotsFired += 1;
  getAmmoMetric(metrics, attacker.armyId, weapon.id).shotsFired += 1;
  if (
    weapon.magazineSize > 0 &&
    !runtime.ammoLowEmitted &&
    runtime.ammoRemaining <= Math.max(0, weapon.magazineSize)
  ) {
    runtime.ammoLowEmitted = true;
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "ammo_low",
      actorUnitId: attacker.id,
      armyId: attacker.armyId,
      squadId: attacker.squadId,
      position: attacker.position,
      weaponId: weapon.id,
      message:
        runtime.ammoRemaining === 0
          ? `${attacker.definition.displayName} exhausted ${weapon.displayName}.`
          : `${attacker.definition.displayName} is low on ${weapon.displayName} ammunition.`,
    });
  }
};

const alliesInsideBlast = (
  attacker: SimUnit,
  target: SimUnit,
  units: SimUnit[],
  blastRadius: number,
): SimUnit[] =>
  units.filter(
    (unit) =>
      unit.armyId === attacker.armyId &&
      unit.id !== attacker.id &&
      isAlive(unit) &&
      distanceSq2(unit.position, target.position) <= blastRadius * blastRadius,
  );

const fireExplosive = (
  attacker: SimUnit,
  target: SimUnit,
  runtime: WeaponRuntime,
  units: SimUnit[],
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
  rng: DeterministicRng,
): boolean => {
  const weapon = runtime.weapon;
  const unsafeAllies = alliesInsideBlast(attacker, target, units, weapon.blastRadius);
  if (unsafeAllies.length > 0 && attacker.morale > 35 && rng.chance(0.88)) {
    attacker.currentAction = "firing";
    return false;
  }
  consumeShot(runtime, attacker, metrics, time, events);
  runtime.explosivesUsed += 1;
  getAmmoMetric(metrics, attacker.armyId, weapon.id).explosivesUsed += 1;
  attacker.currentWeaponId = weapon.id;
  attacker.currentAction = "firing";
  events.push({
    time,
    tick: Math.round(time / TICK_SECONDS),
    type: "explosion",
    actorUnitId: attacker.id,
    targetUnitId: target.id,
    armyId: attacker.armyId,
    position: target.position,
    weaponId: weapon.id,
    damageCause: "explosion",
    message: `${attacker.definition.displayName} detonated ${weapon.displayName}.`,
  });
  if (weapon.id === "micro_missiles") {
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "major_alert",
      actorUnitId: attacker.id,
      armyId: attacker.armyId,
      position: target.position,
      weaponId: weapon.id,
      message: "Powered Armor Champion missile strike.",
    });
  }
  for (const unit of units) {
    if (!isAlive(unit)) {
      continue;
    }
    const distance = distance2(unit.position, target.position);
    if (distance <= weapon.blastRadius) {
      const beforeDead = unit.healthState === "dead";
      const falloff = clamp(1 - distance / (weapon.blastRadius * 1.2), 0.18, 1);
      applyDamage(
        unit,
        weapon.damage * falloff,
        "explosion",
        weapon.penetration,
        time,
        events,
        metrics,
        rng,
        attacker,
      );
      unit.suppression = clamp(unit.suppression + weapon.suppression * falloff, 0, 100);
      metrics.suppressionApplied[attacker.armyId] += weapon.suppression * falloff;
      if (unit.armyId === attacker.armyId && !beforeDead && unit.healthState === "dead") {
        runtime.friendlyCasualties += 1;
        getAmmoMetric(metrics, attacker.armyId, weapon.id).friendlyCasualties += 1;
      }
    }
  }
  return true;
};

const fireWeapon = (
  attacker: SimUnit,
  target: SimUnit,
  runtime: WeaponRuntime,
  units: SimUnit[],
  terrain: RuntimeTerrain,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
  rngs: RngStreams,
): boolean => {
  const weapon = runtime.weapon;
  const distance = distance2(attacker.position, target.position);
  if (weapon.isExplosive) {
    return fireExplosive(attacker, target, runtime, units, time, events, metrics, rngs.combat);
  }
  consumeShot(runtime, attacker, metrics, time, events);
  const actionBeforeAttack = attacker.currentAction;
  attacker.currentWeaponId = weapon.id;
  attacker.currentAction =
    weapon.meleeReach > 0 && distance <= weapon.meleeReach + 0.3 ? "melee" : "firing";
  if (attacker.currentAction === "melee" && metrics.firstMeleeContactTime === undefined) {
    metrics.firstMeleeContactTime = time;
    metrics.casualtiesBeforeMelee = units.filter((unit) => unit.healthState === "dead").length;
  }
  events.push({
    time,
    tick: Math.round(time / TICK_SECONDS),
    type: attacker.currentAction === "melee" ? "melee_attack" : "shot_fired",
    actorUnitId: attacker.id,
    targetUnitId: target.id,
    armyId: attacker.armyId,
    position: attacker.position,
    weaponId: weapon.id,
    damageCause: weapon.damageCause,
    message: `${attacker.definition.displayName} used ${weapon.displayName}.`,
  });

  const deflectionChance =
    target.definition.traits.includes("deflection") && weapon.damageCause !== "explosion"
      ? clamp(0.32 + target.deflectionBoost - target.suppression / 220, 0.08, 0.68)
      : 0;
  if (deflectionChance > 0 && rngs.combat.chance(deflectionChance)) {
    metrics.preventedDamage[target.armyId] += weapon.damage;
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "major_alert",
      actorUnitId: target.id,
      targetUnitId: attacker.id,
      armyId: target.armyId,
      position: target.position,
      weaponId: weapon.id,
      message: "Dark Space Warlord deflected incoming fire.",
    });
    return true;
  }

  const chance = hitChance(attacker, target, weapon, distance, terrain);
  const hit =
    weapon.meleeReach > 0 && distance <= weapon.meleeReach + 0.3
      ? rngs.combat.chance(chance + 0.08)
      : rngs.combat.chance(chance);
  if (hit) {
    runtime.hits += 1;
    getAmmoMetric(metrics, attacker.armyId, weapon.id).hits += 1;
    let damage = weapon.damage;
    if (weapon.meleeReach > 0) {
      const chargeModifier = actionBeforeAttack === "charging" ? 1.25 : 1;
      const formationModifier = attacker.isInFormation ? attacker.formation.cohesionModifier : 0.88;
      const fatigueModifier = 0.75 + 0.25 * clamp(attacker.stamina / 50, 0, 1);
      damage *= chargeModifier * formationModifier * fatigueModifier;
    }
    if (weapon.damageCause === "trampling" && target.definition.size < attacker.definition.size) {
      damage *= 1.25;
    }
    events.push({
      time,
      tick: Math.round(time / TICK_SECONDS),
      type: "projectile_hit",
      actorUnitId: attacker.id,
      targetUnitId: target.id,
      armyId: attacker.armyId,
      position: target.position,
      weaponId: weapon.id,
      damageCause: weapon.damageCause,
      message: `${weapon.displayName} hit ${target.definition.displayName}.`,
    });
    applyDamage(
      target,
      damage,
      weapon.damageCause,
      weapon.penetration,
      time,
      events,
      metrics,
      rngs.wounds,
      attacker,
    );
    metrics.suppressionApplied[attacker.armyId] += weapon.suppression;
    target.suppression = clamp(
      target.suppression +
        weapon.suppression *
          0.32 *
          clamp(1 - target.definition.suppressionResistance / 180, 0.32, 1),
      0,
      100,
    );
    if (attacker.definition.fear + attacker.fearBoost > 30 && distance < 18) {
      metrics.fearEvents += 1;
      moraleShockNearby(
        attacker,
        units,
        (attacker.definition.fear + attacker.fearBoost) * 0.035,
        time,
        events,
        metrics,
      );
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        actorUnitId: attacker.id,
        armyId: attacker.armyId,
        position: attacker.position,
        message:
          attacker.definition.id === "dark_space_warlord"
            ? "Dark Space Warlord fear aura shook nearby enemies."
            : `${attacker.definition.displayName} caused a fear shock.`,
      });
    }
  }
  return true;
};

const movementSpeed = (unit: SimUnit, terrain: RuntimeTerrain): number => {
  const woundPenalty = unit.wounds.some((wound) => wound.location.includes("leg")) ? 0.62 : 1;
  const moralePenalty = unit.moraleState === "shaken" ? 0.88 : 1;
  const armorPenalty = unit.armorBoost > 8 ? 0.9 : 1;
  const fatiguePenalty = 0.72 + 0.28 * clamp(unit.stamina / 60, 0, 1);
  return Math.max(
    0.5,
    (unit.definition.speed + unit.speedBoost) *
      terrain.definition.movementModifier *
      unit.formation.movementSpeedModifier *
      woundPenalty *
      moralePenalty *
      armorPenalty *
      fatiguePenalty,
  );
};

const formationPositionFor = (
  unit: SimUnit,
  squad: SquadRuntime,
  terrain: RuntimeTerrain,
): Vec3 => {
  const dx = squad.facingPoint.x - squad.anchor.x;
  const dz = squad.facingPoint.z - squad.anchor.z;
  const length = Math.sqrt(dx * dx + dz * dz) || 1;
  const forwardX = dx / length;
  const forwardZ = dz / length;
  const lateralX = -forwardZ * unit.formationHandedness;
  const lateralZ = forwardX * unit.formationHandedness;
  const x =
    squad.anchor.x - forwardX * unit.formationSlot.depth + lateralX * unit.formationSlot.lateral;
  const z =
    squad.anchor.z - forwardZ * unit.formationSlot.depth + lateralZ * unit.formationSlot.lateral;
  return clampToTerrain(terrain, {
    x,
    y: terrainHeightAt(terrain.definition, x, z),
    z,
  });
};

const buildSquadSnapshots = (
  squads: Map<string, SquadRuntime>,
  units: SimUnit[],
  terrain: RuntimeTerrain,
  time: number,
): Map<string, SquadSnapshot> => {
  const snapshots = new Map<string, SquadSnapshot>();
  for (const squad of [...squads.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const effectiveMemberIndexes = squad.memberIndexes.filter((index) =>
      isCombatEffective(units[index]!),
    );
    const members = effectiveMemberIndexes.map((index) => units[index]!);
    const divisor = Math.max(1, members.length);
    const centroid = quantizeVec3(
      members.length > 0
        ? {
            x: members.reduce((total, unit) => total + unit.position.x, 0) / divisor,
            y: members.reduce((total, unit) => total + unit.position.y, 0) / divisor,
            z: members.reduce((total, unit) => total + unit.position.z, 0) / divisor,
          }
        : squad.anchor,
    );
    let rangedEffectiveRange = 0;
    for (const member of members) {
      for (const runtime of member.weaponRuntimes) {
        if (
          runtime.weapon.rangeMax > 2 &&
          runtime.weapon.magazineSize > 0 &&
          runtime.ammoRemaining > 0
        ) {
          rangedEffectiveRange = Math.max(rangedEffectiveRange, runtime.weapon.rangeEffective);
        }
      }
    }
    const averageSlotError =
      members.reduce(
        (total, member) =>
          total + distance2(member.position, formationPositionFor(member, squad, terrain)),
        0,
      ) / divisor;
    snapshots.set(squad.id, {
      id: squad.id,
      armyId: squad.armyId,
      centroid,
      effectiveMemberIndexes,
      casualtyRatio: 1 - members.length / Math.max(1, squad.initialCount),
      averageSuppression:
        members.reduce((total, member) => total + member.suppression, 0) / divisor,
      averageSlotError,
      hasRanged: rangedEffectiveRange > 0,
      rangedEffectiveRange,
      underAttack: members.some((member) => time - member.lastDamageTime <= 8),
    });
  }
  return snapshots;
};

const selectSquadObjective = (
  squad: SquadRuntime,
  snapshot: SquadSnapshot,
  snapshots: Map<string, SquadSnapshot>,
): SquadSnapshot | undefined => {
  const retained = squad.objectiveSquadId ? snapshots.get(squad.objectiveSquadId) : undefined;
  if (retained && retained.effectiveMemberIndexes.length > 0) {
    return retained;
  }
  let best: SquadSnapshot | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of [...snapshots.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (candidate.armyId === squad.armyId || candidate.effectiveMemberIndexes.length === 0) {
      continue;
    }
    let score = distanceSq2(snapshot.centroid, candidate.centroid);
    if (squad.aiProfile.targetPriority === "wounded") {
      score -= candidate.casualtyRatio * 1800;
    }
    if (squad.aiProfile.targetPriority === "threat" && candidate.hasRanged) {
      score -= 900 + candidate.rangedEffectiveRange;
    }
    if (squad.aiProfile.targetPriority === "cluster") {
      score -= candidate.effectiveMemberIndexes.length * 130;
    }
    if (squad.aiProfile.targetPriority === "isolated") {
      let nearestSupportDistance = 160;
      for (const ally of snapshots.values()) {
        if (
          ally.armyId === candidate.armyId &&
          ally.id !== candidate.id &&
          ally.effectiveMemberIndexes.length > 0
        ) {
          nearestSupportDistance = Math.min(
            nearestSupportDistance,
            distance2(candidate.centroid, ally.centroid),
          );
        }
      }
      score -= nearestSupportDistance * 18 + candidate.casualtyRatio * 1600;
    }
    if (score < bestScore || (score === bestScore && candidate.id < (best?.id ?? "~"))) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
};

const preferredSquadRange = (squad: SquadRuntime, snapshot: SquadSnapshot): number => {
  if (!snapshot.hasRanged || squad.aiProfile.tactics.rangePolicy === "close") {
    return 0;
  }
  const aggression = squad.aiProfile.aggression;
  if (squad.aiProfile.tactics.rangePolicy === "standoff") {
    return Math.min(
      snapshot.rangedEffectiveRange * (0.72 + (1 - aggression) * 0.12),
      140 + (1 - aggression) * 80,
    );
  }
  return Math.min(
    snapshot.rangedEffectiveRange * (0.55 + (1 - aggression) * 0.15),
    90 + (1 - aggression) * 100,
  );
};

const chargeGateFor = (squad: SquadRuntime): number => {
  switch (squad.unitTypeId) {
    case "roman_legionary":
      return 8;
    case "medieval_knight":
      return 14;
    case "samurai":
      return 9;
    case "wolf":
      return 11;
    case "grizzly_bear":
      return 18;
    case "african_elephant":
      return 24;
    case "dark_space_warlord":
      return 16;
    default:
      return 7;
  }
};

const setTacticalPhase = (
  squad: SquadRuntime,
  phase: TacticalPhase,
  tick: number,
  time: number,
  events: BattleEvent[],
): void => {
  if (squad.phase === phase) {
    return;
  }
  squad.phase = phase;
  if (
    squad.chunkIndex === 0 &&
    ["bounding", "flanking", "encircling", "withdrawing", "regrouping", "charging"].includes(phase)
  ) {
    const label: Record<string, string> = {
      bounding: "began a bounding advance with a base-of-fire element",
      flanking: "began a covered flank",
      encircling: "spread to encircle an isolated target",
      withdrawing:
        squad.definition.category === "modern"
          ? "began an orderly break contact"
          : "withdrew from a distant threat",
      regrouping: "regrouped around its formation anchor",
      charging: "committed to a short coordinated assault",
    };
    events.push({
      time,
      tick,
      type: "major_alert",
      squadId: squad.id,
      armyId: squad.armyId,
      position: squad.anchor,
      message: `${squad.definition.displayName} squad ${label[phase]}.`,
    });
  }
};

const pointAwayFrom = (
  origin: Vec3,
  threat: Vec3,
  distance: number,
  terrain: RuntimeTerrain,
): Vec3 => {
  const dx = origin.x - threat.x;
  const dz = origin.z - threat.z;
  const length = Math.sqrt(dx * dx + dz * dz) || 1;
  return clampToTerrain(terrain, {
    x: origin.x + (dx / length) * distance,
    y: origin.y,
    z: origin.z + (dz / length) * distance,
  });
};

const flankWaypointFor = (
  squad: SquadRuntime,
  snapshot: SquadSnapshot,
  objective: SquadSnapshot,
  preferredRange: number,
  terrain: RuntimeTerrain,
): Vec3 => {
  const dx = objective.centroid.x - snapshot.centroid.x;
  const dz = objective.centroid.z - snapshot.centroid.z;
  const length = Math.sqrt(dx * dx + dz * dz) || 1;
  const forwardX = dx / length;
  const forwardZ = dz / length;
  const flankDistance = 18 + squad.aiProfile.flankPreference * 42;
  const standOff = Math.max(18, preferredRange);
  return clampToTerrain(terrain, {
    x: objective.centroid.x - forwardX * standOff - forwardZ * squad.flankSide * flankDistance,
    y: objective.centroid.y,
    z: objective.centroid.z - forwardZ * standOff + forwardX * squad.flankSide * flankDistance,
  });
};

const updateSquadTactics = (
  squads: Map<string, SquadRuntime>,
  units: SimUnit[],
  terrain: RuntimeTerrain,
  time: number,
  tick: number,
  events: BattleEvent[],
): Map<string, SquadSnapshot> => {
  const snapshots = buildSquadSnapshots(squads, units, terrain, time);
  for (const squad of [...squads.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const snapshot = snapshots.get(squad.id)!;
    if (snapshot.effectiveMemberIndexes.length === 0) {
      continue;
    }
    const objective = selectSquadObjective(squad, snapshot, snapshots);
    if (!objective) {
      setTacticalPhase(squad, "holding", tick, time, events);
      continue;
    }
    squad.objectiveSquadId = objective.id;
    squad.facingPoint = objective.centroid;
    const distance = distance2(snapshot.centroid, objective.centroid);
    const chargeGate = chargeGateFor(squad);
    const profile = squad.aiProfile;
    const hasRanged = snapshot.hasRanged;
    const preferredRange = preferredSquadRange(squad, snapshot);
    const minimumRange = preferredRange * 0.62;
    const maximumRange = preferredRange * 1.15;
    const objectiveVisible = hasLineOfSight(terrain, snapshot.centroid, objective.centroid);
    const defensiveCounterchargeRange = squad.unitTypeId === "african_elephant" ? 72 : 55;
    if (
      profile.tactics.maneuver === "defend" &&
      squad.committedCharge &&
      distance > defensiveCounterchargeRange * 1.15
    ) {
      squad.committedCharge = false;
    }
    const orderedBreakContact =
      squad.definition.category === "modern" && snapshot.casualtyRatio >= 0.6;
    let nextPhase: TacticalPhase;

    if (squad.committedCharge) {
      nextPhase = distance <= chargeGate * 0.55 ? "engaging" : "charging";
    } else if (orderedBreakContact) {
      nextPhase = "withdrawing";
    } else if (profile.tactics.maneuver === "defend") {
      const isElephant = squad.unitTypeId === "african_elephant";
      const avoidRange = isElephant ? 64 : 48;
      if (
        (snapshot.underAttack && distance <= defensiveCounterchargeRange) ||
        distance <= chargeGate
      ) {
        squad.committedCharge = true;
        nextPhase = "charging";
      } else if (snapshot.underAttack) {
        nextPhase = "withdrawing";
      } else if (isElephant && snapshot.averageSlotError > squad.formation.spacing * 1.8) {
        nextPhase = "regrouping";
      } else if (distance < avoidRange) {
        nextPhase = "withdrawing";
      } else {
        nextPhase = "holding";
      }
    } else if (!hasRanged || profile.tactics.rangePolicy === "close") {
      const targetIsWeak = objective.casualtyRatio >= 0.25 || objective.averageSuppression >= 42;
      const warlordCommit =
        squad.unitTypeId === "dark_space_warlord" && targetIsWeak && distance <= 30;
      const coordinatedCommit =
        profile.tactics.chargePolicy !== "last_resort" && distance <= chargeGate;
      if (warlordCommit || coordinatedCommit) {
        squad.committedCharge = true;
        nextPhase = "charging";
      } else if (profile.tactics.maneuver === "encircle") {
        if (distance <= chargeGate * 1.35) {
          squad.committedCharge = true;
          nextPhase = "charging";
        } else {
          nextPhase = "encircling";
        }
      } else if (profile.tactics.maneuver === "flank") {
        nextPhase = "flanking";
      } else if (
        !squad.formationBroken &&
        snapshot.averageSlotError > squad.formation.spacing * 2.6 &&
        distance > chargeGate * 2
      ) {
        nextPhase = "regrouping";
      } else {
        nextPhase = "advancing";
      }
    } else if (distance < minimumRange) {
      nextPhase = "withdrawing";
    } else if (distance > maximumRange || !objectiveVisible) {
      if (profile.tactics.maneuver === "bounding") {
        nextPhase = "bounding";
      } else if (profile.tactics.maneuver === "flank") {
        nextPhase = "flanking";
      } else {
        nextPhase = "advancing";
      }
    } else if (
      profile.tactics.maneuver === "flank" &&
      Math.abs(snapshot.centroid.z - objective.centroid.z) < 18 + profile.flankPreference * 24
    ) {
      nextPhase = "flanking";
    } else {
      nextPhase = "holding";
    }

    const previousPhase = squad.phase;
    setTacticalPhase(squad, nextPhase, tick, time, events);
    const representative = units[snapshot.effectiveMemberIndexes[0]!]!;
    const anchorStep = movementSpeed(representative, terrain) * TICK_SECONDS;
    if (nextPhase === "advancing") {
      squad.anchor = moveTowardOpen(
        terrain,
        squad.anchor,
        objective.centroid,
        anchorStep * (squad.unitTypeId === "combat_android" ? 0.52 : 0.6),
      );
    } else if (nextPhase === "bounding") {
      const activeTeamIndexes = snapshot.effectiveMemberIndexes.filter(
        (index) => units[index]!.maneuverTeam === squad.activeManeuverTeam,
      );
      const averageTeamSlotError =
        activeTeamIndexes.reduce(
          (total, index) =>
            total +
            distance2(units[index]!.position, formationPositionFor(units[index]!, squad, terrain)),
          0,
        ) / Math.max(1, activeTeamIndexes.length);
      const boundTicks = squad.unitTypeId === "us_marine" ? 8 : 10;
      const teamReady =
        activeTeamIndexes.length === 0 ||
        averageTeamSlotError <= Math.max(2.2, squad.formation.spacing * 0.7);
      if (previousPhase !== "bounding" || (teamReady && tick - squad.lastBoundTick >= boundTicks)) {
        if (previousPhase === "bounding") {
          squad.activeManeuverTeam = squad.activeManeuverTeam === 0 ? 1 : 0;
        }
        squad.lastBoundTick = tick;
        const boundDistance = squad.unitTypeId === "us_marine" ? 9 : 7;
        const boundTarget = objectiveVisible
          ? objective.centroid
          : clampToTerrain(terrain, {
              x: objective.centroid.x,
              y: objective.centroid.y,
              z: objective.centroid.z + squad.flankSide * 16,
            });
        squad.anchor = moveTowardOpen(terrain, squad.anchor, boundTarget, boundDistance);
      }
    } else if (nextPhase === "flanking") {
      squad.anchor = moveTowardOpen(
        terrain,
        squad.anchor,
        flankWaypointFor(squad, snapshot, objective, preferredRange, terrain),
        anchorStep * 0.84,
      );
    } else if (nextPhase === "withdrawing") {
      squad.anchor = moveTowardOpen(
        terrain,
        squad.anchor,
        pointAwayFrom(squad.anchor, objective.centroid, 20, terrain),
        anchorStep * 0.88,
      );
    } else if (nextPhase === "regrouping" && previousPhase !== "regrouping") {
      squad.anchor = snapshot.centroid;
    }
  }
  return snapshots;
};

const meleeReachFor = (unit: SimUnit): number =>
  unit.weaponRuntimes.reduce((best, runtime) => Math.max(best, runtime.weapon.meleeReach), 0);

const encirclePositionFor = (
  unit: SimUnit,
  squad: SquadRuntime,
  objective: SquadSnapshot,
  terrain: RuntimeTerrain,
): Vec3 => {
  const dx = objective.centroid.x - unit.position.x;
  const dz = objective.centroid.z - unit.position.z;
  const length = Math.sqrt(dx * dx + dz * dz) || 1;
  const forwardX = dx / length;
  const forwardZ = dz / length;
  const localSide = unit.squadOrdinal % 2 === 0 ? squad.flankSide : -squad.flankSide;
  const separation = 5 + (unit.squadOrdinal % 3) * 2.2;
  return clampToTerrain(terrain, {
    x: objective.centroid.x - forwardX * 3 - forwardZ * localSide * separation,
    y: objective.centroid.y,
    z: objective.centroid.z - forwardZ * 3 + forwardX * localSide * separation,
  });
};

const tacticalDirectiveFor = (
  unit: SimUnit,
  squad: SquadRuntime,
  snapshots: Map<string, SquadSnapshot>,
  contactTarget: SimUnit | undefined,
  terrain: RuntimeTerrain,
  coverReservations: CoverReservations,
): TacticalDirective => {
  const objective = squad.objectiveSquadId ? snapshots.get(squad.objectiveSquadId) : undefined;
  if (!objective || squad.phase !== "holding") {
    releaseCoverReservation(unit, coverReservations);
  }
  const formationDestination = formationPositionFor(unit, squad, terrain);
  if (!objective) {
    return { moveFirst: false, mayFire: false, speedModifier: 1, action: "waiting" };
  }
  if (squad.phase === "bounding") {
    if (unit.maneuverTeam !== squad.activeManeuverTeam) {
      return { moveFirst: false, mayFire: true, speedModifier: 1, action: "waiting" };
    }
    if (
      distance2(unit.position, formationDestination) <= Math.max(1.4, squad.formation.spacing * 0.4)
    ) {
      return { moveFirst: false, mayFire: true, speedModifier: 1, action: "waiting" };
    }
    return {
      destination: formationDestination,
      moveFirst: true,
      mayFire: false,
      speedModifier: squad.unitTypeId === "us_marine" ? 0.96 : 0.82,
      action: "repositioning",
    };
  }
  if (squad.phase === "encircling") {
    return {
      destination: encirclePositionFor(unit, squad, objective, terrain),
      moveFirst: true,
      mayFire: false,
      speedModifier: 0.9,
      action: "repositioning",
    };
  }
  if (squad.phase === "flanking" || squad.phase === "withdrawing") {
    const arrived =
      distance2(unit.position, formationDestination) <=
      Math.max(1.4, squad.formation.spacing * 0.4);
    const canShootWhileMoving =
      hasUsableRangedWeapon(unit) &&
      (squad.phase === "withdrawing" || unit.definition.id === "powered_armor_champion");
    if (arrived) {
      return { moveFirst: false, mayFire: true, speedModifier: 1, action: "waiting" };
    }
    return {
      destination: formationDestination,
      moveFirst: !canShootWhileMoving,
      mayFire: canShootWhileMoving,
      speedModifier: squad.unitTypeId === "powered_armor_champion" ? 1.12 : 0.88,
      action: "repositioning",
    };
  }
  if (squad.phase === "regrouping") {
    if (
      distance2(unit.position, formationDestination) <= Math.max(1.4, squad.formation.spacing * 0.4)
    ) {
      return { moveFirst: false, mayFire: true, speedModifier: 1, action: "waiting" };
    }
    return {
      destination: formationDestination,
      moveFirst: true,
      mayFire: false,
      speedModifier: 0.72,
      action: "repositioning",
    };
  }
  if (squad.phase === "charging") {
    const destination = contactTarget?.position ?? objective.centroid;
    const atMelee =
      contactTarget !== undefined &&
      distance2(unit.position, contactTarget.position) <= meleeReachFor(unit) + 0.3;
    return {
      destination,
      moveFirst: !atMelee,
      mayFire: atMelee,
      speedModifier: 1.08,
      action: "charging",
    };
  }
  if (squad.phase === "engaging") {
    return {
      destination: contactTarget?.position ?? objective.centroid,
      moveFirst: false,
      mayFire: true,
      speedModifier: 1,
      action: "advancing",
    };
  }
  if (squad.phase === "holding") {
    const canSeekCover =
      unit.aiProfile.coverSeeking > 0.4 &&
      hasUsableRangedWeapon(unit) &&
      terrain.coverNodes.length > 0 &&
      distance2(unit.position, objective.centroid) < 260;
    if (canSeekCover) {
      let cover = unit.desiredCoverNodeId
        ? coverReservations.nodeById.get(unit.desiredCoverNodeId)
        : undefined;
      if (cover && !coverProtectsFrom(cover, objective.centroid)) {
        releaseCoverReservation(unit, coverReservations);
        unit.coverQuality = 0;
        cover = undefined;
      }
      if (!cover && unit.coverQuality < 0.15) {
        const candidate = nearestCover(
          terrain,
          unit.position,
          objective.centroid,
          24 + unit.aiProfile.coverSeeking * 30,
          (node) => coverIsAvailable(node, coverReservations),
        );
        if (candidate && reserveCover(unit, candidate, coverReservations)) {
          cover = candidate;
        }
      }
      if (cover && distance2(unit.position, cover.position) > 2.2) {
        return {
          destination: cover.position,
          moveFirst: true,
          mayFire: false,
          speedModifier: 0.84,
          action: "repositioning",
        };
      }
      if (cover) {
        unit.coverQuality = clamp(cover.coverQuality, 0, 0.85);
      }
    } else {
      releaseCoverReservation(unit, coverReservations);
    }
    return { moveFirst: false, mayFire: true, speedModifier: 1, action: "waiting" };
  }
  const closeApproach = unit.aiProfile.tactics.rangePolicy === "close";
  const direct = unit.aiProfile.tactics.maneuver === "direct" || squad.formationBroken;
  const rangedSkirmish = hasUsableRangedWeapon(unit) && unit.definition.id === "samurai";
  return {
    destination: direct ? objective.centroid : formationDestination,
    moveFirst: !closeApproach && !rangedSkirmish,
    mayFire: closeApproach || rangedSkirmish,
    speedModifier: closeApproach ? 0.82 : 0.78,
    action: rangedSkirmish ? "repositioning" : "advancing",
  };
};

const applyTacticalMovement = (
  unit: SimUnit,
  squad: SquadRuntime,
  directive: TacticalDirective,
  terrain: RuntimeTerrain,
): void => {
  if (!directive.destination) {
    unit.currentAction = directive.action;
    unit.rotationY = headingTo(unit.position, squad.facingPoint);
    return;
  }
  const speed = movementSpeed(unit, terrain) * TICK_SECONDS * directive.speedModifier;
  unit.position = moveTowardOpen(terrain, unit.position, directive.destination, speed);
  unit.rotationY = headingTo(unit.position, squad.facingPoint);
  unit.coverQuality = Math.max(0, unit.coverQuality - 0.02);
  unit.currentAction = directive.action;
};

const STAMINA_DELTA_BY_ACTION: Partial<Record<UnitAction, number>> = {
  charging: -2.4,
  melee: -1.6,
  routing: -1.2,
  advancing: -0.55,
};

const updateStamina = (unit: SimUnit): void => {
  const delta = STAMINA_DELTA_BY_ACTION[unit.currentAction] ?? 1;
  unit.stamina = quantize(clamp(unit.stamina + delta * TICK_SECONDS, 0, 100), 0.01);
};

const fleeFromBattle = (unit: SimUnit, units: SimUnit[], terrain: RuntimeTerrain): void => {
  unit.currentAction = "routing";
  unit.coverQuality = Math.max(0, unit.coverQuality - 0.02);
  const halfX = terrain.definition.size.x / 2 - 6;
  const homeX = unit.armyId === "A" ? -halfX : halfX;
  const enemy = findNearestActiveEnemy(unit, units);
  if (Math.abs(unit.position.x - homeX) < 3) {
    if (enemy) {
      unit.rotationY = headingTo(unit.position, enemy.position);
    }
    return;
  }
  const awayZ = enemy ? unit.position.z - enemy.position.z : 0;
  const fleeTarget = clampToTerrain(terrain, {
    x: homeX,
    y: unit.position.y,
    z: unit.position.z + Math.sign(awayZ) * 14,
  });
  const speed = movementSpeed(unit, terrain) * TICK_SECONDS * 1.08;
  unit.position = moveTowardOpen(terrain, unit.position, fleeTarget, speed);
  unit.rotationY = headingTo(unit.position, fleeTarget);
};

const processUnit = (
  unit: SimUnit,
  units: SimUnit[],
  squads: Map<string, SquadRuntime>,
  snapshots: Map<string, SquadSnapshot>,
  terrain: RuntimeTerrain,
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
  rngs: RngStreams,
  wasCombatEffectiveAtTickStart: boolean,
  coverReservations: CoverReservations,
): void => {
  const wasDeadAtTurnStart = unit.healthState === "dead";
  const suppressionRecovery = 2.2 * (1 + unit.definition.suppressionResistance / 140);
  unit.suppression = quantize(
    clamp(unit.suppression - suppressionRecovery * TICK_SECONDS, 0, 100),
    0.01,
  );
  if (unit.moraleState === "shaken" && unit.suppression < 12 && time - unit.lastDamageTime > 12) {
    unit.morale = clamp(unit.morale + 0.25, 0, 100);
    if (unit.morale > 52) {
      unit.moraleState = "steady";
    }
  }
  if (
    unit.moraleState === "routing" &&
    canAct(unit) &&
    unit.suppression < 10 &&
    time - unit.lastDamageTime > 10
  ) {
    unit.morale = clamp(unit.morale + 0.4, 0, 100);
    if (unit.morale > 55) {
      unit.moraleState = "shaken";
      unit.currentAction = "waiting";
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        actorUnitId: unit.id,
        squadId: unit.squadId,
        armyId: unit.armyId,
        position: unit.position,
        message: `${unit.definition.displayName} rallied and rejoined the fight.`,
      });
    }
  }
  if (isAlive(unit)) {
    applyBleeding(unit, time, events, metrics);
    updateStamina(unit);
  }
  if (!wasCombatEffectiveAtTickStart && !canAct(unit)) {
    releaseCoverReservation(unit, coverReservations);
    if (unit.healthState === "downed") {
      unit.currentAction = "downed";
    }
    if (unit.healthState === "dead") {
      unit.currentAction = "dead";
    }
    return;
  }
  if (unit.moraleState === "routing") {
    releaseCoverReservation(unit, coverReservations);
    fleeFromBattle(unit, units, terrain);
    if (wasDeadAtTurnStart) {
      unit.currentAction = "dead";
    }
    return;
  }
  updateReloads(unit, time, metrics);
  const squad = squads.get(unit.squadId)!;
  const target = findTarget(unit, units, terrain, squad.objectiveSquadId);
  const contactTarget = target ?? findNearestActiveEnemy(unit, units);
  unit.targetUnitIndex = contactTarget?.index;
  const directive = tacticalDirectiveFor(
    unit,
    squad,
    snapshots,
    contactTarget,
    terrain,
    coverReservations,
  );
  if (directive.moveFirst) {
    applyTacticalMovement(unit, squad, directive, terrain);
    if (wasDeadAtTurnStart) {
      unit.currentAction = "dead";
    }
    return;
  }
  if (target && directive.mayFire) {
    const distance = distance2(unit.position, target.position);
    const nearbyFear = target.definition.fear + target.fearBoost;
    if (nearbyFear > 30 && distance < 34) {
      metrics.fearEvents += nearbyFear > 60 ? 1 : 0;
      applyMoraleLoss(unit, nearbyFear * 0.012, time, events, metrics);
    }
    const weapon = chooseWeapon(unit, target, units, distance, time);
    if (weapon) {
      const fired = fireWeapon(unit, target, weapon, units, terrain, time, events, metrics, rngs);
      if (fired) {
        if (weapon.weapon.rangeMax > 2 && distance <= weapon.weapon.rangeEffective) {
          metrics.effectiveRangeTicks[unit.armyId] += 1;
          metrics.effectiveRangeSum[unit.armyId] += distance;
          metrics.effectiveRangeSamples[unit.armyId] += 1;
        }
        if (unit.coverQuality > 0.15 && weapon.weapon.rangeMax > 2) {
          metrics.coverFireTicks[unit.armyId] += 1;
        }
        if (wasDeadAtTurnStart) {
          unit.currentAction = "dead";
        }
        return;
      }
    }
  }
  applyTacticalMovement(unit, squad, directive, terrain);
  if (wasDeadAtTurnStart) {
    unit.currentAction = "dead";
  }
};

const updateSpatialFormationCohesion = (
  squads: Map<string, SquadRuntime>,
  units: SimUnit[],
  terrain: RuntimeTerrain,
): void => {
  for (const squad of squads.values()) {
    const modernDispersedPosture =
      squad.definition.category === "modern" &&
      squad.memberIndexes.some(
        (index) =>
          isCombatEffective(units[index]!) &&
          (units[index]!.currentAction === "repositioning" ||
            units[index]!.desiredCoverNodeId !== undefined ||
            units[index]!.coverQuality > 0.15),
      );
    const phaseTolerance =
      squad.phase === "bounding"
        ? 4
        : squad.phase === "encircling" || squad.phase === "engaging"
          ? 5
          : squad.phase === "charging"
            ? 3
            : squad.phase === "flanking" || squad.phase === "withdrawing"
              ? 2.4
              : modernDispersedPosture
                ? 6
                : 1;
    const tolerance =
      Math.max(squad.formation.spacing * 1.8, squad.definition.size * 2.4) * phaseTolerance;
    for (const index of squad.memberIndexes) {
      const unit = units[index]!;
      if (!isCombatEffective(unit) || squad.formationBroken) {
        unit.isInFormation = false;
        if (!isCombatEffective(unit)) {
          unit.formationCohesion = 0;
        }
        continue;
      }
      const slotError = distance2(unit.position, formationPositionFor(unit, squad, terrain));
      const spatialScore = clamp(
        96 * squad.formation.cohesionModifier - (slotError / Math.max(0.1, tolerance)) * 42,
        0,
        100,
      );
      unit.formationCohesion = quantize(
        clamp(unit.formationCohesion * 0.72 + spatialScore * 0.28, 0, 100),
        0.01,
      );
      unit.isInFormation = slotError <= tolerance * 1.7 && unit.formationCohesion >= 42;
    }
  }
};

const updateFormationBreaks = (
  squads: Map<string, SquadRuntime>,
  units: SimUnit[],
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  for (const squad of squads.values()) {
    if (squad.formationBroken) {
      continue;
    }
    const squadUnits = units.filter((unit) => unit.squadId === squad.id);
    const effective = squadUnits.filter(isCombatEffective).length;
    const casualtyRatio = 1 - effective / Math.max(1, squad.initialCount);
    const averageCohesion =
      squadUnits.reduce((total, unit) => total + unit.formationCohesion, 0) /
      Math.max(1, squadUnits.length);
    if (casualtyRatio >= 0.45 || averageCohesion < 38) {
      squad.formationBroken = true;
      metrics.formationBreaks += 1;
      for (const unit of squadUnits) {
        unit.isInFormation = false;
        unit.formationCohesion = clamp(unit.formationCohesion * 0.52, 0, 100);
        applyMoraleLoss(unit, 8, time, events, metrics);
      }
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "formation_break",
        squadId: squad.id,
        armyId: squad.armyId,
        message: `${squad.armyId === "A" ? "Army A" : "Army B"} formation is breaking.`,
      });
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        squadId: squad.id,
        armyId: squad.armyId,
        message: `${squad.armyId === "A" ? "Army A" : "Army B"} formation is breaking.`,
      });
    }
  }
};

const battleProgressSignature = (units: SimUnit[]): string =>
  units
    .map((unit) =>
      [
        unit.id,
        unit.healthState,
        unit.moraleState === "routing" ? "routing" : "not_routing",
        unit.bleedingState,
        quantize(unit.position.x, 1),
        quantize(unit.position.z, 1),
        Object.entries(unit.ammo)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([weaponId, amount]) => `${weaponId}:${amount}`)
          .join(","),
      ].join(":"),
    )
    .join("|");

const battleTacticalProgressSignature = (units: SimUnit[]): string =>
  units
    .map((unit) =>
      [
        unit.id,
        unit.healthState,
        unit.moraleState === "routing" ? "routing" : "not_routing",
        unit.bleedingState,
        Object.entries(unit.ammo)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([weaponId, amount]) => `${weaponId}:${amount}`)
          .join(","),
      ].join(":"),
    )
    .join("|");

const meaningfulProgressEventCount = (events: BattleEvent[]): number =>
  events.filter((event) => event.type !== "major_alert" && event.type !== "melee_attack").length;

const closestContestingDistance = (units: SimUnit[]): number => {
  const armyA = units.filter((unit) => unit.armyId === "A" && isCombatEffective(unit));
  const armyB = units.filter((unit) => unit.armyId === "B" && isCombatEffective(unit));
  if (armyA.length === 0 || armyB.length === 0) {
    return 0;
  }
  let closest = Number.POSITIVE_INFINITY;
  for (const unitA of armyA) {
    for (const unitB of armyB) {
      closest = Math.min(closest, distance2(unitA.position, unitB.position));
    }
  }
  return quantize(closest, 0.1);
};

const isFightingUnit = (unit: SimUnit): boolean =>
  isCombatEffective(unit) && unit.moraleState !== "routing";

const evaluateOutcome = (units: SimUnit[], time: number): BattleOutcome | undefined => {
  const livingA = hasLivingArmy(units, "A");
  const livingB = hasLivingArmy(units, "B");
  if (!livingA && !livingB) {
    return {
      kind: "draw",
      reason: `Mutual elimination at ${quantize(time, 0.1)} seconds.`,
    };
  }
  if (!livingA) {
    return { kind: "army_b_victory", reason: "Army A has no living units." };
  }
  if (!livingB) {
    return { kind: "army_a_victory", reason: "Army B has no living units." };
  }
  const fightingA = units.some((unit) => unit.armyId === "A" && isFightingUnit(unit));
  const fightingB = units.some((unit) => unit.armyId === "B" && isFightingUnit(unit));
  if (!fightingA && !fightingB) {
    return {
      kind: "draw",
      reason: `Both armies lost all combat-effective units at ${quantize(time, 0.1)} seconds.`,
    };
  }
  if (!fightingA) {
    return {
      kind: "army_b_victory",
      reason: "Army A has no combat-effective units left; its survivors are routed or down.",
    };
  }
  if (!fightingB) {
    return {
      kind: "army_a_victory",
      reason: "Army B has no combat-effective units left; its survivors are routed or down.",
    };
  }
  const canAffect = (armyId: ArmyId): boolean =>
    units
      .filter((unit) => unit.armyId === armyId && isFightingUnit(unit))
      .some((unit) =>
        unit.weaponRuntimes.some(
          (runtime) =>
            runtime.weapon.meleeReach > 0 ||
            runtime.ammoRemaining > 0 ||
            runtime.weapon.type === "telekinetic",
        ),
      );
  if (!canAffect("A") && !canAffect("B")) {
    return {
      kind: "stalemate",
      reason: "Neither surviving army has a viable means to affect the other.",
    };
  }
  return undefined;
};

const normalizeTerminalActions = (units: SimUnit[]): void => {
  for (const unit of units) {
    if (unit.healthState === "dead") {
      unit.currentAction = "dead";
    } else if (unit.healthState === "downed") {
      unit.currentAction = "downed";
    }
  }
};

const packSample = (units: SimUnit[], time: number) => ({
  time: quantize(time, 0.01),
  unitState: units.flatMap((unit) => [
    quantize(unit.position.x, 0.01),
    quantize(unit.position.y, 0.01),
    quantize(unit.position.z, 0.01),
    quantize(unit.rotationY, 0.001),
    quantize(unit.health, 0.01),
    quantize(unit.morale, 0.01),
    healthStateCode[unit.healthState],
    moraleStateCode[unit.moraleState],
    actionCode[unit.currentAction],
    quantize(unit.formationCohesion, 0.01),
  ]),
});

const cloneFinalUnit = (unit: SimUnit): UnitFinalState => ({
  index: unit.index,
  id: unit.id,
  armyId: unit.armyId,
  squadId: unit.squadId,
  unitTypeId: unit.unitTypeId,
  position: quantizeVec3(unit.position),
  rotationY: quantize(unit.rotationY, 0.001),
  velocity: quantizeVec3(unit.velocity),
  healthState: unit.healthState,
  moraleState: unit.moraleState,
  bleedingState: unit.bleedingState,
  health: quantize(unit.health, 0.01),
  morale: quantize(unit.morale, 0.01),
  stamina: quantize(unit.stamina, 0.01),
  suppression: quantize(unit.suppression, 0.01),
  ammo: Object.fromEntries(
    Object.entries(unit.ammo).map(([key, value]) => [key, Math.max(0, value)]),
  ),
  currentWeaponId: unit.currentWeaponId,
  wounds: unit.wounds,
  targetUnitIndex: unit.targetUnitIndex,
  currentAction: unit.currentAction,
  isInFormation: unit.isInFormation,
  formationCohesion: quantize(unit.formationCohesion, 0.01),
  timeDowned: unit.timeDowned,
  timeOfDeath: unit.timeOfDeath,
  deathCause: unit.deathCause,
  kills: unit.kills,
});

const buildArmyReport = (
  armyId: ArmyId,
  units: UnitFinalState[],
  registry: ContentRegistry,
  metrics: SimulationMetrics,
) => {
  const armyUnits = units.filter((unit) => unit.armyId === armyId);
  const casualtiesByCause = emptyCasualtySummary();
  for (const unit of armyUnits) {
    if (unit.healthState === "dead" && unit.deathCause) {
      casualtiesByCause[unit.deathCause] += 1;
    }
    if (isRoutedSurvivor(unit)) {
      casualtiesByCause.rout_combat_ineffective += 1;
    }
  }
  const metricByWeapon = new Map(
    [...metrics.ammo.values()]
      .filter((metric) => metric.armyId === armyId)
      .map((metric) => [metric.weaponId, metric]),
  );
  const ammoWeaponIds = new Set([
    ...metricByWeapon.keys(),
    ...armyUnits.flatMap((unit) => Object.keys(unit.ammo)),
  ]);
  const ammo = [...ammoWeaponIds]
    .map((weaponId) => registry.weaponMap.get(weaponId)!)
    .filter((weapon) => weapon.magazineSize > 0)
    .map((weapon) => {
      const metric = metricByWeapon.get(weapon.id);
      const ammoRemaining = armyUnits
        .filter((unit) => unit.healthState !== "dead")
        .reduce((total, unit) => total + (unit.ammo[weapon.id] ?? 0), 0);
      return {
        weaponId: weapon.id,
        displayName: weapon.displayName,
        shotsFired: metric?.shotsFired ?? 0,
        hits: metric?.hits ?? 0,
        hitRate: percent(metric?.hits ?? 0, metric?.shotsFired ?? 0),
        ammoRemaining,
        reloads: metric?.reloads ?? 0,
        explosivesUsed: metric?.explosivesUsed ?? 0,
        friendlyCasualties: metric?.friendlyCasualties ?? 0,
      };
    });
  return {
    armyId,
    startingUnits: armyUnits.length,
    survivors: armyUnits.filter((unit) => unit.healthState !== "dead").length,
    dead: armyUnits.filter((unit) => unit.healthState === "dead").length,
    wounded: armyUnits.filter(
      (unit) => unit.healthState === "wounded" || unit.healthState === "critically_wounded",
    ).length,
    routed: armyUnits.filter(isRoutedSurvivor).length,
    downed: armyUnits.filter((unit) => unit.healthState === "downed").length,
    casualtiesByCause,
    ammo,
  };
};

const buildKeyFactors = (
  outcome: BattleOutcome,
  units: UnitFinalState[],
  metrics: SimulationMetrics,
  terrain: RuntimeTerrain,
) => {
  const winner: ArmyId | undefined =
    outcome.kind === "army_a_victory" ? "A" : outcome.kind === "army_b_victory" ? "B" : undefined;
  const loser: ArmyId | undefined = winner ? oppositeArmy(winner) : undefined;
  const factors = [];
  if (metrics.firstMeleeContactTime !== undefined) {
    factors.push({
      label: "Casualties before first melee contact",
      value: `${metrics.casualtiesBeforeMelee} units`,
      evidence: `First melee contact occurred at ${formatKeyFactorNumber(
        quantize(metrics.firstMeleeContactTime, 0.1),
      )} seconds.`,
    });
  }
  if (winner) {
    const rangeTicks = metrics.effectiveRangeTicks[winner];
    if (rangeTicks > 0) {
      const averageRange = quantize(
        metrics.effectiveRangeSum[winner] / Math.max(1, metrics.effectiveRangeSamples[winner]),
        0.1,
      );
      factors.push({
        label: `Army ${winner} effective-range pressure`,
        value: `${rangeTicks} firing ticks`,
        evidence: `Average recorded engagement distance was ${formatKeyFactorNumber(
          averageRange,
        )} meters.`,
      });
    }
    if (metrics.coverFireTicks[winner] > 0) {
      factors.push({
        label: `Army ${winner} fire from cover`,
        value: `${metrics.coverFireTicks[winner]} ticks`,
        evidence: `${terrain.definition.displayName} generated cover nodes used during firing.`,
      });
    }
    if (loser) {
      const loserRouted = units.filter(
        (unit) => unit.armyId === loser && isRoutedSurvivor(unit),
      ).length;
      if (loserRouted > 0) {
        factors.push({
          label: `Army ${loser} morale loss`,
          value: `${loserRouted} routed units`,
          evidence: "Routed units counted as combat ineffective under the locked outcome rules.",
        });
      }
    }
  }
  if (metrics.formationBreaks > 0) {
    factors.push({
      label: "Formation cohesion failure",
      value: `${metrics.formationBreaks} breaks`,
      evidence: "Formation breaks removed cohesion benefits and triggered morale penalties.",
    });
  }
  if (metrics.fearEvents > 0) {
    factors.push({
      label: "Fear and shock effects",
      value: `${metrics.fearEvents} fear checks`,
      evidence: "Large animals or supernatural units applied recorded morale pressure.",
    });
  }
  if (factors.length === 0) {
    factors.push({
      label: "Attrition balance",
      value: "No single factor dominated",
      evidence: "Outcome followed aggregate health, morale, and ammunition state at termination.",
    });
  }
  return factors.slice(0, 5);
};

const buildReport = (
  setup: NormalizedBattleSetup,
  outcome: BattleOutcome,
  duration: number,
  finalUnits: UnitFinalState[],
  registry: ContentRegistry,
  terrain: RuntimeTerrain,
  metrics: SimulationMetrics,
  resultHash: string,
): BattleReport => {
  const armyA = buildArmyReport("A", finalUnits, registry, metrics);
  const armyB = buildArmyReport("B", finalUnits, registry, metrics);
  return {
    outcome,
    duration: quantize(duration, 0.01),
    terrain: terrain.definition.displayName,
    startingDistance: setup.startingDistance,
    seed: setup.seed,
    simulationVersion: setup.simulationVersion,
    contentVersion: setup.contentVersion,
    contentHash: setup.contentHash,
    resultHash,
    totalStartingUnits: finalUnits.length,
    totalSurvivors: finalUnits.filter((unit) => unit.healthState !== "dead").length,
    totalDead: finalUnits.filter((unit) => unit.healthState === "dead").length,
    totalWounded: finalUnits.filter(
      (unit) => unit.healthState === "wounded" || unit.healthState === "critically_wounded",
    ).length,
    totalRouted: finalUnits.filter(isRoutedSurvivor).length,
    armies: { A: armyA, B: armyB },
    morale: {
      firstRout: metrics.firstRout,
      armyCollapse: metrics.armyCollapse.A ?? metrics.armyCollapse.B,
      armyCollapses: (["A", "B"] as const).flatMap((armyId) =>
        metrics.armyCollapse[armyId] ? [metrics.armyCollapse[armyId]] : [],
      ),
      unitsRouted: finalUnits.filter(isRoutedSurvivor).length,
      formationBreaks: metrics.formationBreaks,
      fearEvents: metrics.fearEvents,
    },
    keyFactors: buildKeyFactors(outcome, finalUnits, metrics, terrain),
    metrics: {
      firstMeleeContactTime: metrics.firstMeleeContactTime ?? "none",
      casualtiesBeforeMelee: metrics.casualtiesBeforeMelee,
      armyAEffectiveRangeTicks: metrics.effectiveRangeTicks.A,
      armyBEffectiveRangeTicks: metrics.effectiveRangeTicks.B,
      armyACoverFireTicks: metrics.coverFireTicks.A,
      armyBCoverFireTicks: metrics.coverFireTicks.B,
      armyAPreventedDamage: quantize(metrics.preventedDamage.A, 0.1),
      armyBPreventedDamage: quantize(metrics.preventedDamage.B, 0.1),
    },
  };
};

const updateArmyAttrition = (units: SimUnit[], metrics: SimulationMetrics): void => {
  for (const armyId of ["A", "B"] as const) {
    let total = 0;
    let effective = 0;
    for (const unit of units) {
      if (unit.armyId !== armyId) {
        continue;
      }
      total += 1;
      if (isCombatEffective(unit)) {
        effective += 1;
      }
    }
    metrics.armyAttrition[armyId] = total === 0 ? 1 : quantize(1 - effective / total, 0.0001);
  }
};

const updateArmyCollapse = (
  units: SimUnit[],
  time: number,
  events: BattleEvent[],
  metrics: SimulationMetrics,
): void => {
  for (const armyId of ["A", "B"] as const) {
    if (metrics.armyCollapse[armyId]) {
      continue;
    }
    const armyUnits = units.filter(
      (unit) => unit.armyId === armyId && isCombatEffective(unit) && !hasNoMorale(unit),
    );
    if (armyUnits.length === 0) {
      continue;
    }
    const routing = armyUnits.filter((unit) => unit.moraleState === "routing").length;
    if (routing / armyUnits.length >= 0.65) {
      metrics.armyCollapse[armyId] = { armyId, time };
      events.push({
        time,
        tick: Math.round(time / TICK_SECONDS),
        type: "major_alert",
        armyId,
        message: `${armyId === "A" ? "Army A" : "Army B"} morale collapse.`,
      });
    }
  }
};

export const simulateBattle = (
  setup: NormalizedBattleSetup,
  registry: ContentRegistry,
): BattleResult => {
  const rngs = createRngStreams(`${setup.seed}:${setup.setupHash}`);
  const runtimeTerrain = generateRuntimeTerrain(setup, registry);
  const { units, squads } = createInitialState(setup, registry, runtimeTerrain);
  const metrics = createMetrics();
  const events: BattleEvent[] = [];
  const samples = [packSample(units, 0)];
  let outcome: BattleOutcome | undefined;
  let finalTick = 0;
  let lastProgressTick = 0;
  let lastProgressSignature = battleProgressSignature(units);
  let lastTacticalProgressTick = 0;
  let lastTacticalProgressSignature = battleTacticalProgressSignature(units);
  let lastProgressEventCount = meaningfulProgressEventCount(events);
  let bestContestingDistance = closestContestingDistance(units);

  for (let tick = 1; tick <= MAX_TICKS; tick += 1) {
    const time = quantize(tick * TICK_SECONDS, 0.01);
    finalTick = tick;
    const stableUnits = [...units].sort((a, b) => a.index - b.index);
    updateArmyAttrition(stableUnits, metrics);
    const tacticalSnapshots = updateSquadTactics(
      squads,
      stableUnits,
      runtimeTerrain,
      time,
      tick,
      events,
    );
    const tickStartEffective = new Set(
      stableUnits.filter(isCombatEffective).map((unit) => unit.id),
    );
    const coverReservations = buildCoverReservations(stableUnits, squads, runtimeTerrain);
    const eventCountBeforeTick = events.length;
    for (const unit of stableUnits) {
      processUnit(
        unit,
        stableUnits,
        squads,
        tacticalSnapshots,
        runtimeTerrain,
        time,
        events,
        metrics,
        rngs,
        tickStartEffective.has(unit.id),
        coverReservations,
      );
    }
    applyCasualtyShock(
      events
        .slice(eventCountBeforeTick)
        .filter((event) => event.type === "death" || event.type === "rout"),
      stableUnits,
      time,
      events,
      metrics,
    );
    updateSpatialFormationCohesion(squads, units, runtimeTerrain);
    updateFormationBreaks(squads, units, time, events, metrics);
    updateArmyCollapse(units, time, events, metrics);
    normalizeTerminalActions(units);
    if (tick % NO_PROGRESS_CHECK_TICKS === 0) {
      const currentProgressSignature = battleProgressSignature(units);
      const currentTacticalProgressSignature = battleTacticalProgressSignature(units);
      const currentContestingDistance = closestContestingDistance(units);
      const currentProgressEventCount = meaningfulProgressEventCount(events);
      const recordedCombatEvent = currentProgressEventCount !== lastProgressEventCount;
      const changedCombatState = currentTacticalProgressSignature !== lastTacticalProgressSignature;
      const moved = currentProgressSignature !== lastProgressSignature;
      const closedDistance = currentContestingDistance < bestContestingDistance - 1;
      if (recordedCombatEvent || changedCombatState || closedDistance || moved) {
        lastProgressTick = tick;
      }
      if (recordedCombatEvent || changedCombatState || closedDistance) {
        lastTacticalProgressTick = tick;
        lastTacticalProgressSignature = currentTacticalProgressSignature;
        lastProgressEventCount = currentProgressEventCount;
        bestContestingDistance = Math.min(bestContestingDistance, currentContestingDistance);
      }
      lastProgressSignature = currentProgressSignature;
    }
    if (tick % SAMPLE_TICKS === 0) {
      samples.push(packSample(units, time));
    }
    outcome = evaluateOutcome(units, time);
    if (
      !outcome &&
      (tick - lastProgressTick >= NO_MEANINGFUL_PROGRESS_TICKS ||
        tick - lastTacticalProgressTick >= NO_TACTICAL_PROGRESS_TICKS) &&
      hasCombatEffectiveArmy(units, "A") &&
      hasCombatEffectiveArmy(units, "B")
    ) {
      outcome = {
        kind: "stalemate",
        reason: "No meaningful battle progress; surviving armies could not establish contact.",
      };
    }
    if (outcome) {
      break;
    }
  }

  const duration = quantize(finalTick * TICK_SECONDS, 0.01);
  outcome ??= {
    kind: "stalemate",
    reason: "Maximum simulated duration reached without victory or draw.",
  };
  if (samples[samples.length - 1]?.time !== duration) {
    samples.push(packSample(units, duration));
  }
  const finalUnits = units.map(cloneFinalUnit).sort((a, b) => a.index - b.index);
  const timeline: BattleTimeline = {
    sampleInterval: SAMPLE_INTERVAL,
    unitIds: finalUnits.map((unit) => unit.id),
    unitMeta: finalUnits.map((unit) => ({
      id: unit.id,
      armyId: unit.armyId,
      squadId: unit.squadId,
      unitTypeId: unit.unitTypeId,
      formationId: units[unit.index]!.formation.id,
      loadoutId: units[unit.index]!.loadout.id,
    })),
    samples,
    events,
    duration,
  };
  const reportWithoutHash = buildReport(
    setup,
    outcome,
    duration,
    finalUnits,
    registry,
    runtimeTerrain,
    metrics,
    "",
  );
  const resultHash = hashObject({
    setup,
    outcome,
    finalUnits,
    timeline,
    reportTotals: {
      totalStartingUnits: reportWithoutHash.totalStartingUnits,
      totalSurvivors: reportWithoutHash.totalSurvivors,
      totalDead: reportWithoutHash.totalDead,
      totalWounded: reportWithoutHash.totalWounded,
      totalRouted: reportWithoutHash.totalRouted,
      armies: reportWithoutHash.armies,
    },
  });
  const report = buildReport(
    setup,
    outcome,
    duration,
    finalUnits,
    registry,
    runtimeTerrain,
    metrics,
    resultHash,
  );
  return {
    normalizedSetup: setup,
    outcome,
    resultHash,
    timeline,
    report,
    finalUnits,
    runtimeTerrain,
    warnings: runtimeTerrain.warnings,
  };
};
