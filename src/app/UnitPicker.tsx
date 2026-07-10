import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Search } from "lucide-react";
import { Fragment, useId, useMemo, useState } from "react";
import type { UnitCategory, UnitDefinition } from "../domain/battle";

const categoryLabels: Record<UnitCategory, string> = {
  historical: "Historical",
  modern: "Modern",
  animal: "Animals",
  fiction: "Fiction",
};

const categoryOrder: UnitCategory[] = ["historical", "modern", "animal", "fiction"];

type UnitPickerProps = {
  units: UnitDefinition[];
  value: string;
  onChange: (value: string) => void;
};

export const UnitPicker = ({ units, value, onChange }: UnitPickerProps) => {
  const labelId = useId();
  const valueId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = units.find((unit) => unit.id === value);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const groupedUnits = useMemo(
    () =>
      categoryOrder
        .map((category) => ({
          category,
          units: units.filter((unit) => {
            if (unit.category !== category) {
              return false;
            }
            if (!normalizedQuery) {
              return true;
            }
            return [unit.displayName, unit.role, unit.description, unit.representativeEra]
              .join(" ")
              .toLocaleLowerCase()
              .includes(normalizedQuery);
          }),
        }))
        .filter((group) => group.units.length > 0),
    [normalizedQuery, units],
  );

  return (
    <div className="select-menu-field unit-picker-field">
      <span className="field-label" id={labelId}>
        Unit
      </span>
      <DropdownMenu.Root
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setQuery("");
          }
        }}
      >
        <DropdownMenu.Trigger asChild>
          <button
            aria-labelledby={`${labelId} ${valueId}`}
            className="select-menu-trigger unit-picker-trigger"
            type="button"
          >
            <span className="unit-picker-trigger-copy" id={valueId}>
              <strong>{selected?.displayName ?? "Choose a unit"}</strong>
              {selected && <small>{selected.role}</small>}
            </span>
            <ChevronDown aria-hidden="true" size={16} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            aria-label="Choose a unit"
            className="select-menu-content unit-picker-content"
            collisionPadding={12}
            sideOffset={8}
          >
            <div
              className="unit-picker-search"
              onKeyDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <Search aria-hidden="true" size={16} />
              <input
                aria-label="Search units"
                autoCapitalize="none"
                autoComplete="off"
                placeholder="Search units"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div aria-live="polite" className="unit-picker-results-count">
              {groupedUnits.reduce((total, group) => total + group.units.length, 0)} matches
            </div>
            {groupedUnits.length === 0 ? (
              <p className="unit-picker-empty">No units match that search.</p>
            ) : (
              <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
                {groupedUnits.map((group) => (
                  <Fragment key={group.category}>
                    <DropdownMenu.Label className="unit-picker-group-label">
                      {categoryLabels[group.category]}
                    </DropdownMenu.Label>
                    {group.units.map((unit) => (
                      <DropdownMenu.RadioItem
                        className="select-menu-item unit-picker-item"
                        key={unit.id}
                        value={unit.id}
                      >
                        <span className="select-menu-item-check">
                          <DropdownMenu.ItemIndicator>
                            <Check aria-hidden="true" size={14} />
                          </DropdownMenu.ItemIndicator>
                        </span>
                        <span className="unit-picker-option-copy">
                          <strong>{unit.displayName}</strong>
                          <small>{unit.role}</small>
                          <span>{unit.description}</span>
                        </span>
                      </DropdownMenu.RadioItem>
                    ))}
                  </Fragment>
                ))}
              </DropdownMenu.RadioGroup>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
};
