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
  Gauge,
  LocateFixed,
  MapIcon,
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
  type ErrorInfo,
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
import { DAMAGE_CAUSE_LABEL, formatTime, summarizeOutcome } from "../domain/report";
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

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const createSeed = (): string => {
  const array = new Uint32Array(2);
  crypto.getRandomValues(array);
  return `${array[0]!.toString(16)}${array[1]!.toString(16)}`;
};

const createSquadId = (armyId: ArmyId, unitTypeId: string): string =>
  `${armyId}-${unitTypeId}-${crypto.randomUUID()}`;

const totalForArmy = (army: ArmyDraft): number =>
  army.squads.reduce((total, squad) => total + squad.count, 0);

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
          deterministic sandbox
        </p>
        <h1 id="title-card-heading">Impossible Battlegrounds</h1>
        <p>Set the matchup, run the simulation, inspect the aftermath.</p>
        <div className="title-actions">
          <button className="primary" type="button" onClick={onStart}>
            <Play size={18} />
            Start battle
          </button>
          <button className="secondary" type="button" onClick={onCustomize}>
            Customize setup
          </button>
        </div>
        <div className="title-card-meta" aria-label="Default scenario">
          <SummaryTile
            icon={<Shield size={18} />}
            label="Army A"
            tone="army-a"
            value={`${totalForArmy(setup.armyA)} units`}
          />
          <SummaryTile
            icon={<Crosshair size={18} />}
            label="Army B"
            tone="army-b"
            value={`${totalForArmy(setup.armyB)} units`}
          />
          <SummaryTile icon={<MapIcon size={18} />} label="Terrain" value={terrain} />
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
        <h1>Something broke before the battle could continue.</h1>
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
}: {
  registry: ContentRegistry;
  armyId: ArmyId;
  army: ArmyDraft;
  onChange: (army: ArmyDraft) => void;
}) => {
  const updateSquad = (index: number, next: SquadDraft) => {
    onChange({
      squads: army.squads.map((squad, squadIndex) => (squadIndex === index ? next : squad)),
    });
  };
  const addSquad = () => {
    onChange({
      squads: [...army.squads, defaultSquadForUnit(registry, registry.units[0]!.id, armyId)],
    });
  };
  return (
    <section
      className={`panel army-panel army-${armyId.toLowerCase()}`}
      aria-label={`Army ${armyId}`}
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
        {army.squads.map((squad, index) => {
          const unit = registry.unitMap.get(squad.unitTypeId)!;
          const aiProfile = registry.aiProfileMap.get(unit.aiProfile)!;
          const allowedLoadouts = unit.allowedLoadouts.map((id) => registry.loadoutMap.get(id)!);
          const currentLoadout = registry.loadoutMap.get(squad.loadoutId)!;
          const formationName = registry.formationMap.get(squad.formationId)!.displayName;
          const rowDiagnostics = squadDiagnostics(registry, squad);
          const diagnosticId = `${squad.id}-diagnostics`;
          return (
            <article
              aria-describedby={rowDiagnostics.length > 0 ? diagnosticId : undefined}
              aria-invalid={rowDiagnostics.length > 0 ? true : undefined}
              className={rowDiagnostics.length > 0 ? "squad-row has-diagnostics" : "squad-row"}
              key={squad.id}
            >
              <div className="squad-header">
                <div>
                  <span className="squad-index">Squad {index + 1}</span>
                  <strong>{unit.displayName}</strong>
                </div>
                <span className="role-badge">{roleLabels[squad.deploymentRole]}</span>
              </div>
              <div className="squad-main">
                <SelectMenu
                  label="Unit"
                  value={squad.unitTypeId}
                  options={registry.units.map((candidate) => ({
                    value: candidate.id,
                    label: candidate.displayName,
                  }))}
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
                    type="number"
                    value={squad.count}
                    onChange={(event) =>
                      updateSquad(index, {
                        ...squad,
                        count: Math.max(1, Number(event.target.value)),
                      })
                    }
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
                          <span>{key}</span>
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
                        label={key}
                        value={selectedToggleValue}
                        options={options.map((option) => ({ value: option, label: option }))}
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
                  aria-label="Deployment role"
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
                    onClick={() =>
                      onChange({
                        squads: army.squads.filter((_, squadIndex) => squadIndex !== index),
                      })
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </details>
              <DiagnosticsList compact diagnostics={rowDiagnostics} id={diagnosticId} />
            </article>
          );
        })}
      </div>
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
  const diagnostics = validateBattleSetupDraft(setup, registry);
  const odds = diagnostics.length === 0 ? estimateVagueOdds(setup, registry) : "Invalid setup";
  const warning = performanceWarningForCount(totalUnitsInDraft(setup));
  const diagnosticsId = "setup-validation-diagnostics";
  return (
    <main className="setup-layout">
      <header className="setup-header">
        <div className="header-copy">
          <p className="eyebrow header-eyebrow">
            <Gauge size={14} />
            Setup
          </p>
          <h1>Battle setup</h1>
          <p>Pick armies, terrain, distance, and seed.</p>
        </div>
        <div className="setup-header-actions">
          <button className="secondary" type="button" onClick={onBackToTitle}>
            <ArrowLeft size={16} />
            Title card
          </button>
          <div className="identity-pill">
            <Activity size={16} />
            v1 simulation
          </div>
        </div>
      </header>
      <section className="panel setup-controls command-panel">
        <div className="setup-controls-header">
          <div>
            <p className="eyebrow">Scenario</p>
            <h2>Run setup</h2>
          </div>
          <strong className="odds-pill">{odds}</strong>
        </div>
        <div className="setup-control-grid">
          <SelectMenu
            label="Terrain"
            value={setup.terrainId}
            options={registry.terrains.map((terrain) => ({
              value: terrain.id,
              label: terrain.displayName,
            }))}
            onChange={(nextTerrainId) => setSetup({ ...setup, terrainId: nextTerrainId })}
          />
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
          <label className="seed-label">
            <span>Seed</span>
            <input
              aria-describedby={diagnostics.length > 0 ? diagnosticsId : undefined}
              aria-invalid={!setup.seed.trim() ? true : undefined}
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
        <div aria-live="polite" className="odds-row">
          {warning && <span className="warning">{warning}</span>}
        </div>
        <DiagnosticsList diagnostics={diagnostics} id={diagnosticsId} />
        <button
          className="primary start-button"
          disabled={diagnostics.length > 0}
          type="button"
          onClick={() => onStart()}
        >
          <Play size={18} />
          Start battle
        </button>
      </section>
      <div className="armies-grid">
        <ArmyPanel
          registry={registry}
          armyId="A"
          army={setup.armyA}
          onChange={(armyA) => setSetup({ ...setup, armyA })}
        />
        <ArmyPanel
          registry={registry}
          armyId="B"
          army={setup.armyB}
          onChange={(armyB) => setSetup({ ...setup, armyB })}
        />
      </div>
    </main>
  );
};

const LoadingScreen = ({ loading, onBack }: { loading: LoadingState; onBack: () => void }) => {
  const progressPercent = Math.round(loading.progress * 100);
  return (
    <main aria-busy="true" className="loading-screen">
      <section aria-live="polite" className="panel loading-panel" role="status">
        <h1>Precomputing battle</h1>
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
            Back to setup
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
        <h1>{error.title}</h1>
        <p>{error.message}</p>
        <DiagnosticsList diagnostics={error.diagnostics} />
        {error.developerDetail && (
          <details>
            <summary>Developer details</summary>
            <pre>{error.developerDetail}</pre>
          </details>
        )}
        <div className="error-actions">
          <button className="primary" type="button" onClick={onRetry}>
            <RefreshCw size={16} />
            Retry
          </button>
          <button className="secondary" type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            Back to setup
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
  onSelectUnit,
  sceneRef,
}: {
  result: BattleResult;
  registry: ContentRegistry;
  time: number;
  developerMode: boolean;
  cameraPreset: CameraPresetId;
  selectedUnitId: string | undefined;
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
  }, [onSelectUnit, registry, result, sceneRef]);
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
    sceneRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset, sceneRef]);
  return (
    <canvas
      aria-describedby="battle-controls-hint"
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
  setDeveloperMode,
}: {
  registry: ContentRegistry;
  result: BattleResult;
  onReport: () => void;
  onBackToSetup: () => void;
  onRerun: () => void;
  onRunNewSeed: () => void;
  developerMode: boolean;
  setDeveloperMode: (enabled: boolean) => void;
}) => {
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>("overview");
  const [selectedUnitId, setSelectedUnitId] = useState(result.timeline.unitIds[0]);
  const sceneRef = useRef<BattleScene | null>(null);
  const lastFrame = useRef<number | undefined>(undefined);

  const selectCameraPreset = useCallback((preset: CameraPresetId) => {
    setCameraPreset(preset);
    sceneRef.current?.setCameraPreset(preset);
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

  useEffect(() => {
    let frame = 0;
    const tick = (now: number) => {
      if (playing) {
        const previous = lastFrame.current ?? now;
        const delta = (now - previous) / 1000;
        setTime((current) => Math.min(result.timeline.duration, current + delta * speed));
        lastFrame.current = now;
      } else {
        lastFrame.current = now;
      }
      frame = requestAnimationFrame(tick);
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
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("button, input, select, textarea, [contenteditable]")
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
        setTime((current) => Math.min(duration, Math.max(0, current + delta)));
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
  }, [result.timeline.duration, selectCameraPreset]);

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
    const dataUrl = sceneRef.current?.captureScreenshot();
    if (!dataUrl) {
      return;
    }
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `impossible-battlegrounds-${result.resultHash}.png`;
    link.click();
  };

  const replay = () => {
    lastFrame.current = undefined;
    setTime(0);
    setPlaying(true);
  };

  return (
    <main className="battle-layout">
      <section className="battle-stage">
        <BattleCanvas
          result={result}
          registry={registry}
          time={time}
          developerMode={developerMode}
          cameraPreset={cameraPreset}
          selectedUnitId={selectedUnitId}
          onSelectUnit={setSelectedUnitId}
          sceneRef={sceneRef}
        />
        <div className="stage-hint" id="battle-controls-hint">
          Space play/pause · ← → scrub · 1–4 speed · O/T/C views · F focus
        </div>
        <div
          aria-label="Camera views"
          className="camera-view-controls"
          data-active-view={cameraPreset}
          role="group"
        >
          <span className="camera-view-label">View</span>
          <button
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
              <span>Army A</span>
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
              <span>Total</span>
            </div>
            <div className="army-b-count">
              <strong>{battlefieldStatus.armyBLiving}</strong>
              <span>Army B</span>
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
              <span>{summarizeOutcome(result.report)}</span>
            </div>
            <button className="secondary" type="button" onClick={replay}>
              <RotateCcw size={16} />
              Replay
            </button>
            <button className="primary" type="button" onClick={onReport}>
              Report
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
              onChange={(event) => setTime(Number(event.target.value))}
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
            {PLAYBACK_SPEEDS.map((value) => (
              <button
                className={speed === value ? "selected" : ""}
                key={value}
                type="button"
                onClick={() => {
                  setSpeed(value);
                  setPlaying(true);
                }}
              >
                {value}x
              </button>
            ))}
            <button
              aria-label="Reset camera"
              title="Reset camera"
              type="button"
              onClick={() => selectCameraPreset("overview")}
            >
              <RotateCcw size={18} />
            </button>
            <button
              aria-label="Capture screenshot"
              title="Capture screenshot"
              type="button"
              onClick={capture}
            >
              <Camera size={18} />
            </button>
          </div>
          <div className="run-controls command-actions">
            <button className="secondary" type="button" onClick={replay}>
              <RotateCcw size={16} />
              Replay
            </button>
            <button className="secondary" type="button" onClick={onRerun}>
              <RefreshCw size={16} />
              Re-run
            </button>
            <button className="secondary" type="button" onClick={onRunNewSeed}>
              <Shuffle size={16} />
              New seed
            </button>
            <CopySeedButton seed={result.report.seed} />
          </div>
          <button className="primary action-wide" type="button" onClick={onReport}>
            <SkipForward size={16} />
            Skip to report
          </button>
          <button className="secondary action-wide" type="button" onClick={onBackToSetup}>
            Return to setup
          </button>
          <label className="check dev-toggle">
            <input
              checked={developerMode}
              type="checkbox"
              onChange={(event) => setDeveloperMode(event.target.checked)}
            />
            <span>Developer mode</span>
          </label>
        </div>
        <section className="panel alerts-panel">
          <h2>Battle log</h2>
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
        </section>
        <section className="panel inspection-panel">
          <h2>Unit inspection</h2>
          {selected && selectedDefinition && (
            <dl>
              <dt>Unit</dt>
              <dd>{selectedDefinition.displayName}</dd>
              <dt>Army</dt>
              <dd>{selected.armyId}</dd>
              <dt>Squad</dt>
              <dd>{selected.squadId}</dd>
              <dt>Status</dt>
              <dd>
                {selected.healthState}, {selected.moraleState}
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
              <dt>Ammo</dt>
              <dd>
                {selectedFinal
                  ? Object.entries(selectedFinal.ammo)
                      .map(([key, value]) => `${key}: ${value}`)
                      .join(", ") || "None"
                  : "None"}
              </dd>
              <dt>Weapon</dt>
              <dd>{selectedFinal?.currentWeaponId ?? "Unknown"}</dd>
              <dt>Wounds</dt>
              <dd>
                {selectedFinal?.wounds
                  .map((wound) => `${wound.location} ${wound.severity}`)
                  .join(", ") || "None"}
              </dd>
              <dt>Action</dt>
              <dd>{selected.currentAction}</dd>
              <dt>Formation</dt>
              <dd>
                {selected.formationId} ({Math.round(selected.formationCohesion)} cohesion)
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

const StrengthChart = ({ result }: { result: BattleResult }) => {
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
        <span className="legend-army-a">Army A</span>
        <span className="legend-army-b">Army B</span>
        <span className="legend-max">Peak {chart.maxCount} fighting units</span>
      </div>
      <svg
        aria-label="Fighting strength of both armies over the course of the battle"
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
      <div className="strength-chart-axis">
        <span>{formatTime(0)}</span>
        <span>{formatTime(result.timeline.duration)}</span>
      </div>
    </div>
  );
};

const ReportScreen = ({
  result,
  onBack,
  onReplay,
  onRunNewSeed,
}: {
  result: BattleResult;
  onBack: () => void;
  onReplay: () => void;
  onRunNewSeed: () => void;
}) => {
  const outcomeLabel = summarizeOutcome(result.report);
  return (
    <main className="report-layout">
      <header className="app-header report-header command-header">
        <div>
          <p className="eyebrow">Battle report</p>
          <h1>{outcomeLabel}</h1>
          <p>{result.outcome.reason}</p>
        </div>
        <div className="report-actions">
          <button className="secondary" type="button" onClick={onReplay}>
            <RotateCcw size={16} />
            Watch replay
          </button>
          <button className="secondary" type="button" onClick={onRunNewSeed}>
            <Shuffle size={16} />
            New seed
          </button>
          <CopySeedButton seed={result.report.seed} />
          <button className="secondary" type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            Setup
          </button>
        </div>
      </header>
      <section aria-label="Battle report sections" className="report-grid">
        <article className="panel report-hero wide">
          <div>
            <p className="eyebrow">At a glance</p>
            <h2>
              {result.report.totalSurvivors} / {result.report.totalStartingUnits} survived
            </h2>
          </div>
          <div className="stat-grid">
            <div>
              <span>Units</span>
              <strong>{result.report.totalStartingUnits}</strong>
            </div>
            <div>
              <span>Survivors</span>
              <strong>{result.report.totalSurvivors}</strong>
            </div>
            <div>
              <span>Dead</span>
              <strong>{result.report.totalDead}</strong>
            </div>
            <div>
              <span>Wounded</span>
              <strong>{result.report.totalWounded}</strong>
            </div>
            <div>
              <span>Routed</span>
              <strong>{result.report.totalRouted}</strong>
            </div>
            <div>
              <span>Downed</span>
              <strong>{result.report.armies.A.downed + result.report.armies.B.downed}</strong>
            </div>
          </div>
        </article>
        <article className="panel wide">
          <h2>Strength over time</h2>
          <StrengthChart result={result} />
        </article>
        <details className="panel report-details">
          <summary>Run details</summary>
          <dl className="report-definition-list">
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
              <h2>Army {armyId}</h2>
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
        <article className="panel wide">
          <h2>Key factors</h2>
          <ul className="factor-list">
            {result.report.keyFactors.map((factor) => (
              <li key={factor.label}>
                <strong>
                  {factor.label}: {factor.value}
                </strong>
                <span>{factor.evidence}</span>
              </li>
            ))}
          </ul>
        </article>
        <details className="panel report-details wide">
          <summary>Final carried ammunition</summary>
          <div className="ammo-grid">
            {(["A", "B"] as const).map((armyId) => (
              <div className={`ammo-column army-${armyId.toLowerCase()}`} key={armyId}>
                <h3>Army {armyId}</h3>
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
                ? `${result.report.morale.firstRout.squadId} at ${formatTime(result.report.morale.firstRout.time)}`
                : "None"}
            </dd>
            <dt>Army collapse</dt>
            <dd>
              {result.report.morale.armyCollapses.length > 0
                ? result.report.morale.armyCollapses
                    .map((collapse) => `Army ${collapse.armyId} at ${formatTime(collapse.time)}`)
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
  const [setup, setSetup] = useState<BattleSetupDraft>(() => createDefaultSetup(registry));
  const [screen, setScreen] = useState<Screen>("title");
  const [loading, setLoading] = useState<LoadingState>({
    step: "Preparing terrain...",
    progress: 0,
  });
  const [result, setResult] = useState<BattleResult | null>(null);
  const [simulationError, setSimulationError] = useState<SimulationError | null>(null);
  const [developerMode, setDeveloperMode] = useState(
    () => new URLSearchParams(window.location.search).get("dev") === "true",
  );
  const workerRef = useRef<Worker | null>(null);
  const activeRequestRef = useRef<string | null>(null);
  const workerTimeoutRef = useRef<number | undefined>(undefined);
  const resultTransitionTimeoutRef = useRef<number | undefined>(undefined);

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
    const listener = (event: KeyboardEvent) => {
      if (event.key === "`" || event.key === "~") {
        setDeveloperMode((enabled) => !enabled);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const startBattle = useCallback(
    (draftOverride?: BattleSetupDraft) => {
      const draft = draftOverride ?? setup;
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
          failSimulation({
            title: "Battle setup is invalid",
            message: response.message,
            diagnostics: response.diagnostics,
          });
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
    [clearSimulationTimers, setup, stopActiveSimulation],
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
        setup={setup}
        onCustomize={() => setScreen("setup")}
        onStart={() => startBattle()}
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
        setDeveloperMode={setDeveloperMode}
      />
    );
  }
  if (screen === "report" && result) {
    return (
      <ReportScreen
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
