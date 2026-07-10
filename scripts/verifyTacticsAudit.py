#!/usr/bin/env python3
"""Independently verify tactics-audit arithmetic and coverage invariants."""

from __future__ import annotations

import json
import math
import sys
from collections import defaultdict
from typing import Any


class VerificationError(AssertionError):
    pass


checks = 0


def require(condition: bool, message: str) -> None:
    global checks
    checks += 1
    if not condition:
        raise VerificationError(message)


def close(actual: float, expected: float, label: str, tolerance: float = 1e-9) -> None:
    require(
        math.isclose(actual, expected, rel_tol=tolerance, abs_tol=tolerance),
        f"{label}: expected {expected}, received {actual}",
    )


def parse_payload(raw: str) -> dict[str, Any]:
    raw = raw.strip()
    marker = "TACTICS_AUDIT_JSON="
    if marker in raw:
        raw = raw.rsplit(marker, 1)[1].splitlines()[0]
    require(bool(raw), "No tactics-audit JSON was provided on stdin")
    payload = json.loads(raw)
    require(isinstance(payload, dict), "Tactics-audit payload must be an object")
    return payload


def validate_scalar(stats: dict[str, Any], label: str) -> None:
    count = stats["count"]
    total = stats["sum"]
    mean = stats["mean"]
    maximum = stats["max"]
    require(isinstance(count, int) and count >= 0, f"{label}.count must be a non-negative integer")
    require(isinstance(total, (int, float)) and math.isfinite(total), f"{label}.sum must be finite")
    if count == 0:
        close(float(total), 0.0, f"{label}.empty sum")
        require(mean is None, f"{label}.mean must be null when empty")
        require(maximum is None, f"{label}.max must be null when empty")
        return
    require(isinstance(mean, (int, float)) and math.isfinite(mean), f"{label}.mean must be finite")
    require(
        isinstance(maximum, (int, float)) and math.isfinite(maximum),
        f"{label}.max must be finite",
    )
    close(float(mean), float(total) / count, f"{label}.mean")
    require(
        maximum >= mean or math.isclose(maximum, mean, rel_tol=1e-9, abs_tol=1e-9),
        f"{label}.max must be at least its mean",
    )


def validate_action_mix(unit: dict[str, Any], actions: list[str], label: str) -> None:
    counts = unit["actionCounts"]
    shares = unit["actionSharesPct"]
    observations = unit["activeActionObservations"]
    require(set(counts) == set(actions), f"{label} action-count keys do not match actionNames")
    require(set(shares) == set(actions), f"{label} action-share keys do not match actionNames")
    require(
        isinstance(observations, int) and observations >= 0,
        f"{label}.activeActionObservations must be non-negative",
    )
    for action in actions:
        require(
            isinstance(counts[action], int) and counts[action] >= 0,
            f"{label}.{action} count must be a non-negative integer",
        )
    require(sum(counts.values()) == observations, f"{label} action counts do not sum to observations")
    for action in actions:
        expected = counts[action] / observations * 100 if observations else 0.0
        close(float(shares[action]), expected, f"{label}.{action} share")
    expected_total = 100.0 if observations else 0.0
    close(sum(float(shares[action]) for action in actions), expected_total, f"{label} share total")


def event_value(unit: dict[str, Any], event_name: str, key: str) -> float | None:
    event = unit[event_name]
    if event is None:
        return None
    value = event[key]
    return None if value is None else float(value)


def merge_scalar_values(target: dict[str, float | int | None], source: dict[str, Any]) -> None:
    target["sum"] = float(target["sum"]) + float(source["sum"])
    target["count"] = int(target["count"]) + int(source["count"])
    if source["max"] is not None:
        current = target["max"]
        target["max"] = float(source["max"]) if current is None else max(float(current), source["max"])


def compare_scalar(actual: dict[str, Any], expected: dict[str, Any], label: str) -> None:
    close(float(actual["sum"]), float(expected["sum"]), f"{label}.sum")
    require(actual["count"] == expected["count"], f"{label}.count aggregate mismatch")
    if expected["max"] is None:
        require(actual["max"] is None, f"{label}.max should be null")
        require(actual["mean"] is None, f"{label}.mean should be null")
    else:
        close(float(actual["max"]), float(expected["max"]), f"{label}.max")
        close(
            float(actual["mean"]),
            float(expected["sum"]) / int(expected["count"]),
            f"{label}.mean",
        )


