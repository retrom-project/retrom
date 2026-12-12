"use client";
import { useId } from "react";
import type { ReactNode } from "react";

/**
 * Renders a labeled form field whose heading uses `aria-labelledby` rather than
 * a `<label>` wrapper, preventing clicks on the heading text or trailing row
 * whitespace from focusing the control or opening combobox dropdowns.
 */
export function FormField({
  label,
  full = false,
  children,
}: {
  label: string;
  full?: boolean;
  children: (labelId: string) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div className={`field${full ? " full" : ""}`}>
      <span id={labelId} className="field-label">{label}</span>
      {children(labelId)}
    </div>
  );
}
