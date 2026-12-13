"use client";
import { useLayoutEffect, useRef } from "react";

export type SelectOption = {
  id: string;
  name: string;
};

export function SyncedSelect({
  ariaLabel,
  value,
  options,
  loaded = false,
  emptyLabel,
  unavailableLabel,
  disabled = false,
  onChange,
}: {
  ariaLabel: string;
  value: string;
  options: readonly SelectOption[];
  loaded?: boolean;
  emptyLabel: string;
  unavailableLabel: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLSelectElement>(null);
  const hasOption = Boolean(value) && options.some((item) => item.id === value);
  const showUnavailable = Boolean(value) && loaded && !hasOption;
  const resolvedValue = hasOption || showUnavailable ? value : "";

  useLayoutEffect(() => {
    if (ref.current && ref.current.value !== resolvedValue) {
      ref.current.value = resolvedValue;
    }
  }, [resolvedValue, options]);

  return (
    <select
      ref={ref}
      aria-label={ariaLabel}
      disabled={disabled}
      value={resolvedValue}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{emptyLabel}</option>
      {showUnavailable ? (
        <option value={value} disabled>
          {unavailableLabel}
        </option>
      ) : null}
      {options.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </select>
  );
}