def empty_expected(actions: list[str]) -> dict[str, Any]:
    return {
        "battles": 0,
        "wins": 0,
        "losses": 0,
        "draws": 0,
        "terrains": set(),
        "startingUnits": 0,
        "survivors": 0,
        "dead": 0,
        "wounded": 0,
        "routed": 0,
        "downed": 0,
        "activeActionObservations": 0,
        "actionCounts": {action: 0 for action in actions},
        "firstShotTimeSeconds": {"sum": 0.0, "count": 0, "max": None},
        "firstShotDistanceM": {"sum": 0.0, "count": 0, "max": None},
        "firstMeleeTimeSeconds": {"sum": 0.0, "count": 0, "max": None},
        "firstMeleeDistanceM": {"sum": 0.0, "count": 0, "max": None},
        "forwardTravelM": {"sum": 0.0, "count": 0, "max": None},
        "lateralTravelM": {"sum": 0.0, "count": 0, "max": None},
        "lateralSpreadM": {"sum": 0.0, "count": 0, "max": None},
        "formationRadiusM": {"sum": 0.0, "count": 0, "max": None},
        "formationCohesion": {"sum": 0.0, "count": 0, "max": None},
    }


def verify(payload: dict[str, Any]) -> None:
    require(payload.get("schemaVersion") == 1, "Unsupported tactics-audit schema version")
    require(bool(payload.get("simulationVersion")), "simulationVersion is required")
    require(bool(payload.get("contentVersion")), "contentVersion is required")
    require(bool(payload.get("contentHash")), "contentHash is required")

    actions = payload["actionNames"]
    terrains = payload["coverage"]["terrainIds"]
    unit_ids = payload["coverage"]["unitTypeIds"]
    scenarios = payload["scenarios"]
    summaries = payload["unitTypes"]
    require(len(actions) == len(set(actions)) and len(actions) > 0, "actionNames must be unique")
    require(len(terrains) == 4 and len(set(terrains)) == 4, "Audit must cover four terrains")
    require(len(unit_ids) == 12 and len(set(unit_ids)) == 12, "Audit must cover twelve unit types")
    require(
        payload["coverage"]["scenarioCount"] == len(scenarios),
        "coverage.scenarioCount does not match scenarios",
    )
    require(len(scenarios) == 24, "The representative matrix must contain 24 battles")
    require(len(summaries) == len(unit_ids), "Unit summary count does not match coverage")
    require({summary["unitTypeId"] for summary in summaries} == set(unit_ids), "Summary IDs mismatch")

    expected: defaultdict[str, dict[str, Any]] = defaultdict(lambda: empty_expected(actions))
    scenario_ids: set[str] = set()
    total_observations = 0

    scalar_names = [
        "forwardTravelM",
        "lateralTravelM",
        "lateralSpreadM",
        "formationRadiusM",
        "formationCohesion",
    ]
    total_names = ["startingUnits", "survivors", "dead", "wounded", "routed", "downed"]

    for scenario in scenarios:
        label = f"scenario {scenario['id']}"
        require(scenario["id"] not in scenario_ids, f"Duplicate {label}")
        scenario_ids.add(scenario["id"])
        require(scenario["terrainId"] in terrains, f"{label} has unknown terrain")
        require(scenario["startingDistanceM"] > 0, f"{label} starting distance must be positive")
        require(scenario["durationSeconds"] >= 0, f"{label} duration must be non-negative")
        require(bool(scenario["resultHash"]), f"{label} result hash is required")
        require(len(scenario["unitTypes"]) == 2, f"{label} must contain exactly two unit types")
        require(
            {unit["armyId"] for unit in scenario["unitTypes"]} == {"A", "B"},
            f"{label} must contain armies A and B",
        )
        outcome = scenario["outcome"]["kind"]
        require(
            outcome in {"army_a_victory", "army_b_victory", "draw", "stalemate"},
            f"{label} has invalid outcome",
        )
        winner = "A" if outcome == "army_a_victory" else "B" if outcome == "army_b_victory" else None

        for unit in scenario["unitTypes"]:
            unit_label = f"{label}/{unit['unitTypeId']}"
            require(unit["unitTypeId"] in unit_ids, f"{unit_label} is absent from coverage")
            validate_action_mix(unit, actions, unit_label)
            total_observations += unit["activeActionObservations"]
            require(
                unit["startingUnits"] == unit["survivors"] + unit["dead"],
                f"{unit_label} starting units do not reconcile",
            )
            for name in total_names:
                require(
                    isinstance(unit[name], int) and unit[name] >= 0,
                    f"{unit_label}.{name} must be a non-negative integer",
                )
            for subset in ["wounded", "routed", "downed"]:
                require(unit[subset] <= unit["survivors"], f"{unit_label}.{subset} exceeds survivors")
            for scalar_name in scalar_names:
                validate_scalar(unit[scalar_name], f"{unit_label}.{scalar_name}")
            for event_name in ["firstShot", "firstMelee"]:
                event = unit[event_name]
                if event is not None:
                    require(
                        0 <= event["timeSeconds"] <= scenario["durationSeconds"] + 1e-9,
                        f"{unit_label}.{event_name} time is outside the battle",
                    )
                    if event["distanceM"] is not None:
                        require(event["distanceM"] >= 0, f"{unit_label}.{event_name} distance is negative")

            aggregate = expected[unit["unitTypeId"]]
            aggregate["battles"] += 1
            aggregate["terrains"].add(scenario["terrainId"])
            if winner is None:
                aggregate["draws"] += 1
            elif winner == unit["armyId"]:
                aggregate["wins"] += 1
            else:
                aggregate["losses"] += 1
            for name in total_names:
                aggregate[name] += unit[name]
            aggregate["activeActionObservations"] += unit["activeActionObservations"]
            for action in actions:
                aggregate["actionCounts"][action] += unit["actionCounts"][action]
            for scalar_name in scalar_names:
                merge_scalar_values(aggregate[scalar_name], unit[scalar_name])

            event_scalars = [
                ("firstShot", "timeSeconds", "firstShotTimeSeconds"),
                ("firstShot", "distanceM", "firstShotDistanceM"),
                ("firstMelee", "timeSeconds", "firstMeleeTimeSeconds"),
                ("firstMelee", "distanceM", "firstMeleeDistanceM"),
            ]
            for event_name, value_name, aggregate_name in event_scalars:
                value = event_value(unit, event_name, value_name)
                if value is not None:
                    target = aggregate[aggregate_name]
                    target["sum"] += value
                    target["count"] += 1
                    target["max"] = value if target["max"] is None else max(target["max"], value)

    for summary in summaries:
        unit_id = summary["unitTypeId"]
        label = f"summary {unit_id}"
        aggregate = expected[unit_id]
        require(summary["battles"] == aggregate["battles"], f"{label}.battles mismatch")
        require(summary["wins"] == aggregate["wins"], f"{label}.wins mismatch")
        require(summary["losses"] == aggregate["losses"], f"{label}.losses mismatch")
        require(summary["draws"] == aggregate["draws"], f"{label}.draws mismatch")
        require(
            summary["wins"] + summary["losses"] + summary["draws"] == summary["battles"],
            f"{label} outcomes do not sum to battles",
        )
        expected_win_rate = aggregate["wins"] / aggregate["battles"] * 100
        close(float(summary["winRatePct"]), expected_win_rate, f"{label}.winRatePct")
        require(set(summary["terrainIds"]) == set(terrains), f"{label} does not cover every terrain")
        require(set(summary["terrainIds"]) == aggregate["terrains"], f"{label}.terrainIds mismatch")
        for name in total_names + ["activeActionObservations"]:
            require(summary[name] == aggregate[name], f"{label}.{name} aggregate mismatch")
        validate_action_mix(summary, actions, label)
        require(summary["actionCounts"] == aggregate["actionCounts"], f"{label} action aggregate mismatch")
        for scalar_name in scalar_names + [
            "firstShotTimeSeconds",
            "firstShotDistanceM",
            "firstMeleeTimeSeconds",
            "firstMeleeDistanceM",
        ]:
            validate_scalar(summary[scalar_name], f"{label}.{scalar_name}")
            compare_scalar(summary[scalar_name], aggregate[scalar_name], f"{label}.{scalar_name}")

        require(
            payload["coverage"]["battlesPerUnitType"][unit_id] == aggregate["battles"],
            f"coverage battles mismatch for {unit_id}",
        )
        require(
            set(payload["coverage"]["terrainsPerUnitType"][unit_id]) == aggregate["terrains"],
            f"coverage terrains mismatch for {unit_id}",
        )

    require(total_observations > 0, "Audit produced no active action observations")
    print(
        "Tactics audit verification passed: "
        f"{len(scenarios)} scenarios, {len(unit_ids)} unit types, {len(terrains)} terrains, "
        f"{total_observations} active observations, {checks} arithmetic/coverage checks."
    )


def main() -> int:
    try:
        verify(parse_payload(sys.stdin.read()))
    except (VerificationError, KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
        print(f"Tactics audit verification failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
