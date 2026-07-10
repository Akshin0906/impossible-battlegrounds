import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bug,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clapperboard,
  Copy,
  Crosshair,
  Ellipsis,
  Gauge,
  Info,
  LocateFixed,
  MapIcon,
  MousePointer2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scan,
  Shield,
  Shuffle,
  SkipForward,
  Swords,
  Trash2,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Component,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  TIMELINE_STRIDE,
  type AmmoWeaponReport,
  type ArmyDraft,
  type ArmyId,
  type BattleResult,
  type BattleSetupDraft,
  type DeploymentRole,
  type SquadDraft,
} from "../domain/battle";
import { loadContentRegistry, type ContentRegistry } from "../domain/content";
import {
  combatEffectiveCount,
  DAMAGE_CAUSE_LABEL,
  formatTime,
  summarizeOutcome,
} from "../domain/report";
import { BattleScene } from "../render/BattleScene";
import type { CameraPresetId } from "../render/battleCamera";
import { allUnitStatesAt, unitStateAt } from "../render/timelinePlayer";
import {
  createDefaultSetup,
  performanceWarningForCount,
  totalUnitsInDraft,
  validateBattleSetupDraft,
} from "../simulation/normalizeSetup";
import { estimateVagueOdds } from "../simulation/odds";
import { TerrainPicker } from "./TerrainPicker";
import { UnitPicker } from "./UnitPicker";
import {
  WORKER_PROTOCOL_VERSION,
  type SimulationWorkerRequest,
  type SimulationWorkerResponse,
} from "../workers/workerProtocol";
import "../styles/main.css";

type Screen = "title" | "setup" | "loading" | "playback" | "report" | "error";

type LoadingState = {
  step: string;
  progress: number;
};

type SimulationError = {
  title: string;
  message: string;
  diagnostics: string[];
  developerDetail?: string;
};

type AppErrorBoundaryState = {
  error: Error | null;
  errorInfo: ErrorInfo | null;
};

type SelectMenuOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

const SIMULATION_TIMEOUT_MS = 60_000;

