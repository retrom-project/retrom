import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { clearRuntimeCatalogCache } from "@/lib/runtime-catalog-cache";

afterEach(() => {
  clearRuntimeCatalogCache();
});

// jsdom has no layout engine or ResizeObserver; components observing size receive no resize notifications in unit tests.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
