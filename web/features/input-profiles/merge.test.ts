import { describe, expect, it } from "vitest";
import {
  buildSparseLayerBindings,
  cloneResolvedBindings,
  detectBindingConflicts,
  GLOBAL_SCHEMA_VARIANT,
  resolveBaseBindingsForScope,
  resolveEffectiveBindings,
  toRuntimeInputMapping,
} from "./merge";
import type { EffectiveInputProfiles, InputProfileBindings, InputSchemaVariant } from "./types";

const snesSchema: InputSchemaVariant = {
  mode: "STANDARD_PAD",
  maxLocalPorts: 2,
  actions: [
    { id: "dpad_up", label: "方向上", group: "direction" },
    { id: "south", label: "B 键", group: "action" },
    { id: "east", label: "A 键", group: "action" },
  ],
  defaults: {
    ports: {
      "0": {
        keyboard: { dpad_up: ["KeyW"], south: ["KeyK"], east: ["KeyJ"] },
        gamepad: {
          dpad_up: [{ kind: "button", index: 12 }],
          south: [{ kind: "button", index: 0 }],
          east: [{ kind: "button", index: 1 }],
        },
      },
      "1": {
        keyboard: { dpad_up: ["ArrowUp"], south: ["Numpad2"], east: ["Numpad1"] },
        gamepad: {
          dpad_up: [{ kind: "button", index: 12 }],
          south: [{ kind: "button", index: 0 }],
          east: [{ kind: "button", index: 1 }],
        },
      },
    },
  },
};

function makeProfile(scope: "global" | "core" | "game", scopeKey: string, bindings: InputProfileBindings) {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    scope,
    scopeKey,
    bindings,
    extInfo: {},
    version: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

describe("input profile 3-tier merge and conflict detection", () => {
  it("merges Default < Global < Core < Game with explicit empty-array tombstones", () => {
    const effective: EffectiveInputProfiles = {
      global: makeProfile("global", "default", {
        ports: { "0": { keyboard: { south: ["KeyP"] } } },
      }),
      core: makeProfile("core", "snes9x", {
        ports: { "0": { keyboard: { east: ["Space"] } } },
      }),
      game: makeProfile("game", "game-1", {
        ports: { "0": { keyboard: { south: [] } } },
      }),
    };

    const resolved = resolveEffectiveBindings(snesSchema, effective, "game");
    expect(resolved.ports[0].keyboard.dpad_up).toEqual(["KeyW"]);
    expect(resolved.ports[0].keyboardSource.dpad_up).toBe("default");
    expect(resolved.ports[0].keyboard.east).toEqual(["Space"]);
    expect(resolved.ports[0].keyboardSource.east).toBe("core");
    expect(resolved.ports[0].keyboard.south).toEqual([]);
    expect(resolved.ports[0].keyboardSource.south).toBe("game");
  });

  it("builds sparse diff preserving explicit empty-array tombstones and out-of-schema actions", () => {
    const effective: EffectiveInputProfiles = {
      global: makeProfile("global", "default", {
        ports: {
          "0": { keyboard: { south: ["KeyP"], rstick_up: ["KeyO"] } },
        },
      }),
    };
    const base = resolveBaseBindingsForScope(snesSchema, effective, "global");
    const draft = cloneResolvedBindings(resolveEffectiveBindings(snesSchema, effective, "global"));
    // Unbind east explicitly while reverting south back to default KeyK
    draft.ports[0].keyboard.east = [];
    draft.ports[0].keyboard.south = ["KeyK"];

    const sparse = buildSparseLayerBindings(snesSchema, base, draft, effective.global?.bindings);
    expect(sparse.ports["0"]?.keyboard?.south).toBeUndefined();
    expect(sparse.ports["0"]?.keyboard?.east).toEqual([]);
    // Unrelated action stored on global profile is preserved!
    expect(sparse.ports["0"]?.keyboard?.rstick_up).toEqual(["KeyO"]);
  });

  it("detects Escape reservation, same-port, and cross-port P1-P4 keyboard conflicts", () => {
    const resolved = resolveEffectiveBindings(snesSchema, null, "game");
    expect(detectBindingConflicts(snesSchema, resolved, "keyboard", 0, "south", "Escape").kind).toBe("reserved");

    const crossPort = detectBindingConflicts(snesSchema, resolved, "keyboard", 0, "south", "ArrowUp");
    expect(crossPort.kind).toBe("conflicts");
    if (crossPort.kind === "conflicts") {
      expect(crossPort.conflicts).toHaveLength(1);
      expect(crossPort.conflicts[0]).toMatchObject({ port: 1, actionId: "dpad_up", source: "default" });
    }

    const gpConflict = detectBindingConflicts(
      snesSchema,
      resolved,
      "gamepad",
      0,
      "south",
      { kind: "button", index: 1 },
    );
    expect(gpConflict.kind).toBe("conflicts");
    if (gpConflict.kind === "conflicts") {
      expect(gpConflict.conflicts).toHaveLength(1);
      expect(gpConflict.conflicts[0]).toMatchObject({ port: 0, actionId: "east" });
    }
  });

  it("omits keyboard bindings in runtime mapping for RAW_KEYBOARD_WITH_PAD and GAMEPAD_ONLY schemas", () => {
    const rawSchema: InputSchemaVariant = { ...snesSchema, mode: "RAW_KEYBOARD_WITH_PAD" };
    const resolved = resolveEffectiveBindings(rawSchema, null, "game");
    const runtime = toRuntimeInputMapping(resolved, rawSchema);
    expect(runtime.ports[0]?.keyboard).toBeUndefined();
    expect(runtime.ports[0]?.gamepad?.south).toEqual([{ kind: "button", index: 0 }]);

    const globalResolved = resolveEffectiveBindings(GLOBAL_SCHEMA_VARIANT, null, "global");
    expect(globalResolved.ports[0].keyboard.dpad_up).toEqual(["KeyW"]);
  });
});