const developerDetailFor = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ""}` : String(error);

const roleLabels: Record<DeploymentRole, string> = {
  front: "Front",
  support: "Support",
  flank: "Flank",
};

const maneuverLabels: Record<ContentRegistry["aiProfiles"][number]["tactics"]["maneuver"], string> =
  {
    direct: "direct approach",
    cohesive: "formation movement",
    bounding: "alternating bounds",
    flank: "flanking movement",
    encircle: "encirclement",
    defend: "defensive response",
  };

const rangePolicyLabels: Record<
  ContentRegistry["aiProfiles"][number]["tactics"]["rangePolicy"],
  string
> = {
  close: "close contact",
  effective: "effective weapon range",
  standoff: "standoff range",
};

const reportNumberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

const reportPercentFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

const metricLabels: Record<string, string> = {
  firstMeleeContactTime: "First melee contact",
  casualtiesBeforeMelee: "Casualties before melee",
  armyAEffectiveRangeTicks: "Army A effective range",
  armyBEffectiveRangeTicks: "Army B effective range",
  armyACoverFireTicks: "Army A cover fire",
  armyBCoverFireTicks: "Army B cover fire",
  armyAPreventedDamage: "Army A prevented damage",
  armyBPreventedDamage: "Army B prevented damage",
};

const formatReportNumber = (value: number): string => reportNumberFormatter.format(value);

const formatHitRate = (value: number): string => `${reportPercentFormatter.format(value)}%`;

const formatMetricLabel = (key: string): string =>
  metricLabels[key] ?? key.replace(/([A-Z])/g, " $1").trim();

const formatMetricValue = (key: string, value: number | string): string => {
  if (key === "firstMeleeContactTime") {
    return typeof value === "number" ? formatTime(value) : "None";
  }

  if (typeof value === "number") {
    return formatReportNumber(value);
  }

  return value === "none" ? "None" : value;
};

const ammoStatsFor = (entry: AmmoWeaponReport) => [
  { label: "Shots", value: formatReportNumber(entry.shotsFired) },
  { label: "Hits", value: formatReportNumber(entry.hits) },
  { label: "Hit rate", value: formatHitRate(entry.hitRate), tone: "highlight" },
  { label: "Carried", value: formatReportNumber(entry.ammoRemaining) },
  { label: "Reloads", value: formatReportNumber(entry.reloads) },
  { label: "Explosives", value: formatReportNumber(entry.explosivesUsed) },
  { label: "Friendly casualties", value: formatReportNumber(entry.friendlyCasualties) },
];

const distanceOptions = [10, 25, 50, 100, 200, 300, 500];

const LOG_EVENT_TYPES = new Set([
  "death",
  "rout",
  "unit_down",
  "bleed_out",
  "explosion",
  "formation_break",
  "major_alert",
]);

const PLAYBACK_SPEEDS = [0.25, 1, 2, 4] as const;

const SCREEN_TITLES: Record<Screen, string> = {
  title: "Impossible Battlegrounds",
  setup: "Battle setup — Impossible Battlegrounds",
  loading: "Preparing battle — Impossible Battlegrounds",
  playback: "Battle playback — Impossible Battlegrounds",
  report: "Battle report — Impossible Battlegrounds",
  error: "Simulation error — Impossible Battlegrounds",
};

const NAVIGABLE_SCREENS = new Set<Screen>(["title", "setup", "playback", "report", "error"]);

const VISUALLY_HIDDEN_STYLE: CSSProperties = {
  border: 0,
  clip: "rect(0 0 0 0)",
  height: 1,
  margin: -1,
  overflow: "hidden",
  padding: 0,
  position: "absolute",
  whiteSpace: "nowrap",
  width: 1,
};

const humanizeIdentifier = (value: string): string => {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : value;
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable ||
    target.closest('[role="textbox"], [contenteditable]:not([contenteditable="false"])') !== null
  );
};

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const useMediaQuery = (query: string): boolean => {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
};

const createSeed = (): string => {
  const array = new Uint32Array(2);
  crypto.getRandomValues(array);
  return `${array[0]!.toString(16)}${array[1]!.toString(16)}`;
};

const createSquadId = (armyId: ArmyId, unitTypeId: string): string =>
  `${armyId}-${unitTypeId}-${crypto.randomUUID()}`;

const totalForArmy = (army: ArmyDraft): number =>
  army.squads.reduce((total, squad) => total + (Number.isFinite(squad.count) ? squad.count : 0), 0);

const defaultSquadForUnit = (
  registry: ContentRegistry,
  unitTypeId: string,
  armyId: ArmyId,
): SquadDraft => {
  const unit = registry.unitMap.get(unitTypeId)!;
  const loadout = registry.loadoutMap.get(unit.allowedLoadouts[0]!)!;
  return {
    id: createSquadId(armyId, unitTypeId),
    unitTypeId,
    count: unit.category === "fiction" ? 1 : unit.category === "animal" ? 5 : 10,
    loadoutId: loadout.id,
    formationId: unit.allowedFormations[0]!,
    deploymentRole: unit.defaultDeploymentRole,
    toggles: { ...loadout.toggles },
  };
};

const updateSquadForUnit = (
  registry: ContentRegistry,
  squad: SquadDraft,
  unitTypeId: string,
): SquadDraft => {
  const unit = registry.unitMap.get(unitTypeId)!;
  const loadout = registry.loadoutMap.get(unit.allowedLoadouts[0]!)!;
  return {
    ...squad,
    unitTypeId,
    loadoutId: loadout.id,
    formationId: unit.allowedFormations[0]!,
    deploymentRole: unit.defaultDeploymentRole,
    toggles: { ...loadout.toggles },
  };
};

const applyLoadout = (
  registry: ContentRegistry,
  squad: SquadDraft,
  loadoutId: string,
): SquadDraft => {
  const loadout = registry.loadoutMap.get(loadoutId)!;
  return { ...squad, loadoutId, toggles: { ...loadout.toggles } };
};

const SETUP_STORAGE_KEY = "impossible-battlegrounds.setup.v1";
const PLAYBACK_ONBOARDING_KEY = "impossible-battlegrounds.playback-onboarding.v1";

const hasSeenPlaybackOnboarding = (): boolean => {
  try {
    return window.localStorage.getItem(PLAYBACK_ONBOARDING_KEY) === "seen";
  } catch {
    return false;
  }
};

const markPlaybackOnboardingSeen = (): void => {
  try {
    window.localStorage.setItem(PLAYBACK_ONBOARDING_KEY, "seen");
  } catch {
    // Playback remains usable when browser storage is unavailable.
  }
};

type ScenarioPresetId = "classic" | "even-ranks" | "future-shock";

const scenarioPresets: Array<{
  id: ScenarioPresetId;
  label: string;
  description: string;
}> = [
  {
    id: "classic",
    label: "Classic upset",
    description: "100 Roman Legionaries vs 20 U.S. Army Infantry",
  },
  {
    id: "even-ranks",
    label: "Even ranks",
    description: "30 Medieval Knights vs 30 Samurai",
  },
  {
    id: "future-shock",
    label: "Future shock",
    description: "8 Powered Armor Champions vs 60 U.S. Marines",
  },
];

const describeArmy = (registry: ContentRegistry, army: ArmyDraft): string => {
  const total = totalForArmy(army);
  if (army.squads.length === 0) {
    return "No units";
  }
  if (army.squads.length === 1) {
    const unit = registry.unitMap.get(army.squads[0]!.unitTypeId);
    return `${total} × ${unit?.displayName ?? "units"}`;
  }
  return `${total} mixed units`;
};

const describeResultArmy = (
  registry: ContentRegistry,
  result: BattleResult,
  armyId: ArmyId,
): string => {
  const names = new Set(
    result.timeline.unitMeta
      .filter((unit) => unit.armyId === armyId)
      .map(
        (unit) =>
          registry.unitMap.get(unit.unitTypeId)?.displayName ?? humanizeIdentifier(unit.unitTypeId),
      ),
  );
  return names.size === 1 ? [...names][0]! : `Army ${armyId} mixed force`;
};

const describeSquad = (
  registry: ContentRegistry,
  result: BattleResult,
  squadId: string,
): string => {
  const meta = result.timeline.unitMeta.find((unit) => unit.squadId === squadId);
  const unit = meta ? registry.unitMap.get(meta.unitTypeId) : undefined;
  return unit ? `${unit.displayName} squad` : "Squad";
};

const humanizeArmyReferences = (value: string, armyALabel: string, armyBLabel: string): string =>
  value.replace(/\bArmy ([AB])\b/g, (_match, armyId: ArmyId) =>
    armyId === "A" ? armyALabel : armyBLabel,
  );

const createScenarioPreset = (
  registry: ContentRegistry,
  presetId: ScenarioPresetId,
): BattleSetupDraft => {
  if (presetId === "classic") {
    return createDefaultSetup(registry);
  }

  const createSquad = (armyId: ArmyId, unitTypeId: string, count: number): SquadDraft => ({
    ...defaultSquadForUnit(registry, unitTypeId, armyId),
    count,
  });

  if (presetId === "even-ranks") {
    return {
      seed: createSeed(),
      terrainId: "rocky_hills",
      startingDistance: 25,
      armyA: { squads: [createSquad("A", "medieval_knight", 30)] },
      armyB: { squads: [createSquad("B", "samurai", 30)] },
    };
  }

  return {
    seed: createSeed(),
    terrainId: "urban_blocks",
    startingDistance: 100,
    armyA: { squads: [createSquad("A", "powered_armor_champion", 8)] },
    armyB: { squads: [createSquad("B", "us_marine", 60)] },
  };
};

const loadStoredSetup = (registry: ContentRegistry): BattleSetupDraft => {
  try {
    const stored = window.localStorage.getItem(SETUP_STORAGE_KEY);
    if (!stored) {
      return createDefaultSetup(registry);
    }
    const parsed = JSON.parse(stored) as BattleSetupDraft;
    return validateBattleSetupDraft(parsed, registry).length === 0
      ? parsed
      : createDefaultSetup(registry);
  } catch {
    return createDefaultSetup(registry);
  }
};

const copyTextToClipboard = async (text: string): Promise<void> => {
  if (!navigator.clipboard) {
    throw new Error("Clipboard API is unavailable.");
  }
  await navigator.clipboard.writeText(text);
};

const squadDiagnostics = (registry: ContentRegistry, squad: SquadDraft): string[] => {
  const diagnostics: string[] = [];
  const unit = registry.unitMap.get(squad.unitTypeId);
  if (!unit) {
    diagnostics.push(`Unknown unit '${squad.unitTypeId}'`);
    return diagnostics;
  }
  if (!Number.isInteger(squad.count) || squad.count < 1 || squad.count > 2000) {
    diagnostics.push(`${unit.displayName} count must be between 1 and 2000`);
  }
  if (!unit.allowedLoadouts.includes(squad.loadoutId)) {
    diagnostics.push(`${unit.displayName} cannot use loadout '${squad.loadoutId}'`);
  }
  if (!unit.allowedFormations.includes(squad.formationId)) {
    diagnostics.push(`${unit.displayName} cannot use formation '${squad.formationId}'`);
  }
  if (!["front", "support", "flank"].includes(squad.deploymentRole)) {
    diagnostics.push(`${unit.displayName} has invalid deployment role '${squad.deploymentRole}'`);
  }
  return diagnostics;
};

const DiagnosticsList = ({
  diagnostics,
  id,
  compact = false,
}: {
  diagnostics: string[];
  id?: string;
  compact?: boolean;
}) => {
  if (diagnostics.length === 0) {
    return null;
  }
  return (
    <div
      className={compact ? "diagnostics diagnostics-compact" : "diagnostics"}
      id={id}
      role="alert"
    >
      <AlertTriangle size={16} />
      <ul>
        {diagnostics.map((diagnostic) => (
          <li key={diagnostic}>{diagnostic}</li>
        ))}
      </ul>
    </div>
  );
};

const CopySeedButton = ({
  seed,
  iconOnly = false,
  className,
}: {
  seed: string;
  iconOnly?: boolean;
  className?: string;
}) => {
  const [status, setStatus] = useState("");
  const timeoutRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timeoutRef.current !== undefined) {
        window.clearTimeout(timeoutRef.current);
      }
    },
    [],
  );

  const handleCopy = async () => {
    if (timeoutRef.current !== undefined) {
      window.clearTimeout(timeoutRef.current);
    }
    try {
      await copyTextToClipboard(seed);
      setStatus("Seed copied");
    } catch {
      setStatus("Copy failed");
    }
    timeoutRef.current = window.setTimeout(() => {
      setStatus("");
      timeoutRef.current = undefined;
    }, 2200);
  };

  return (
    <span className="copy-seed-control">
      <button
        aria-label={`Copy seed ${seed}`}
        className={className}
        title="Copy seed"
        type="button"
        onClick={() => {
          void handleCopy();
        }}
      >
        <Copy size={16} />
        {!iconOnly && <span>Copy seed</span>}
      </button>
      <span aria-live="polite" className="copy-status" role="status">
        {status}
      </span>
    </span>
  );
};

const SummaryTile = ({
  icon,
  label,
  value,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  tone?: string;
}) => (
  <div className={tone ? `summary-tile ${tone}` : "summary-tile"}>
    <span className="summary-icon">{icon}</span>
    <span>{label}</span>
    <strong>{value}</strong>
  </div>
);

const SelectMenu = ({
  label,
  value,
  options,
  onChange,
  invalid = false,
  compact = false,
}: {
  label: string;
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
  invalid?: boolean;
  compact?: boolean;
}) => {
  const labelId = useId();
  const valueId = useId();
  const selectedOption = options.find((option) => option.value === value);

  return (
    <div className={compact ? "select-menu-field select-menu-field-compact" : "select-menu-field"}>
      <span className="field-label" id={labelId}>
        {label}
      </span>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            aria-invalid={invalid || undefined}
            aria-labelledby={`${labelId} ${valueId}`}
            className="select-menu-trigger"
            type="button"
          >
            <span className="select-menu-value" id={valueId}>
              {selectedOption?.label ?? "Select option"}
            </span>
            <ChevronDown aria-hidden="true" size={16} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            className="select-menu-content"
            sideOffset={6}
            collisionPadding={12}
          >
            <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
              {options.map((option) => (
                <DropdownMenu.RadioItem
                  className="select-menu-item"
                  disabled={option.disabled}
                  key={option.value}
                  value={option.value}
                >
                  <span className="select-menu-item-check">
                    <DropdownMenu.ItemIndicator>
                      <Check aria-hidden="true" size={14} />
                    </DropdownMenu.ItemIndicator>
                  </span>
                  <span>{option.label}</span>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
};

const TitleScreen = ({
  registry,
  setup,
  onCustomize,
  onStart,
}: {
  registry: ContentRegistry;
  setup: BattleSetupDraft;
  onCustomize: () => void;
  onStart: () => void;
}) => {
  const terrain = registry.terrainMap.get(setup.terrainId)?.displayName ?? "Unknown";
  return (
    <main className="title-card-screen">
      <section aria-labelledby="title-card-heading" className="title-card">
        <p className="eyebrow header-eyebrow">
          <Swords size={14} />
          Deterministic 3D sandbox
        </p>
        <h1 data-screen-heading id="title-card-heading" tabIndex={-1}>
          Impossible Battlegrounds
        </h1>
        <p>
          Build an impossible matchup, watch it unfold, and understand exactly why it ended the way
          it did.
        </p>
        <div className="title-actions">
          <button className="primary" type="button" onClick={onCustomize}>
            <Plus size={18} />
            Create a battle
          </button>
          <button
            aria-label="Start battle — watch sample"
            className="secondary"
            type="button"
            onClick={onStart}
          >
            <Play size={18} />
            Watch sample
          </button>
        </div>
        <div className="title-card-meta" aria-label="Curated sample scenario">
          <SummaryTile
            icon={<Shield size={18} />}
            label="Sample army A"
            tone="army-a"
            value={describeArmy(registry, setup.armyA)}
          />
          <SummaryTile
            icon={<Crosshair size={18} />}
            label="Sample army B"
            tone="army-b"
            value={describeArmy(registry, setup.armyB)}
          />
          <SummaryTile
            icon={<MapIcon size={18} />}
            label="Battlefield"
            value={`${terrain} · ${setup.startingDistance} m`}
          />
        </div>
      </section>
      <div className="title-card-visual" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </main>
  );
};

const AppFatalErrorScreen = ({
  error,
  errorInfo,
  onRetry,
}: {
  error: Error;
  errorInfo: ErrorInfo | null;
  onRetry: () => void;
}) => (
  <main className="error-screen">
    <section aria-live="assertive" className="panel error-panel" role="alert">
      <AlertTriangle size={28} />
      <div>
        <p className="eyebrow">Application error</p>
        <h1 data-screen-heading tabIndex={-1}>
          Something broke before the battle could continue.
        </h1>
        <p>{error.message}</p>
        {errorInfo && (
          <details>
            <summary>Developer details</summary>
            <pre>{errorInfo.componentStack}</pre>
          </details>
        )}
        <button className="primary" type="button" onClick={onRetry}>
          <RefreshCw size={16} />
          Retry
        </button>
      </div>
    </section>
  </main>
);

class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null, errorInfo: null };

  static getDerivedStateFromError(error: Error): Pick<AppErrorBoundaryState, "error"> {
    return { error };
  }

  componentDidCatch(_error: Error, errorInfo: ErrorInfo): void {
    this.setState({ errorInfo });
  }

  private readonly retry = () => {
    this.setState({ error: null, errorInfo: null });
  };

  render() {
    if (this.state.error) {
      return (
        <AppFatalErrorScreen
          error={this.state.error}
          errorInfo={this.state.errorInfo}
          onRetry={this.retry}
        />
      );
    }
    return this.props.children;
  }
}

const ArmyPanel = ({
  registry,
  armyId,
  army,
  onChange,
  hidden = false,
}: {
  registry: ContentRegistry;
  armyId: ArmyId;
  army: ArmyDraft;
  onChange: (army: ArmyDraft) => void;
  hidden?: boolean;
}) => {
  const [removedSquad, setRemovedSquad] = useState<{
    squad: SquadDraft;
    index: number;
  } | null>(null);
  const updateSquad = (index: number, next: SquadDraft) => {
    setRemovedSquad(null);
    onChange({
      squads: army.squads.map((squad, squadIndex) => (squadIndex === index ? next : squad)),
    });
  };
  const addSquad = () => {
    setRemovedSquad(null);
    onChange({
      squads: [...army.squads, defaultSquadForUnit(registry, registry.units[0]!.id, armyId)],
    });
  };
  const removeSquad = (index: number) => {
    setRemovedSquad({ squad: army.squads[index]!, index });
    onChange({ squads: army.squads.filter((_, squadIndex) => squadIndex !== index) });
  };
  const undoRemove = () => {
    if (!removedSquad) {
      return;
    }
    const nextSquads = [...army.squads];
    nextSquads.splice(removedSquad.index, 0, removedSquad.squad);
    onChange({ squads: nextSquads });
    setRemovedSquad(null);
  };
  return (
    <section
      className={`panel army-panel army-${armyId.toLowerCase()}`}
      aria-label={`Army ${armyId}`}
      hidden={hidden}
    >
      <div className="army-header">
        <div className="army-mark" aria-hidden="true">
          {armyId}
        </div>
        <div>
          <p className="eyebrow army-eyebrow">Deployment</p>
          <h2>Army {armyId}</h2>
        </div>
        <span className="unit-count-badge">{totalForArmy(army)} units</span>
      </div>
      <div className="squad-list">
        {army.squads.length === 0 && (
          <div className="army-empty-state">
            <div aria-hidden="true" className="army-empty-icon">
              <Plus size={18} />
            </div>
            <div>
              <strong>No units in Army {armyId}</strong>
              <p>Add a squad to make this side battle-ready.</p>
            </div>
          </div>
        )}
        {army.squads.map((squad, index) => {
          const unit = registry.unitMap.get(squad.unitTypeId)!;
          const aiProfile = registry.aiProfileMap.get(unit.aiProfile)!;
          const allowedLoadouts = unit.allowedLoadouts.map((id) => registry.loadoutMap.get(id)!);
          const currentLoadout = registry.loadoutMap.get(squad.loadoutId)!;
          const formationName = registry.formationMap.get(squad.formationId)!.displayName;
          const rowDiagnostics = squadDiagnostics(registry, squad);
          const diagnosticId = `${squad.id}-diagnostics`;
          const squadLabelId = `${squad.id}-label`;
          return (
            <fieldset
              aria-describedby={rowDiagnostics.length > 0 ? diagnosticId : undefined}
              aria-invalid={rowDiagnostics.length > 0 ? true : undefined}
              className={rowDiagnostics.length > 0 ? "squad-row has-diagnostics" : "squad-row"}
              key={squad.id}
            >
              <legend className="visually-hidden" id={squadLabelId}>
                Army {armyId}, squad {index + 1}: {unit.displayName}
              </legend>
              <div className="squad-header">
                <div>
                  <span className="squad-index">Squad {index + 1}</span>
                  <strong>{unit.displayName}</strong>
                </div>
                <span className="role-badge">{roleLabels[squad.deploymentRole]}</span>
              </div>
              <div className="squad-main">
                <UnitPicker
                  units={registry.units}
                  value={squad.unitTypeId}
                  onChange={(nextUnitTypeId) =>
                    updateSquad(index, updateSquadForUnit(registry, squad, nextUnitTypeId))
                  }
                />
                <label>
                  <span>Count</span>
                  <input
                    aria-invalid={
                      !Number.isInteger(squad.count) || squad.count < 1 || squad.count > 2000
                        ? true
                        : undefined
                    }
                    min={1}
                    max={2000}
                    step={1}
                    type="number"
                    value={Number.isFinite(squad.count) ? squad.count : ""}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      updateSquad(index, {
                        ...squad,
                        count: nextValue === "" ? Number.NaN : Number(nextValue),
                      });
                    }}
                  />
                </label>
              </div>
              <details className="squad-details">
                <summary>
                  <span>Loadout and tactics</span>
                  <strong>
                    {currentLoadout.displayName} / {formationName}
                  </strong>
                </summary>
                <div aria-label={`${unit.displayName} base stats`} className="unit-stat-strip">
                  <span>
                    <em>Health</em>
                    {unit.baseHealth}
                  </span>
                  <span>
                    <em>Speed</em>
                    {unit.speed}
                  </span>
                  <span>
                    <em>Training</em>
                    {unit.training}
                  </span>
                  <span>
                    <em>Morale</em>
                    {unit.traits.includes("no_morale") ? "—" : unit.baseMorale}
                  </span>
                  <span>
                    <em>Armor</em>
                    {Math.round((unit.armor.ballistic + unit.armor.melee) / 2)}
                  </span>
                  <span>
                    <em>Fear</em>
                    {unit.fear}
                  </span>
                </div>
                <div className="doctrine-summary">
                  <span>Doctrine</span>
                  <strong>{aiProfile.displayName}</strong>
                  <small>
                    {maneuverLabels[aiProfile.tactics.maneuver]} · aims for{" "}
                    {rangePolicyLabels[aiProfile.tactics.rangePolicy]}
                  </small>
                </div>
                <div className="squad-grid">
                  <SelectMenu
                    invalid={!unit.allowedLoadouts.includes(squad.loadoutId)}
                    label="Loadout"
                    value={squad.loadoutId}
                    options={allowedLoadouts.map((loadout) => ({
                      value: loadout.id,
                      label: loadout.displayName,
                    }))}
                    onChange={(nextLoadoutId) =>
                      updateSquad(index, applyLoadout(registry, squad, nextLoadoutId))
                    }
                  />
                  <SelectMenu
                    invalid={!unit.allowedFormations.includes(squad.formationId)}
                    label="Formation"
                    value={squad.formationId}
                    options={unit.allowedFormations.map((formationId) => ({
                      value: formationId,
                      label: registry.formationMap.get(formationId)!.displayName,
                    }))}
                    onChange={(nextFormationId) =>
                      updateSquad(index, { ...squad, formationId: nextFormationId })
                    }
                  />
                </div>
                <div className="toggle-strip" aria-label="Loadout modifiers">
                  {Object.entries(currentLoadout.toggles).map(([key, value]) => {
                    if (typeof value === "boolean") {
                      return (
                        <label className="check" key={key}>
                          <input
                            type="checkbox"
                            checked={squad.toggles[key] === true}
                            onChange={(event) =>
                              updateSquad(index, {
                                ...squad,
                                toggles: { ...squad.toggles, [key]: event.target.checked },
                              })
                            }
                          />
                          <span>{humanizeIdentifier(key)}</span>
                        </label>
                      );
                    }
                    const options = currentLoadout.toggleOptions?.[key] ?? [value];
                    const selectedToggleValue =
                      typeof squad.toggles[key] === "string" ? squad.toggles[key] : value;
                    return (
                      <SelectMenu
                        compact
                        key={key}
                        label={humanizeIdentifier(key)}
                        value={selectedToggleValue}
                        options={options.map((option) => ({
                          value: option,
                          label: humanizeIdentifier(option),
                        }))}
                        onChange={(nextToggleValue) =>
                          updateSquad(index, {
                            ...squad,
                            toggles: { ...squad.toggles, [key]: nextToggleValue },
                          })
                        }
                      />
                    );
                  })}
                </div>
                <div
                  className="role-strip segmented-control"
                  role="group"
                  aria-label={`Deployment role for Army ${armyId} squad ${index + 1}`}
                >
                  {Object.entries(roleLabels).map(([role, label]) => (
                    <button
                      aria-pressed={squad.deploymentRole === role}
                      className={squad.deploymentRole === role ? "selected" : ""}
                      key={role}
                      type="button"
                      onClick={() =>
                        updateSquad(index, { ...squad, deploymentRole: role as DeploymentRole })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="squad-actions">
                  <button
                    aria-label={`Duplicate squad ${index + 1} for Army ${armyId}`}
                    title="Duplicate squad"
                    type="button"
                    onClick={() =>
                      onChange({
                        squads: [
                          ...army.squads,
                          { ...squad, id: createSquadId(armyId, squad.unitTypeId) },
                        ],
                      })
                    }
                  >
                    <Copy size={16} />
                  </button>
                  <button
                    aria-label={`Remove squad ${index + 1} from Army ${armyId}`}
                    title="Remove squad"
                    type="button"
                    onClick={() => removeSquad(index)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </details>
              <DiagnosticsList compact diagnostics={rowDiagnostics} id={diagnosticId} />
            </fieldset>
          );
        })}
      </div>
      {removedSquad && (
        <div aria-live="polite" className="army-undo" role="status">
          <span>Squad removed.</span>
          <button className="quiet" type="button" onClick={undoRemove}>
            Undo
          </button>
        </div>
      )}
      <button className="secondary action-wide" type="button" onClick={addSquad}>
        <Plus size={16} />
        Add squad
      </button>
    </section>
  );
};

const SetupScreen = ({
  registry,
  setup,
  setSetup,
  onStart,
  onBackToTitle,
}: {
  registry: ContentRegistry;
  setup: BattleSetupDraft;
  setSetup: (setup: BattleSetupDraft) => void;
  onStart: () => void;
  onBackToTitle: () => void;
}) => {
  const compactLayout = useMediaQuery("(max-width: 720px)");
  const [activeArmy, setActiveArmy] = useState<ArmyId>("A");
  const diagnostics = validateBattleSetupDraft(setup, registry);
  const odds = diagnostics.length === 0 ? estimateVagueOdds(setup, registry) : "Invalid setup";
  const warning = performanceWarningForCount(totalUnitsInDraft(setup));
  const diagnosticsId = "setup-validation-diagnostics";
  const matchupLabel = `${describeArmy(registry, setup.armyA)} vs ${describeArmy(registry, setup.armyB)}`;
  const handleArmyTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const tablist = event.currentTarget.parentElement;
    const tabs = tablist ? [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')] : [];
    let nextTab: HTMLButtonElement | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextTab =
        event.currentTarget.nextElementSibling instanceof HTMLButtonElement
          ? event.currentTarget.nextElementSibling
          : tabs.at(0);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextTab =
        event.currentTarget.previousElementSibling instanceof HTMLButtonElement
          ? event.currentTarget.previousElementSibling
          : tabs.at(-1);
    } else if (event.key === "Home") {
      nextTab = tabs.at(0);
    } else if (event.key === "End") {
      nextTab = tabs.at(-1);
    }
    const nextArmy = nextTab?.dataset.armyId;
    if (nextTab && (nextArmy === "A" || nextArmy === "B")) {
      event.preventDefault();
      setActiveArmy(nextArmy);
      nextTab.focus();
    }
  };
  return (
    <main className="setup-layout">
      <form
        className="setup-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (diagnostics.length === 0) {
            onStart();
          }
        }}
      >
        <header className="setup-header">
          <div className="header-copy">
            <p className="eyebrow header-eyebrow">
              <Gauge size={14} />
              Battle builder
            </p>
            <h1 data-screen-heading tabIndex={-1}>
              Create a battle
            </h1>
            <p>Choose the forces. Refine the conditions. Let the simulation resolve the rest.</p>
          </div>
          <div className="setup-header-actions">
            <button className="secondary" type="button" onClick={onBackToTitle}>
              <ArrowLeft size={16} />
              Home
            </button>
            <div className="identity-pill">
              <Activity size={16} />
              Deterministic engine
            </div>
          </div>
        </header>

        <section className="panel setup-controls command-panel">
          <div className="setup-controls-header">
            <div>
              <p className="eyebrow">Conditions</p>
              <h2>Shape the battlefield</h2>
            </div>
            <strong className="odds-pill">{odds}</strong>
          </div>

          <div className="scenario-presets" aria-label="Scenario presets">
            <span>Start with a preset</span>
            <div>
              {scenarioPresets.map((preset) => (
                <button
                  className="preset-button"
                  key={preset.id}
                  title={preset.description}
                  type="button"
                  onClick={() => setSetup(createScenarioPreset(registry, preset.id))}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <TerrainPicker
            terrains={registry.terrains}
            value={setup.terrainId}
            onChange={(nextTerrainId) => setSetup({ ...setup, terrainId: nextTerrainId })}
          />

          <div className="setup-run-options">
            <SelectMenu
              label="Starting distance"
              value={String(setup.startingDistance)}
              options={distanceOptions.map((distance) => ({
                value: String(distance),
                label: `${distance} meters`,
              }))}
              onChange={(nextDistance) =>
                setSetup({ ...setup, startingDistance: Number(nextDistance) })
              }
            />
            <details className="advanced-run-options">
              <summary>
                <Info size={16} />
                Reproducibility
              </summary>
              <div className="advanced-run-options-grid">
                <label className="seed-label">
                  <span>Simulation seed</span>
                  <input
                    aria-describedby={diagnostics.length > 0 ? diagnosticsId : undefined}
                    aria-invalid={!setup.seed.trim() ? true : undefined}
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    value={setup.seed}
                    onChange={(event) => setSetup({ ...setup, seed: event.target.value })}
                  />
                </label>
                <button
                  aria-label="Randomize seed"
                  title="Randomize seed"
                  type="button"
                  onClick={() => setSetup({ ...setup, seed: createSeed() })}
                >
                  <Shuffle size={18} />
                </button>
                <CopySeedButton className="seed-copy-button" iconOnly seed={setup.seed} />
              </div>
              <p>Use the same seed and setup to reproduce the exact same result.</p>
            </details>
          </div>

          <div aria-live="polite" className="odds-row">
            {warning && <span className="warning">{warning}</span>}
          </div>
          <DiagnosticsList diagnostics={diagnostics} id={diagnosticsId} />
        </section>

        <div className="army-tabs" role="tablist" aria-label="Choose army to edit">
          {(["A", "B"] as const).map((armyId) => (
            <button
              aria-controls={`army-${armyId.toLowerCase()}-editor`}
              aria-selected={activeArmy === armyId}
              className={activeArmy === armyId ? "selected" : ""}
              data-army-id={armyId}
              id={`army-${armyId.toLowerCase()}-tab`}
              key={armyId}
              role="tab"
              tabIndex={activeArmy === armyId ? 0 : -1}
              type="button"
              onClick={() => setActiveArmy(armyId)}
              onKeyDown={handleArmyTabKeyDown}
              onPointerDown={() => setActiveArmy(armyId)}
            >
              Army {armyId}
              <span>{totalForArmy(armyId === "A" ? setup.armyA : setup.armyB)}</span>
            </button>
          ))}
        </div>

        <div className="armies-grid">
          <div
            aria-labelledby="army-a-tab"
            hidden={compactLayout && activeArmy !== "A"}
            id="army-a-editor"
            role="tabpanel"
          >
            <ArmyPanel
              registry={registry}
              armyId="A"
              army={setup.armyA}
              hidden={compactLayout && activeArmy !== "A"}
              onChange={(armyA) => setSetup({ ...setup, armyA })}
            />
          </div>
          <div
            aria-labelledby="army-b-tab"
            hidden={compactLayout && activeArmy !== "B"}
            id="army-b-editor"
            role="tabpanel"
          >
            <ArmyPanel
              registry={registry}
              armyId="B"
              army={setup.armyB}
              hidden={compactLayout && activeArmy !== "B"}
              onChange={(armyB) => setSetup({ ...setup, armyB })}
            />
          </div>
        </div>

        <div className="setup-run-bar">
          <div className="setup-run-summary">
            <span>Ready to simulate</span>
            <strong>{matchupLabel}</strong>
          </div>
          <span className="setup-run-odds">{odds}</span>
          <button className="primary start-button" disabled={diagnostics.length > 0} type="submit">
            <Play size={18} />
            Run battle
          </button>
        </div>
      </form>
    </main>
  );
};

const LoadingScreen = ({ loading, onBack }: { loading: LoadingState; onBack: () => void }) => {
  const progressPercent = Math.round(loading.progress * 100);
  return (
    <main aria-busy="true" className="loading-screen">
      <section aria-live="polite" className="panel loading-panel" role="status">
        <h1 data-screen-heading tabIndex={-1}>
          Preparing battlefield
        </h1>
        <p>{loading.step}</p>
        <div
          aria-label="Simulation progress"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={progressPercent}
          aria-valuetext={`${progressPercent}%`}
          className="progress-bar"
          role="progressbar"
        >
          <div style={{ width: `${progressPercent}%` }} />
        </div>
        <span>{progressPercent}%</span>
        <div className="loading-actions">
          <button className="secondary" type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            Cancel simulation
          </button>
        </div>
      </section>
    </main>
  );
};

const SimulationErrorScreen = ({
  error,
  onRetry,
  onBack,
}: {
  error: SimulationError;
  onRetry: () => void;
  onBack: () => void;
}) => (
  <main className="error-screen">
    <section aria-live="assertive" className="panel error-panel" role="alert">
      <AlertTriangle size={28} />
      <div>
        <p className="eyebrow">Simulation error</p>
        <h1 data-screen-heading tabIndex={-1}>
          {error.title}
        </h1>
        <p>{error.message}</p>
        <DiagnosticsList diagnostics={error.diagnostics} />
        {error.developerDetail && (
          <details>
            <summary>Developer details</summary>
            <pre>{error.developerDetail}</pre>
          </details>
        )}
        <div className="error-actions">
          <button className="primary" type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            Edit battle
          </button>
          <button className="secondary" type="button" onClick={onRetry}>
            <RefreshCw size={16} />
            Try again
          </button>
        </div>
      </div>
    </section>
  </main>
);

const BattleCanvas = ({
  result,
  registry,
  time,
  developerMode,
  cameraPreset,
  selectedUnitId,
  onCameraInteraction,
  onSelectUnit,
  sceneRef,
}: {
  result: BattleResult;
  registry: ContentRegistry;
  time: number;
  developerMode: boolean;
  cameraPreset: CameraPresetId | null;
  selectedUnitId: string | undefined;
  onCameraInteraction: () => void;
  onSelectUnit: (id: string) => void;
  sceneRef: RefObject<BattleScene | null>;
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!canvasRef.current) {
      return undefined;
    }
    const scene = new BattleScene(canvasRef.current, result, registry, {
      onSelectUnit,
      onCameraInteraction,
      developerMode: false,
    });
    sceneRef.current = scene;
    const diagnosticsEnabled =
      import.meta.env.DEV || new URLSearchParams(window.location.search).get("dev") === "true";
    if (diagnosticsEnabled) {
      window.__battleDiagnostics = () => scene.getDiagnostics();
    }
    return () => {
      if (diagnosticsEnabled) {
        delete window.__battleDiagnostics;
      }
      scene.dispose();
      sceneRef.current = null;
    };
  }, [onCameraInteraction, onSelectUnit, registry, result, sceneRef]);
  useEffect(() => {
    sceneRef.current?.setTime(time);
  }, [sceneRef, time]);
  useEffect(() => {
    sceneRef.current?.setDeveloperMode(developerMode);
  }, [developerMode, sceneRef]);
  useEffect(() => {
    sceneRef.current?.setSelectedUnit(selectedUnitId ?? null);
  }, [sceneRef, selectedUnitId]);
  useEffect(() => {
    if (cameraPreset) {
      sceneRef.current?.setCameraPreset(cameraPreset);
    }
  }, [cameraPreset, sceneRef]);
  return (
    <canvas
      aria-describedby="battle-controls-hint"
      aria-keyshortcuts="Space ArrowLeft ArrowRight 1 2 3 4 O T C F"
      aria-label="3D battle playback"
      ref={canvasRef}
      tabIndex={0}
    />
  );
};

const PlaybackScreen = ({
  registry,
  result,
  onReport,
  onBackToSetup,
  onRerun,
  onRunNewSeed,
  developerMode,
  showDeveloperControls,
  setDeveloperMode,
}: {
  registry: ContentRegistry;
  result: BattleResult;
  onReport: () => void;
  onBackToSetup: () => void;
  onRerun: () => void;
  onRunNewSeed: () => void;
  developerMode: boolean;
  showDeveloperControls: boolean;
  setDeveloperMode: (enabled: boolean) => void;
}) => {
  const coarsePointer = useMediaQuery("(pointer: coarse)");
  const [showOnboarding, setShowOnboarding] = useState(
    () =>
      new URLSearchParams(window.location.search).get("dev") !== "true" &&
      !hasSeenPlaybackOnboarding(),
  );
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion() && !showOnboarding);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId | null>("overview");
  const [selectedUnitId, setSelectedUnitId] = useState(result.timeline.unitIds[0]);
  const [captureStatus, setCaptureStatus] = useState("");
  const [stageInteractive, setStageInteractive] = useState(() => !coarsePointer);
  const sceneRef = useRef<BattleScene | null>(null);
  const lastFrame = useRef<number | undefined>(undefined);
  const timeRef = useRef(0);
  const lastHudFrame = useRef(0);
  const captureStatusTimeoutRef = useRef<number | undefined>(undefined);

  const selectCameraPreset = useCallback((preset: CameraPresetId) => {
    setCameraPreset(preset);
    sceneRef.current?.setCameraPreset(preset);
  }, []);

  const handleCameraInteraction = useCallback(() => {
    setCameraPreset(null);
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return undefined;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotionPreference = () => {
      if (media.matches) {
        setPlaying(false);
      }
    };
    syncMotionPreference();
    media.addEventListener("change", syncMotionPreference);
    return () => media.removeEventListener("change", syncMotionPreference);
  }, []);

  const seekTo = useCallback(
    (nextTime: number) => {
      const next = Math.min(result.timeline.duration, Math.max(0, nextTime));
      timeRef.current = next;
      sceneRef.current?.setTime(next);
      setTime(next);
    },
    [result.timeline.duration],
  );

  useEffect(() => {
    if (!playing) {
      lastFrame.current = undefined;
      return undefined;
    }

    let frame = 0;
    const tick = (now: number) => {
      const previous = lastFrame.current ?? now;
      const delta = (now - previous) / 1000;
      const next = Math.min(result.timeline.duration, timeRef.current + delta * speed);
      timeRef.current = next;
      sceneRef.current?.setTime(next);
      lastFrame.current = now;

      if (now - lastHudFrame.current >= 80 || next >= result.timeline.duration) {
        lastHudFrame.current = now;
        setTime(next);
      }

      if (next < result.timeline.duration) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, result.timeline.duration, speed]);

  useEffect(() => {
    if (time >= result.timeline.duration) {
      setPlaying(false);
    }
  }, [result.timeline.duration, time]);

  useEffect(() => {
    const duration = result.timeline.duration;
    const listener = (event: KeyboardEvent) => {
      const focusedElement = document.activeElement;
      const battlefieldHasFocus =
        focusedElement instanceof HTMLCanvasElement &&
        focusedElement.matches('canvas[aria-label="3D battle playback"]');
      if (
        !battlefieldHasFocus ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      if (event.key === " ") {
        event.preventDefault();
        setPlaying((current) => !current);
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -5 : 5;
        seekTo(Math.min(duration, Math.max(0, timeRef.current + delta)));
        return;
      }
      const speedIndex = ["1", "2", "3", "4"].indexOf(event.key);
      if (speedIndex >= 0) {
        setSpeed(PLAYBACK_SPEEDS[speedIndex]!);
        return;
      }
      const presetByKey: Partial<Record<string, CameraPresetId>> = {
        o: "overview",
        t: "tactical",
        c: "cinematic",
        f: "selected",
      };
      const preset = presetByKey[event.key.toLowerCase()];
      if (preset) {
        selectCameraPreset(preset);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [result.timeline.duration, seekTo, selectCameraPreset]);

  useEffect(
    () => () => {
      if (captureStatusTimeoutRef.current !== undefined) {
        window.clearTimeout(captureStatusTimeoutRef.current);
      }
    },
    [],
  );

  const announceCaptureStatus = useCallback((message: string) => {
    if (captureStatusTimeoutRef.current !== undefined) {
      window.clearTimeout(captureStatusTimeoutRef.current);
    }
    setCaptureStatus(message);
    captureStatusTimeoutRef.current = window.setTimeout(() => {
      setCaptureStatus("");
      captureStatusTimeoutRef.current = undefined;
    }, 4_000);
  }, []);

  const selected = selectedUnitId ? unitStateAt(result, selectedUnitId, time) : undefined;
  const selectedFinal = selectedUnitId
    ? result.finalUnits.find((unit) => unit.id === selectedUnitId)
    : undefined;
  const selectedDefinition = selected ? registry.unitMap.get(selected.unitTypeId) : undefined;
  const logEvents = useMemo(
    () =>
      result.timeline.events.filter(
        (event) => LOG_EVENT_TYPES.has(event.type) && event.message !== undefined,
      ),
    [result],
  );
  const visibleLog = useMemo(() => {
    const passed: typeof logEvents = [];
    for (const event of logEvents) {
      if (event.time > time) {
        break;
      }
      passed.push(event);
    }
    return passed.slice(-8).reverse();
  }, [logEvents, time]);
  const timelineMarkers = useMemo(() => {
    const markers = result.timeline.events.filter(
      (event) => event.type === "death" || event.type === "rout",
    );
    const step = Math.max(1, Math.ceil(markers.length / 320));
    return markers.filter((_, index) => index % step === 0);
  }, [result]);
  const isComplete = time >= result.timeline.duration;
  const battlefieldStatus = useMemo(() => {
    const states = allUnitStatesAt(result, time);
    let armyALiving = 0;
    let armyBLiving = 0;
    let armyARouted = 0;
    let armyBRouted = 0;
    let armyADowned = 0;
    let armyBDowned = 0;
    let armyACurrentHealth = 0;
    let armyAMaximumHealth = 0;
    let armyBCurrentHealth = 0;
    let armyBMaximumHealth = 0;

    for (const state of states) {
      const baseHealth = registry.unitMap.get(state.unitTypeId)?.baseHealth ?? 0;
      const clampedHealth = Math.max(0, Math.min(state.health, baseHealth));
      const isDead = state.healthState === "dead";
      const isDowned = state.healthState === "downed";
      const isRouting = !isDead && !isDowned && state.moraleState === "routing";

      if (state.armyId === "A") {
        armyACurrentHealth += clampedHealth;
        armyAMaximumHealth += baseHealth;
        if (!isDead) {
          armyALiving += 1;
        }
        if (isDowned) {
          armyADowned += 1;
        }
        if (isRouting) {
          armyARouted += 1;
        }
      } else {
        armyBCurrentHealth += clampedHealth;
        armyBMaximumHealth += baseHealth;
        if (!isDead) {
          armyBLiving += 1;
        }
        if (isDowned) {
          armyBDowned += 1;
        }
        if (isRouting) {
          armyBRouted += 1;
        }
      }
    }

    const livingTotal = armyALiving + armyBLiving;

    return {
      armyAHealth: {
        current: armyACurrentHealth,
        maximum: armyAMaximumHealth,
        percent: armyAMaximumHealth > 0 ? (armyACurrentHealth / armyAMaximumHealth) * 100 : 0,
      },
      armyALiving,
      armyARouted,
      armyADowned,
      armyBHealth: {
        current: armyBCurrentHealth,
        maximum: armyBMaximumHealth,
        percent: armyBMaximumHealth > 0 ? (armyBCurrentHealth / armyBMaximumHealth) * 100 : 0,
      },
      armyBLiving,
      armyBRouted,
      armyBDowned,
      livingTotal,
      startingTotal: states.length,
    };
  }, [registry.unitMap, result, time]);

  const capture = () => {
    try {
      const dataUrl = sceneRef.current?.captureScreenshot();
      if (!dataUrl) {
        announceCaptureStatus("Screenshot is not ready yet. Try again in a moment.");
        return;
      }
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `impossible-battlegrounds-${result.resultHash}.png`;
      link.click();
      announceCaptureStatus("Screenshot download started.");
    } catch {
      announceCaptureStatus("Screenshot could not be captured. Try again.");
    }
  };

  const replay = () => {
    lastFrame.current = undefined;
    seekTo(0);
    setPlaying(true);
  };

  const beginPlayback = () => {
    markPlaybackOnboardingSeen();
    setShowOnboarding(false);
    setPlaying(!prefersReducedMotion());
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLCanvasElement>('canvas[aria-label="3D battle playback"]')?.focus();
    });
  };

  const copySeed = async () => {
    try {
      await copyTextToClipboard(result.report.seed);
      announceCaptureStatus("Seed copied.");
    } catch {
      announceCaptureStatus("Seed could not be copied.");
    }
  };

  const armyALabel = describeResultArmy(registry, result, "A");
  const armyBLabel = describeResultArmy(registry, result, "B");
  const completionOutcome =
    result.outcome.kind === "army_a_victory"
      ? `${armyALabel} victory`
      : result.outcome.kind === "army_b_victory"
        ? `${armyBLabel} victory`
        : summarizeOutcome(result.report);

  return (
    <main className="battle-layout">
      <h1 data-screen-heading style={VISUALLY_HIDDEN_STYLE} tabIndex={-1}>
        Battle playback
      </h1>
      <section className={stageInteractive ? "battle-stage is-interactive" : "battle-stage"}>
        <BattleCanvas
          result={result}
          registry={registry}
          time={time}
          developerMode={developerMode}
          cameraPreset={cameraPreset}
          selectedUnitId={selectedUnitId}
          onCameraInteraction={handleCameraInteraction}
          onSelectUnit={setSelectedUnitId}
          sceneRef={sceneRef}
        />
        {showOnboarding && (
          <div
            aria-labelledby="battle-onboarding-title"
            className="battle-onboarding"
            role="region"
          >
            <p className="eyebrow">Ready</p>
            <h2 id="battle-onboarding-title">The battlefield is yours to explore.</h2>
            <div className="battle-onboarding-steps">
              <span>
                <MousePointer2 size={17} />
                Drag to orbit. Scroll or pinch to zoom.
              </span>
              <span>
                <LocateFixed size={17} />
                Select a unit to inspect and follow it.
              </span>
              <span>
                <Play size={17} />
                Control time from the playback panel.
              </span>
            </div>
            <button className="primary" type="button" onClick={beginPlayback}>
              <Play size={17} />
              Begin playback
            </button>
          </div>
        )}
        {coarsePointer && !showOnboarding && (
          <button
            aria-pressed={stageInteractive}
            className="touch-interaction-toggle"
            type="button"
            onClick={() => setStageInteractive((interactive) => !interactive)}
          >
            <MousePointer2 size={16} />
            {stageInteractive ? "Release page scroll" : "Explore battlefield"}
          </button>
        )}
        <span aria-atomic="true" aria-live="polite" className="visually-hidden">
          {selectedDefinition
            ? `Selected unit: ${selectedDefinition.displayName}`
            : "No unit selected"}
        </span>
        {selected && selectedDefinition && !showOnboarding && (
          <div className="selected-unit-peek">
            <div>
              <span>Selected unit</span>
              <strong>{selectedDefinition.displayName}</strong>
            </div>
            <span>{Math.round(selected.health)} health</span>
          </div>
        )}
        <div className="stage-hint" id="battle-controls-hint">
          Focus the battlefield, then use Space play/pause · ← → scrub · 1–4 speed · O/T/C views · F
          focus
        </div>
        <div
          aria-label="Camera views"
          className="camera-view-controls"
          data-active-view={cameraPreset ?? "custom"}
          role="group"
        >
          <span className="camera-view-label">{cameraPreset ? "View" : "Custom"}</span>
          <button
            aria-label="Overview"
            aria-keyshortcuts="O"
            aria-pressed={cameraPreset === "overview"}
            className={cameraPreset === "overview" ? "selected" : ""}
            type="button"
            onClick={() => selectCameraPreset("overview")}
          >
            <MapIcon size={16} />
            <span>Overview</span>
          </button>
          <button
            aria-label="Tactical"
            aria-keyshortcuts="T"
            aria-pressed={cameraPreset === "tactical"}
            className={cameraPreset === "tactical" ? "selected" : ""}
            type="button"
            onClick={() => selectCameraPreset("tactical")}
          >
            <Scan size={16} />
            <span>Tactical</span>
          </button>
          <button
            aria-label="Cinematic"
            aria-keyshortcuts="C"
            aria-pressed={cameraPreset === "cinematic"}
            className={cameraPreset === "cinematic" ? "selected" : ""}
            type="button"
            onClick={() => selectCameraPreset("cinematic")}
          >
            <Clapperboard size={16} />
            <span>Cinematic</span>
          </button>
          <button
            aria-keyshortcuts="F"
            aria-label="Focus selected unit"
            aria-pressed={cameraPreset === "selected"}
            className={cameraPreset === "selected" ? "selected" : ""}
            disabled={!selectedUnitId}
            type="button"
            onClick={() => selectCameraPreset("selected")}
          >
            <LocateFixed size={16} />
            <span>Focus</span>
          </button>
        </div>
        <div
          aria-label="Battlefield unit population and army health"
          className="battlefield-status"
        >
          <div className="battlefield-counts">
            <div className="army-a-count">
              <strong>{battlefieldStatus.armyALiving}</strong>
              <span title={armyALabel}>{armyALabel}</span>
              {(battlefieldStatus.armyARouted > 0 || battlefieldStatus.armyADowned > 0) && (
                <span className="battlefield-substat">
                  {battlefieldStatus.armyARouted > 0 && `${battlefieldStatus.armyARouted} routed`}
                  {battlefieldStatus.armyARouted > 0 && battlefieldStatus.armyADowned > 0 && " · "}
                  {battlefieldStatus.armyADowned > 0 && `${battlefieldStatus.armyADowned} down`}
                </span>
              )}
            </div>
            <div>
              <strong>
                {battlefieldStatus.livingTotal} / {battlefieldStatus.startingTotal}
              </strong>
              <span>In fight</span>
            </div>
            <div className="army-b-count">
              <strong>{battlefieldStatus.armyBLiving}</strong>
              <span title={armyBLabel}>{armyBLabel}</span>
              {(battlefieldStatus.armyBRouted > 0 || battlefieldStatus.armyBDowned > 0) && (
                <span className="battlefield-substat">
                  {battlefieldStatus.armyBRouted > 0 && `${battlefieldStatus.armyBRouted} routed`}
                  {battlefieldStatus.armyBRouted > 0 && battlefieldStatus.armyBDowned > 0 && " · "}
                  {battlefieldStatus.armyBDowned > 0 && `${battlefieldStatus.armyBDowned} down`}
                </span>
              )}
            </div>
          </div>
          <div className="army-health-rows">
            <div className="army-health-row">
              <div className="battlefield-health-label">
                <span>Army A health</span>
                <strong>
                  {Math.round(battlefieldStatus.armyAHealth.current)} /{" "}
                  {Math.round(battlefieldStatus.armyAHealth.maximum)}
                </strong>
              </div>
              <div
                aria-label="Army A combined health"
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={Math.round(battlefieldStatus.armyAHealth.percent)}
                className="battlefield-health-track army-a-health-track"
                role="progressbar"
              >
                <div style={{ width: `${battlefieldStatus.armyAHealth.percent}%` }} />
              </div>
            </div>
            <div className="army-health-row">
              <div className="battlefield-health-label">
                <span>Army B health</span>
                <strong>
                  {Math.round(battlefieldStatus.armyBHealth.current)} /{" "}
                  {Math.round(battlefieldStatus.armyBHealth.maximum)}
                </strong>
              </div>
              <div
                aria-label="Army B combined health"
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={Math.round(battlefieldStatus.armyBHealth.percent)}
                className="battlefield-health-track army-b-health-track"
                role="progressbar"
              >
                <div style={{ width: `${battlefieldStatus.armyBHealth.percent}%` }} />
              </div>
            </div>
          </div>
        </div>
        {isComplete && (
          <div aria-live="polite" className="completion-banner" role="status">
            <CheckCircle2 size={18} />
            <div>
              <strong>Battle complete</strong>
              <span>{completionOutcome}</span>
            </div>
            <button className="secondary" type="button" onClick={replay}>
              <RotateCcw size={16} />
              Replay
            </button>
            <button className="primary" type="button" onClick={onReport}>
              View report
            </button>
          </div>
        )}
        {developerMode && (
          <div className="dev-overlay">
            <Bug size={16} />
            <span>Seed {result.normalizedSetup.seed}</span>
            <span>Tick {Math.round(time / 0.2)}</span>
            <span>Hash {result.resultHash}</span>
            <span>{selectedUnitId}</span>
          </div>
        )}
      </section>
      <aside className="battle-sidebar">
        <div className="panel playback-panel control-panel">
          <div className="panel-title playback-title">
            <div>
              <p className="eyebrow">Playback</p>
              <h2>Timeline</h2>
            </div>
            <span className="duration-pill">
              {formatTime(time)} / {formatTime(result.timeline.duration)}
            </span>
          </div>
          <div className="timeline-track">
            <input
              aria-label="Timeline"
              max={result.timeline.duration}
              min={0}
              step={0.1}
              type="range"
              value={time}
              onChange={(event) => seekTo(Number(event.target.value))}
            />
            {result.timeline.duration > 0 && (
              <div aria-hidden="true" className="timeline-markers">
                {timelineMarkers.map((event, index) => (
                  <span
                    className={
                      event.type === "rout"
                        ? "timeline-marker marker-rout"
                        : `timeline-marker marker-${event.armyId?.toLowerCase() ?? "neutral"}`
                    }
                    key={`${index}-${event.tick}-${event.type}-${event.targetUnitId ?? event.actorUnitId ?? ""}`}
                    style={{ left: `${(event.time / result.timeline.duration) * 100}%` }}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="icon-row playback-toolbar">
            <button
              aria-label={playing ? "Pause playback" : "Play playback"}
              title={playing ? "Pause" : "Play"}
              type="button"
              onClick={() => setPlaying(!playing)}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <span aria-label="Playback speed" className="playback-speed-group" role="group">
              {PLAYBACK_SPEEDS.map((value) => (
                <button
                  aria-pressed={speed === value}
                  className={speed === value ? "selected" : ""}
                  key={value}
                  type="button"
                  onClick={() => setSpeed(value)}
                >
                  {value}x
                </button>
              ))}
            </span>
            <button
              aria-label="Reset camera"
              title="Reset camera"
              type="button"
              onClick={() => selectCameraPreset("overview")}
            >
              <RotateCcw size={18} />
            </button>
            <button
              aria-describedby="screenshot-status"
              aria-label="Capture screenshot"
              title="Capture screenshot"
              type="button"
              onClick={capture}
            >
              <Camera size={18} />
            </button>
          </div>
          <span aria-live="polite" className="copy-status" id="screenshot-status" role="status">
            {captureStatus}
          </span>
          <div className="playback-primary-actions">
            <button className="primary action-wide" type="button" onClick={onReport}>
              <SkipForward size={16} />
              View report
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button aria-label="More battle actions" className="secondary" type="button">
                  <Ellipsis size={18} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  className="select-menu-content action-menu-content"
                  collisionPadding={12}
                  sideOffset={8}
                >
                  <DropdownMenu.Item className="action-menu-item" onSelect={replay}>
                    <RotateCcw size={16} />
                    Replay timeline
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="action-menu-item" onSelect={onRerun}>
                    <RefreshCw size={16} />
                    Re-run same seed
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="action-menu-item" onSelect={onRunNewSeed}>
                    <Shuffle size={16} />
                    Run a new seed
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="action-menu-item"
                    onSelect={() => {
                      void copySeed();
                    }}
                  >
                    <Copy size={16} />
                    Copy seed
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="action-menu-separator" />
                  <DropdownMenu.Item className="action-menu-item" onSelect={onBackToSetup}>
                    <ArrowLeft size={16} />
                    Adjust battle
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
          {showDeveloperControls && (
            <label className="check dev-toggle">
              <input
                checked={developerMode}
                type="checkbox"
                onChange={(event) => setDeveloperMode(event.target.checked)}
              />
              <span>Developer mode</span>
            </label>
          )}
        </div>
        <details className="panel alerts-panel playback-disclosure">
          <summary>
            <span>Battle log</span>
            <strong>{visibleLog.length}</strong>
          </summary>
          <div className="alert-list battle-log">
            {visibleLog.length === 0 ? (
              <p>No battle events yet.</p>
            ) : (
              visibleLog.map((event, index) => (
                <p
                  className={
                    event.armyId ? `log-entry army-${event.armyId.toLowerCase()}` : "log-entry"
                  }
                  key={`${event.tick}-${event.type}-${event.actorUnitId ?? ""}-${event.targetUnitId ?? ""}-${event.armyId ?? ""}-${index}`}
                >
                  <span className="log-time">{formatTime(event.time)}</span>
                  <span>{event.message}</span>
                </p>
              ))
            )}
          </div>
        </details>
        <section className="panel inspection-panel">
          <h2>Unit inspection</h2>
          {selected && selectedDefinition && (
            <dl>
              <dt>Unit</dt>
              <dd>{selectedDefinition.displayName}</dd>
              <dt>Army</dt>
              <dd>{selected.armyId === "A" ? armyALabel : armyBLabel}</dd>
              <dt>Squad</dt>
              <dd>{describeSquad(registry, result, selected.squadId)}</dd>
              <dt>Status</dt>
              <dd>
                {humanizeIdentifier(selected.healthState)},{" "}
                {humanizeIdentifier(selected.moraleState)}
              </dd>
              <dt>Health</dt>
              <dd>
                <progress
                  aria-label="Selected unit health"
                  className="unit-progress health-progress"
                  max={selectedDefinition.baseHealth}
                  value={selected.health}
                />
                {Math.round(selected.health)} / {selectedDefinition.baseHealth}
              </dd>
              <dt>Morale</dt>
              <dd>
                <progress
                  aria-label="Selected unit morale"
                  className="unit-progress morale-progress"
                  max={100}
                  value={selected.morale}
                />
                {Math.round(selected.morale)} / 100
              </dd>
              {isComplete && (
                <>
                  <dt>Final ammo</dt>
                  <dd>
                    {selectedFinal
                      ? Object.entries(selectedFinal.ammo)
                          .map(([key, value]) => `${humanizeIdentifier(key)}: ${value}`)
                          .join(", ") || "None"
                      : "None"}
                  </dd>
                  <dt>Final weapon</dt>
                  <dd>
                    {selectedFinal?.currentWeaponId
                      ? humanizeIdentifier(selectedFinal.currentWeaponId)
                      : "Unknown"}
                  </dd>
                  <dt>Final wounds</dt>
                  <dd>
                    {selectedFinal?.wounds
                      .map(
                        (wound) =>
                          `${humanizeIdentifier(wound.location)} ${humanizeIdentifier(wound.severity).toLowerCase()}`,
                      )
                      .join(", ") || "None"}
                  </dd>
                </>
              )}
              <dt>Action</dt>
              <dd>{humanizeIdentifier(selected.currentAction)}</dd>
              <dt>Formation</dt>
              <dd>
                {humanizeIdentifier(selected.formationId)} ({Math.round(selected.formationCohesion)}{" "}
                cohesion)
              </dd>
            </dl>
          )}
        </section>
      </aside>
    </main>
  );
};

const CHART_WIDTH = 600;
const CHART_HEIGHT = 150;
const CHART_PAD_Y = 8;

const StrengthChart = ({
  result,
  armyALabel = "Army A",
  armyBLabel = "Army B",
}: {
  result: BattleResult;
  armyALabel?: string;
  armyBLabel?: string;
}) => {
  const chart = useMemo(() => {
    const samples = result.timeline.samples;
    const armies = result.timeline.unitMeta.map((meta) => meta.armyId);
    const step = Math.max(1, Math.ceil(samples.length / 240));
    const points: Array<{ time: number; a: number; b: number }> = [];
    for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex += step) {
      const sample = samples[sampleIndex]!;
      let a = 0;
      let b = 0;
      for (let unitIndex = 0; unitIndex < armies.length; unitIndex += 1) {
        const offset = unitIndex * TIMELINE_STRIDE;
        const healthCode = sample.unitState[offset + 6] ?? 0;
        const moraleCode = sample.unitState[offset + 7] ?? 0;
        if (healthCode <= 2 && moraleCode !== 2) {
          if (armies[unitIndex] === "A") {
            a += 1;
          } else {
            b += 1;
          }
        }
      }
      points.push({ time: sample.time, a, b });
    }
    const lastSample = samples[samples.length - 1];
    if (lastSample && points[points.length - 1]?.time !== lastSample.time) {
      let a = 0;
      let b = 0;
      for (let unitIndex = 0; unitIndex < armies.length; unitIndex += 1) {
        const offset = unitIndex * TIMELINE_STRIDE;
        const healthCode = lastSample.unitState[offset + 6] ?? 0;
        const moraleCode = lastSample.unitState[offset + 7] ?? 0;
        if (healthCode <= 2 && moraleCode !== 2) {
          if (armies[unitIndex] === "A") {
            a += 1;
          } else {
            b += 1;
          }
        }
      }
      points.push({ time: lastSample.time, a, b });
    }
    const maxCount = Math.max(1, ...points.map((point) => Math.max(point.a, point.b)));
    const duration = Math.max(0.1, result.timeline.duration);
    const toPath = (key: "a" | "b"): string =>
      points
        .map((point, index) => {
          const x = (point.time / duration) * CHART_WIDTH;
          const y =
            CHART_HEIGHT - CHART_PAD_Y - (point[key] / maxCount) * (CHART_HEIGHT - CHART_PAD_Y * 2);
          return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(" ");
    return { pathA: toPath("a"), pathB: toPath("b"), maxCount };
  }, [result]);

  return (
    <div className="strength-chart">
      <div className="strength-chart-legend">
        <span className="legend-army-a">{armyALabel}</span>
        <span className="legend-army-b">{armyBLabel}</span>
        <span className="legend-max">Peak {chart.maxCount} fighting units</span>
      </div>
      <svg
        aria-label={`Fighting strength over time for ${armyALabel} and ${armyBLabel}`}
        preserveAspectRatio="none"
        role="img"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      >
        <line
          className="chart-baseline"
          x1={0}
          x2={CHART_WIDTH}
          y1={CHART_HEIGHT - CHART_PAD_Y}
          y2={CHART_HEIGHT - CHART_PAD_Y}
        />
        <path className="chart-line-a" d={chart.pathA} />
        <path className="chart-line-b" d={chart.pathB} />
      </svg>
      <p className="visually-hidden">
        Final combat-effective strength: {armyALabel},{" "}
        {combatEffectiveCount(result.report.armies.A)}. {armyBLabel},{" "}
        {combatEffectiveCount(result.report.armies.B)}.
      </p>
      <div className="strength-chart-axis">
        <span>{formatTime(0)}</span>
        <span>{formatTime(result.timeline.duration)}</span>
      </div>
    </div>
  );
};

const ReportScreen = ({
  registry,
  result,
  onBack,
  onReplay,
  onRunNewSeed,
}: {
  registry: ContentRegistry;
  result: BattleResult;
  onBack: () => void;
  onReplay: () => void;
  onRunNewSeed: () => void;
}) => {
  const armyALabel = describeResultArmy(registry, result, "A");
  const armyBLabel = describeResultArmy(registry, result, "B");
  const winningArmyId: ArmyId | null =
    result.outcome.kind === "army_a_victory"
      ? "A"
      : result.outcome.kind === "army_b_victory"
        ? "B"
        : null;
  const outcomeLabel = winningArmyId
    ? `${winningArmyId === "A" ? armyALabel : armyBLabel} victory`
    : summarizeOutcome(result.report);
  const winningArmy = winningArmyId ? result.report.armies[winningArmyId] : null;
  const [copyStatus, setCopyStatus] = useState("");
  const copyReportSeed = async () => {
    try {
      await copyTextToClipboard(result.report.seed);
      setCopyStatus("Seed copied.");
    } catch {
      setCopyStatus("Seed could not be copied.");
    }
  };
  return (
    <main className="report-layout">
      <header className="app-header report-header command-header">
        <div>
          <p className="eyebrow">Battle report</p>
          <h1 data-screen-heading tabIndex={-1}>
            {outcomeLabel}
          </h1>
          <p className="report-matchup-line">
            {armyALabel} <span>vs</span> {armyBLabel}
          </p>
          <p>{humanizeArmyReferences(result.outcome.reason, armyALabel, armyBLabel)}</p>
        </div>
        <div className="report-actions">
          <button className="primary" type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            Adjust battle
          </button>
          <button className="secondary" type="button" onClick={onReplay}>
            <RotateCcw size={16} />
            Watch replay
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                aria-label="More report actions"
                className="secondary report-more-button"
                type="button"
              >
                <Ellipsis size={18} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                className="select-menu-content action-menu-content"
                collisionPadding={12}
                sideOffset={8}
              >
                <DropdownMenu.Item className="action-menu-item" onSelect={onRunNewSeed}>
                  <Shuffle size={16} />
                  Run a new seed
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="action-menu-item"
                  onSelect={() => {
                    void copyReportSeed();
                  }}
                >
                  <Copy size={16} />
                  Copy seed
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <span aria-live="polite" className="report-copy-status" role="status">
            {copyStatus}
          </span>
        </div>
      </header>
      <section aria-label="Battle report sections" className="report-grid">
        <article className="panel report-hero wide">
          <div className="report-outcome-summary">
            <p className="eyebrow">Outcome</p>
            <h2>
              {winningArmy
                ? `${combatEffectiveCount(winningArmy)} remained combat-effective`
                : outcomeLabel}
            </h2>
            <p>
              {winningArmy
                ? `The winning force began with ${winningArmy.startingUnits} units and held the field at the end of the simulation.`
                : "Neither force secured a decisive battlefield advantage."}
            </p>
          </div>
          <div className="report-army-comparison">
            {(["A", "B"] as const).map((armyId) => {
              const army = result.report.armies[armyId];
              const label = armyId === "A" ? armyALabel : armyBLabel;
              return (
                <div className={`army-${armyId.toLowerCase()}`} key={armyId}>
                  <span>Army {armyId}</span>
                  <strong>{label}</strong>
                  <dl>
                    <div>
                      <dt>Started</dt>
                      <dd>{army.startingUnits}</dd>
                    </div>
                    <div>
                      <dt>Combat-effective</dt>
                      <dd>{combatEffectiveCount(army)}</dd>
                    </div>
                    <div>
                      <dt>Dead</dt>
                      <dd>{army.dead}</dd>
                    </div>
                  </dl>
                </div>
              );
            })}
          </div>
        </article>
        <article className="panel report-factors wide">
          <div className="report-section-heading">
            <p className="eyebrow">Why it happened</p>
            <h2>Decisive factors</h2>
          </div>
          <ul className="factor-list">
            {result.report.keyFactors.map((factor) => (
              <li key={factor.label}>
                <strong>
                  {humanizeArmyReferences(factor.label, armyALabel, armyBLabel)}: {factor.value}
                </strong>
                <span>{factor.evidence}</span>
              </li>
            ))}
          </ul>
        </article>
        <article className="panel wide">
          <h2>Strength over time</h2>
          <StrengthChart armyALabel={armyALabel} armyBLabel={armyBLabel} result={result} />
        </article>
        <details className="panel report-details">
          <summary>Simulation details</summary>
          <dl className="report-definition-list">
            <dt>Matchup</dt>
            <dd>
              {armyALabel} vs {armyBLabel}
            </dd>
            <dt>Duration</dt>
            <dd>{formatTime(result.report.duration)}</dd>
            <dt>Terrain</dt>
            <dd>{result.report.terrain}</dd>
            <dt>Starting distance</dt>
            <dd>{result.report.startingDistance} meters</dd>
            <dt>Seed</dt>
            <dd className="mono-value">{result.report.seed}</dd>
            <dt>Result hash</dt>
            <dd className="mono-value">{result.resultHash}</dd>
            <dt>Simulation version</dt>
            <dd className="mono-value">{result.report.simulationVersion}</dd>
            <dt>Content version</dt>
            <dd className="mono-value">{result.report.contentVersion}</dd>
          </dl>
        </details>
        {(["A", "B"] as const).map((armyId) => {
          const army = result.report.armies[armyId];
          const casualtyEntries = Object.entries(army.casualtiesByCause).filter(
            ([, count]) => count > 0,
          );
          return (
            <article className={`panel army-report army-${armyId.toLowerCase()}`} key={armyId}>
              <p className="eyebrow">Army {armyId}</p>
              <h2>{armyId === "A" ? armyALabel : armyBLabel}</h2>
              <div className="stat-grid compact-stats">
                <div>
                  <span>Start</span>
                  <strong>{army.startingUnits}</strong>
                </div>
                <div>
                  <span>Alive</span>
                  <strong>{army.survivors}</strong>
                </div>
                <div>
                  <span>Dead</span>
                  <strong>{army.dead}</strong>
                </div>
                <div>
                  <span>Wounded</span>
                  <strong>{army.wounded}</strong>
                </div>
                <div>
                  <span>Routed</span>
                  <strong>{army.routed}</strong>
                </div>
                <div>
                  <span>Downed</span>
                  <strong>{army.downed}</strong>
                </div>
              </div>
              <h3>Losses by cause</h3>
              {casualtyEntries.length === 0 ? (
                <p className="empty-note">No losses recorded.</p>
              ) : (
                <ul className="compact-list">
                  {casualtyEntries.map(([cause, count]) => (
                    <li key={cause}>
                      <span>{DAMAGE_CAUSE_LABEL[cause as keyof typeof DAMAGE_CAUSE_LABEL]}</span>
                      <strong>{count}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
        <details className="panel report-details wide">
          <summary>Final carried ammunition</summary>
          <div className="ammo-grid">
            {(["A", "B"] as const).map((armyId) => (
              <div className={`ammo-column army-${armyId.toLowerCase()}`} key={armyId}>
                <h3>{armyId === "A" ? armyALabel : armyBLabel}</h3>
                {result.report.armies[armyId].ammo.length === 0 ? (
                  <p>No carried ammunition recorded.</p>
                ) : (
                  <ul className="ammo-list">
                    {result.report.armies[armyId].ammo.map((entry) => (
                      <li key={entry.weaponId}>
                        <strong>{entry.displayName}</strong>
                        <dl className="ammo-stat-grid">
                          {ammoStatsFor(entry).map((stat) => (
                            <div
                              className={stat.tone ? `stat-${stat.tone}` : undefined}
                              key={stat.label}
                            >
                              <dt>{stat.label}</dt>
                              <dd>{stat.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </details>
        <details className="panel report-details">
          <summary>Morale</summary>
          <dl className="report-definition-list">
            <dt>Units routed</dt>
            <dd>{result.report.morale.unitsRouted}</dd>
            <dt>Formation breaks</dt>
            <dd>{result.report.morale.formationBreaks}</dd>
            <dt>Fear effects</dt>
            <dd>{result.report.morale.fearEvents}</dd>
            <dt>First rout</dt>
            <dd>
              {result.report.morale.firstRout
                ? `${describeSquad(registry, result, result.report.morale.firstRout.squadId)} at ${formatTime(result.report.morale.firstRout.time)}`
                : "None"}
            </dd>
            <dt>Army collapse</dt>
            <dd>
              {result.report.morale.armyCollapses.length > 0
                ? result.report.morale.armyCollapses
                    .map(
                      (collapse) =>
                        `${collapse.armyId === "A" ? armyALabel : armyBLabel} at ${formatTime(collapse.time)}`,
                    )
                    .join(", ")
                : "None"}
            </dd>
          </dl>
        </details>
        <details className="panel report-details">
          <summary>Model metrics</summary>
          <dl className="metric-list">
            {Object.entries(result.report.metrics).map(([key, value]) => (
              <div className="metric-row" key={key}>
                <dt>{formatMetricLabel(key)}</dt>
                <dd>{formatMetricValue(key, value)}</dd>
              </div>
            ))}
          </dl>
        </details>
        {result.warnings.length > 0 && (
          <article className="panel wide">
            <h2>Runtime warnings</h2>
            <DiagnosticsList diagnostics={result.warnings} />
          </article>
        )}
      </section>
    </main>
  );
};

const BattleApp = () => {
  const registry = useMemo(() => loadContentRegistry(), []);
  const sampleSetup = useMemo(() => createDefaultSetup(registry), [registry]);
  const developerModeRequested = useMemo(
    () => new URLSearchParams(window.location.search).get("dev") === "true",
    [],
  );
  const [setup, setSetup] = useState<BattleSetupDraft>(() => loadStoredSetup(registry));
  const [screen, setScreen] = useState<Screen>("title");
  const [loading, setLoading] = useState<LoadingState>({
    step: "Preparing terrain...",
    progress: 0,
  });
  const [result, setResult] = useState<BattleResult | null>(null);
  const resultRef = useRef<BattleResult | null>(null);
  const [simulationError, setSimulationError] = useState<SimulationError | null>(null);
  const [developerMode, setDeveloperMode] = useState(developerModeRequested);
  const [developerControlsAvailable, setDeveloperControlsAvailable] =
    useState(developerModeRequested);
  const workerRef = useRef<Worker | null>(null);
  const activeRequestRef = useRef<string | null>(null);
  const workerTimeoutRef = useRef<number | undefined>(undefined);
  const resultTransitionTimeoutRef = useRef<number | undefined>(undefined);
  const historyReadyRef = useRef(false);
  const historyPopRef = useRef(false);
  const previousScreenRef = useRef<Screen>("title");

  const clearSimulationTimers = useCallback(() => {
    if (workerTimeoutRef.current !== undefined) {
      window.clearTimeout(workerTimeoutRef.current);
      workerTimeoutRef.current = undefined;
    }
    if (resultTransitionTimeoutRef.current !== undefined) {
      window.clearTimeout(resultTransitionTimeoutRef.current);
      resultTransitionTimeoutRef.current = undefined;
    }
  }, []);

  const stopActiveSimulation = useCallback(() => {
    clearSimulationTimers();
    workerRef.current?.terminate();
    workerRef.current = null;
    activeRequestRef.current = null;
  }, [clearSimulationTimers]);

  useEffect(() => {
    resultRef.current = result;
  }, [result]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as { screen?: unknown } | null;
      const hashValue = window.location.hash.replace(/^#/, "");
      const stateScreen = typeof state?.screen === "string" ? state.screen : undefined;
      const requested =
        stateScreen === "loading" || hashValue === "preparing"
          ? "loading"
          : stateScreen && NAVIGABLE_SCREENS.has(stateScreen as Screen)
            ? (stateScreen as Screen)
            : NAVIGABLE_SCREENS.has(hashValue as Screen)
              ? (hashValue as Screen)
              : "title";
      const cannotRestoreResult =
        (requested === "playback" || requested === "report") && !resultRef.current;
      const nextScreen =
        requested === "loading" || requested === "error" || cannotRestoreResult
          ? "setup"
          : requested;
      historyPopRef.current = true;
      stopActiveSimulation();
      setSimulationError(null);
      if (nextScreen !== requested || window.location.hash !== `#${nextScreen}`) {
        window.history.replaceState(
          { screen: nextScreen },
          "",
          `${window.location.pathname}${window.location.search}#${nextScreen}`,
        );
      }
      setScreen(nextScreen);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [stopActiveSimulation]);

  useEffect(() => {
    if (!historyReadyRef.current) {
      window.history.replaceState(
        { screen },
        "",
        `${window.location.pathname}${window.location.search}#${screen}`,
      );
      historyReadyRef.current = true;
      previousScreenRef.current = screen;
      return;
    }
    if (historyPopRef.current) {
      historyPopRef.current = false;
      previousScreenRef.current = screen;
      return;
    }

    const previous = previousScreenRef.current;
    const method = previous === "loading" ? "replaceState" : "pushState";
    const hash = screen === "loading" ? "preparing" : screen;
    window.history[method](
      { screen },
      "",
      `${window.location.pathname}${window.location.search}#${hash}`,
    );
    previousScreenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (
        (event.key === "`" || event.key === "~") &&
        !event.repeat &&
        !event.isComposing &&
        !isEditableTarget(event.target)
      ) {
        setDeveloperControlsAvailable(true);
        setDeveloperMode((enabled) => !enabled);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    document.title = SCREEN_TITLES[screen];
    window.scrollTo({ behavior: "auto", left: 0, top: 0 });
    const focusFrame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("[data-screen-heading]")?.focus({
        preventScroll: true,
      });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [screen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SETUP_STORAGE_KEY, JSON.stringify(setup));
    } catch {
      // Device-local persistence is a convenience; the battle builder still works without it.
    }
  }, [setup]);

  const startBattle = useCallback(
    (draftOverride?: BattleSetupDraft) => {
      const draft = draftOverride ?? setup;
      const diagnostics = validateBattleSetupDraft(draft, registry);
      if (diagnostics.length > 0) {
        stopActiveSimulation();
        if (draftOverride) {
          setSetup(draft);
        }
        setResult(null);
        setSimulationError(null);
        setScreen("setup");
        return;
      }
      stopActiveSimulation();
      setResult(null);
      setSimulationError(null);
      setLoading({ step: "Preparing terrain...", progress: 0.04 });
      setScreen("loading");

      const requestId = crypto.randomUUID();
      activeRequestRef.current = requestId;
      const startedAt = performance.now();
      let worker: Worker;
      try {
        worker = new Worker(new URL("../workers/simulationWorker.ts", import.meta.url), {
          type: "module",
        });
      } catch (error) {
        activeRequestRef.current = null;
        setSimulationError({
          title: "Worker could not start",
          message: "The browser could not construct the simulation worker.",
          diagnostics: [
            "No simulation request was sent. Try reloading the page, then run the battle again.",
          ],
          developerDetail: developerDetailFor(error),
        });
        setScreen("error");
        return;
      }
      workerRef.current = worker;

      const isActiveWorker = () =>
        activeRequestRef.current === requestId && workerRef.current === worker;

      const releaseWorker = () => {
        if (workerRef.current === worker) {
          worker.terminate();
          workerRef.current = null;
        }
      };

      const failSimulation = (error: SimulationError) => {
        if (activeRequestRef.current !== requestId) {
          return;
        }
        clearSimulationTimers();
        releaseWorker();
        activeRequestRef.current = null;
        setSimulationError(error);
        setScreen("error");
      };

      workerTimeoutRef.current = window.setTimeout(() => {
        failSimulation({
          title: "Simulation timed out",
          message: "The worker did not finish in time, so it was stopped cleanly.",
          diagnostics: [
            "Try reducing unit counts or simplifying the battle, then run the simulation again.",
          ],
        });
      }, SIMULATION_TIMEOUT_MS);

      worker.onerror = (event) => {
        event.preventDefault();
        failSimulation({
          title: "Worker crashed",
          message: "The simulation worker reported an uncaught error.",
          diagnostics: [event.message],
          developerDetail: `${event.filename}:${event.lineno}:${event.colno}`,
        });
      };

      worker.onmessageerror = () => {
        failSimulation({
          title: "Worker response could not be read",
          message: "The simulation worker returned a message the app could not deserialize.",
          diagnostics: ["No battle result was accepted from the worker."],
        });
      };

      worker.onmessage = (event: MessageEvent<SimulationWorkerResponse>) => {
        const response = event.data;
        const acceptsUnknownIncompatibleRequest =
          response.type === "incompatible_request" && response.requestId === "unknown-request";
        if (
          !isActiveWorker() ||
          (response.requestId !== requestId && !acceptsUnknownIncompatibleRequest)
        ) {
          return;
        }
        if (response.protocolVersion !== WORKER_PROTOCOL_VERSION) {
          failSimulation({
            title: "Worker protocol mismatch",
            message: "The simulation worker and app shell are speaking different protocols.",
            diagnostics: [`Expected protocol ${WORKER_PROTOCOL_VERSION}.`],
          });
          return;
        }
        if (response.type === "progress") {
          setLoading({ step: response.step, progress: response.progress });
          return;
        }
        if (response.type === "result") {
          if (workerTimeoutRef.current !== undefined) {
            window.clearTimeout(workerTimeoutRef.current);
            workerTimeoutRef.current = undefined;
          }
          releaseWorker();
          const finish = () => {
            if (activeRequestRef.current !== requestId) {
              return;
            }
            resultTransitionTimeoutRef.current = undefined;
            activeRequestRef.current = null;
            setResult(response.result);
            setScreen("playback");
          };
          const elapsed = performance.now() - startedAt;
          resultTransitionTimeoutRef.current = window.setTimeout(
            finish,
            Math.max(0, 450 - elapsed),
          );
          return;
        }
        if (response.type === "validation_failure") {
          clearSimulationTimers();
          releaseWorker();
          activeRequestRef.current = null;
          setSimulationError(null);
          setScreen("setup");
          return;
        }
        if (response.type === "incompatible_request") {
          failSimulation({
            title: "Worker request was rejected",
            message: response.message,
            diagnostics: ["The app and worker did not agree on the simulation request contract."],
            developerDetail: response.developerDetail,
          });
          return;
        }
        failSimulation({
          title: "Simulation failed",
          message: response.message,
          diagnostics: ["The worker stopped before producing a battle result."],
          developerDetail: response.developerDetail,
        });
      };

      const request: SimulationWorkerRequest = {
        protocolVersion: WORKER_PROTOCOL_VERSION,
        type: "start_simulation",
        requestId,
        setup: structuredClone(draft),
      };
      worker.postMessage(request);
    },
    [clearSimulationTimers, registry, setup, stopActiveSimulation],
  );

  const runNewSeed = useCallback(() => {
    const nextSetup = { ...structuredClone(setup), seed: createSeed() };
    setSetup(nextSetup);
    startBattle(nextSetup);
  }, [setup, startBattle]);

  const backToSetup = useCallback(() => {
    stopActiveSimulation();
    setSimulationError(null);
    setScreen("setup");
  }, [stopActiveSimulation]);

  useEffect(() => stopActiveSimulation, [stopActiveSimulation]);

  if (screen === "title") {
    return (
      <TitleScreen
        registry={registry}
        setup={sampleSetup}
        onCustomize={() => setScreen("setup")}
        onStart={() => {
          const nextSample = createDefaultSetup(registry);
          setSetup(nextSample);
          startBattle(nextSample);
        }}
      />
    );
  }
  if (screen === "loading") {
    return <LoadingScreen loading={loading} onBack={backToSetup} />;
  }
  if (screen === "error" && simulationError) {
    return (
      <SimulationErrorScreen
        error={simulationError}
        onBack={backToSetup}
        onRetry={() => startBattle()}
      />
    );
  }
  if (screen === "playback" && result) {
    return (
      <PlaybackScreen
        registry={registry}
        result={result}
        onReport={() => setScreen("report")}
        onBackToSetup={backToSetup}
        onRerun={() => startBattle()}
        onRunNewSeed={runNewSeed}
        developerMode={developerMode}
        showDeveloperControls={developerControlsAvailable}
        setDeveloperMode={setDeveloperMode}
      />
    );
  }
  if (screen === "report" && result) {
    return (
      <ReportScreen
        registry={registry}
        result={result}
        onBack={backToSetup}
        onReplay={() => setScreen("playback")}
        onRunNewSeed={runNewSeed}
      />
    );
  }
  return (
    <SetupScreen
      registry={registry}
      setup={setup}
      setSetup={setSetup}
      onBackToTitle={() => setScreen("title")}
      onStart={startBattle}
    />
  );
};

export const App = () => (
  <AppErrorBoundary>
    <BattleApp />
  </AppErrorBoundary>
);
