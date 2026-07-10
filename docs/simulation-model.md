# Simulation Model

## Scope

The simulator is an evidence-informed abstraction for ridiculous what-if battles. It uses SI-style units where practical and normalized values where direct physical modeling would overstate precision.

## Fixed Step

- Authoritative tick: `0.2` seconds.
- Timeline sample interval: `0.4` seconds.
- Maximum simulated duration: `1,200` seconds.
- Termination: Army A victory, Army B victory, draw, or stalemate.

## Unit State

Health, morale, and bleeding are independent dimensions.

- Dead and downed units cannot move or attack.
- Routing units are alive but combat ineffective. They flee toward their own edge of the field and can rally if left alone long enough.
- Combat Androids use the `no_morale` trait and do not rout.
- Lethal damage does not always kill outright. Unless the hit is catastrophic (heavy overkill, explosion, trampling, or a critical head wound), the target may instead go down. Downed units may stabilize, or bleed out on a timer set by their bleeding severity (severe ~10 s, light ~32 s).

## Stats

- `baseHealth`: durability before wounds and armor effects.
- `baseMorale`: starting willingness to remain combat effective.
- `training`: weapon handling, melee skill, and stress resistance.
- `awareness`: target selection and threat response.
- `speed`: meters per second before terrain, formation, wounds, and armor modifiers.
- `armor`: normalized protection against melee, ballistic, explosive, and energy damage.
- `fear`: morale pressure caused at close range.
- `suppressionResistance`: resistance to combat stress and incoming fire.

Normalized fields are reference values, not exact measurements. `50` means competent baseline; values above `80` mean elite or extreme within the v1 roster.

## Ranged Combat

Ranged attacks are probability-based event records. Hit chance combines:

- weapon base accuracy
- shooter training
- shooter morale
- wound state
- range
- terrain visibility
- target cover
- target movement
- target size
- suppression
- elevation

The final chance is clamped to `0.01` through `0.95`. Guns are never perfectly accurate.

## Melee Combat

Melee attacks account for reach, damage, armor, formation cohesion, charge state, target size, morale, and wounds. Once contact occurs, damage is intentionally fast and dangerous.

## Ammo and Explosives

Weapons with magazines track remaining ammunition, magazine state, reload time, and cooldown. Explosive friendly fire is allowed only for explosive weapons. Modern units avoid explosives when allies are inside the blast radius unless stress or visibility creates a deterministic mistake.

## Wounds and Bleeding

Wounds can affect head, torso, left arm, right arm, left leg, or right leg. Torso and critical wounds can cause bleeding. Severe bleeding can kill downed units.

## Stamina

Stamina drains while charging, fighting in melee, routing, and (slowly) advancing; it recovers while firing, reloading, or holding position. Low stamina slows movement (down to 72 % speed) and weakens melee damage (down to 75 %). Leg wounds also cost stamina.

## Morale and Formations

Morale falls from damage, suppression, nearby fear, formation breaks, and watching nearby allies die or rout. Casualty shock scales with how mauled the observer's own squad already is, so decimated squads break progressively faster. Cohesive formations improve morale and defense until enough casualties or cohesion loss breaks them.

A unit routs when its morale falls to its break threshold (8 for fearless units, 24 for animals, 18 otherwise), but only once its army has been nearly wiped out: while less than 70 % of the army is dead or downed, broken units hold the line as "shaken" instead of fleeing. Rampage-trait units charge instead of routing. Routed units flee away from enemy concentration, count as combat ineffective, and are deprioritized as targets. A routed unit left unpressured for about ten seconds recovers morale and can rally back into the fight. If 65 % of an army's morale-capable units are routing at once, the army registers a morale collapse.

## Terrain

- Open field: sparse cover, long sight lines, gently rolling ground.
- Forest: tree blockers, movement penalty, reduced visibility, undulating floor.
- Urban blocks: building blockers, high cover density, close-range sight lines, flat street grid.
- Rocky hills: rocks, movement penalty, elevation modifiers, pronounced smooth ridges.

Non-urban terrain height comes from a deterministic integer-lattice value noise (no transcendental functions), so unit elevations are bit-identical across JS engines. Relief fades flat near the battlefield boundary.

Line of sight is a deterministic simplified obstacle check rather than physical projectile collision.

Cover is capacity-limited and threat-relative. Trees provide one reservable fighting position, rock
capacity scales from one to four soldiers using a 1.4 m compact slot-width abstraction, and buildings
provide one reservable position at each corner. A unit receives cover only from a slot on the protected
side of the obstacle; occupied slots make it choose another obstacle instead of piling onto the same point.

## Outcome Rules

An army loses when it has no combat-effective units: every survivor is dead, downed, or routing. Mutual elimination in the same tick is a draw, and both armies losing combat effectiveness in the same tick is also a draw. If neither army can affect the other, or the maximum duration is reached, the result is a stalemate.
