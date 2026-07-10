import { Check } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { TerrainDefinition } from "../domain/battle";

type TerrainPickerProps = {
  terrains: TerrainDefinition[];
  value: string;
  onChange: (value: string) => void;
};

export const TerrainPicker = ({ terrains, value, onChange }: TerrainPickerProps) => {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const radiogroup = event.currentTarget.parentElement;
    const options = radiogroup
      ? [...radiogroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      : [];
    let nextOption: HTMLButtonElement | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextOption =
        event.currentTarget.nextElementSibling instanceof HTMLButtonElement
          ? event.currentTarget.nextElementSibling
          : options.at(0);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextOption =
        event.currentTarget.previousElementSibling instanceof HTMLButtonElement
          ? event.currentTarget.previousElementSibling
          : options.at(-1);
    } else if (event.key === "Home") {
      nextOption = options.at(0);
    } else if (event.key === "End") {
      nextOption = options.at(-1);
    }
    const nextTerrain = nextOption?.dataset.terrainId;
    if (nextOption && nextTerrain) {
      event.preventDefault();
      onChange(nextTerrain);
      nextOption.focus();
    }
  };

  return (
    <fieldset className="terrain-picker">
      <legend>Terrain</legend>
      <div className="terrain-picker-grid" role="radiogroup" aria-label="Terrain">
        {terrains.map((terrain) => {
          const selected = terrain.id === value;
          return (
            <button
              aria-checked={selected}
              className={selected ? "terrain-option selected" : "terrain-option"}
              data-terrain-id={terrain.id}
              key={terrain.id}
              role="radio"
              tabIndex={selected ? 0 : -1}
              type="button"
              onClick={() => onChange(terrain.id)}
              onKeyDown={handleKeyDown}
            >
              <span
                aria-hidden="true"
                className={`terrain-option-visual terrain-${terrain.id.replaceAll("_", "-")}`}
              />
              <span className="terrain-option-copy">
                <strong>{terrain.displayName}</strong>
                <small>{terrain.description}</small>
              </span>
              {selected && (
                <span aria-hidden="true" className="terrain-option-check">
                  <Check size={14} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
};
