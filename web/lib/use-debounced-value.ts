"use client";
import { useEffect, useState } from "react";

export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (value === "" || delayMs <= 0) {
      const immediate = window.setTimeout(() => setDebounced(value), 0);
      return () => window.clearTimeout(immediate);
    }
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return value === "" ? value : debounced;
}
