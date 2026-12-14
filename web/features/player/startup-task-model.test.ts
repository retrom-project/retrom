import {expect, it} from "vitest";
import type {RuntimeStartupTaskV1} from "./runtime/contract";
import {
  formatStartupTransfer,
  STARTUP_RATE_STALL_MS,
  startupPercentage,
  StartupTimeline,
  StartupTransferTracker,
} from "./startup-task-model";

const task = (id: string, state: RuntimeStartupTaskV1["state"] = "RUNNING"): RuntimeStartupTaskV1 => ({id, kind: "GAME_CONTENT", state, progress: null});

it("updates a row in place and evicts history without reviving hidden parallel work", () => {
  const timeline = new StartupTimeline();
  for (const id of ["1", "2", "3", "4"]) {timeline.receive(task(id));}
  expect(timeline.receive({...task("1"), progress: {loadedBytes: 50, totalBytes: 100}}).map(row => row.id)).toEqual(["2", "3", "4"]);
  expect(timeline.receive(task("1", "COMPLETED")).map(row => row.id)).toEqual(["2", "3", "4"]);
  expect(timeline.receive(task("3", "COMPLETED")).map(row => row.id)).toEqual(["3", "2", "4"]);
  const rows = timeline.receive({...task("4"), progress: {loadedBytes: 100, totalBytes: 100}});
  expect(rows.at(-1)?.state).toBe("RUNNING");
});

it("moves completed content above the single current fallback instead of showing nested startup spans together", () => {
  const timeline = new StartupTimeline();
  timeline.receive({...task("start"), kind: "GAME_START", summary: true});
  timeline.receive({...task("core"), kind: "CORE_INITIALIZATION", summary: true});
  expect(timeline.receive(task("rom")).map(row => row.id)).toEqual(["rom"]);
  const rows = timeline.receive(task("rom", "COMPLETED"));
  expect(rows.map(row => [row.id, row.state])).toEqual([["rom", "COMPLETED"], ["core", "RUNNING"]]);
  expect(timeline.message()).toBe("核心初始化中");
});

it("preserves independent concurrent steps while hiding their summary", () => {
  const timeline = new StartupTimeline();
  timeline.receive({...task("start"), kind: "GAME_START", summary: true});
  timeline.receive({...task("bios"), kind: "BIOS"});
  expect(timeline.receive(task("rom")).map(row => row.id)).toEqual(["bios", "rom"]);
  expect(timeline.receive(task("rom", "COMPLETED")).map(row => row.id)).toEqual(["rom", "bios"]);
});

it("completes a displayed fallback honestly and keeps late summaries from reopening", () => {
  const timeline = new StartupTimeline();
  timeline.receive({...task("start"), kind: "GAME_START", summary: true});
  timeline.receive({...task("core"), kind: "CORE_INITIALIZATION", summary: true});
  const rows = timeline.receive({...task("core", "COMPLETED"), kind: "CORE_INITIALIZATION", summary: true});
  expect(rows.map(row => [row.id, row.state])).toEqual([["core", "COMPLETED"], ["start", "RUNNING"]]);
  timeline.receive({...task("start", "COMPLETED"), kind: "GAME_START", summary: true});
  expect(timeline.receive({...task("core"), kind: "CORE_INITIALIZATION", summary: true}).every(row => row.state === "COMPLETED")).toBe(true);
});

it("ignores invalid and late events instead of inventing progress or reopening completion", () => {
  const timeline = new StartupTimeline(); timeline.receive(task("1")); timeline.receive(task("1", "COMPLETED"));
  expect(timeline.receive(task("1"))[0].state).toBe("COMPLETED");
  expect(timeline.receive({...task("2"), progress: {loadedBytes: 2, totalBytes: 1}})).toHaveLength(1);
  expect(timeline.receive(task("missing", "COMPLETED"))).toHaveLength(1);
});

it("does not resurrect completed work after it leaves the visible window", () => {
  const timeline = new StartupTimeline();
  timeline.receive(task("parallel"));
  for (const id of ["2", "3", "4"]) {timeline.receive(task(id));}
  timeline.receive(task("parallel", "COMPLETED"));
  expect(timeline.receive(task("parallel")).map(row => row.id)).toEqual(["2", "3", "4"]);
  timeline.receive(task("2", "COMPLETED")); timeline.receive(task("5"));
  expect(timeline.receive(task("2")).map(row => row.id)).toEqual(["3", "4", "5"]);
});

it("accepts indeterminate byte progress without turning it into a percentage", () => {
  const timeline = new StartupTimeline();
  const core: RuntimeStartupTaskV1 = {id: "core", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: null};
  timeline.receive(core);
  const zeroRows = timeline.receive({...core, progress: {loadedBytes: 0, totalBytes: null}});
  expect(zeroRows[0].progress).toEqual({loadedBytes: 0, totalBytes: null});
  expect(startupPercentage(zeroRows[0])).toBeNull();

  const downloading = timeline.receive({...core, progress: {loadedBytes: 25_794_969, totalBytes: null}});
  expect(downloading[0].progress).toEqual({loadedBytes: 25_794_969, totalBytes: null});
  expect(startupPercentage(downloading[0])).toBeNull();
  expect(timeline.activeTask()?.id).toBe("core");

  // Reject invalid indeterminate byte counts without clobbering last valid progress.
  expect(timeline.receive({...core, progress: {loadedBytes: -1, totalBytes: null}})[0].progress).toEqual({
    loadedBytes: 25_794_969,
    totalBytes: null,
  });
  expect(timeline.receive({...core, progress: {loadedBytes: 1.5, totalBytes: null}})[0].progress).toEqual({
    loadedBytes: 25_794_969,
    totalBytes: null,
  });

  // Completing an indeterminate task with its last byte count succeeds cleanly.
  const done = timeline.receive({...core, state: "COMPLETED", progress: {loadedBytes: 25_794_969, totalBytes: null}});
  expect(done[0].state).toBe("COMPLETED");
  expect(timeline.activeTask()).toBeUndefined();
});

it("updates indeterminate progress on summary fallback tasks cleanly", () => {
  const timeline = new StartupTimeline();
  const start: RuntimeStartupTaskV1 = {id: "start", kind: "GAME_START", state: "RUNNING", progress: null, summary: true};
  timeline.receive(start);
  const rows = timeline.receive({...start, progress: {loadedBytes: 2_097_152, totalBytes: null}});
  expect(rows).toEqual([{...start, progress: {loadedBytes: 2_097_152, totalBytes: null}}]);
  expect(timeline.activeTask()?.progress).toEqual({loadedBytes: 2_097_152, totalBytes: null});
});

it("computes determinate percentages unchanged and ignores zero-byte or determinate tasks in transfer tracking", () => {
  const tracker = new StartupTransferTracker();
  const determinate: RuntimeStartupTaskV1 = {
    id: "assets",
    kind: "CORE_ASSETS",
    state: "RUNNING",
    progress: {loadedBytes: 500, totalBytes: 1000},
  };
  expect(startupPercentage(determinate)).toBe(50);
  expect(tracker.observe([determinate], 100)).toBeNull();

  const warmCacheNull: RuntimeStartupTaskV1 = {id: "init", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: null};
  const warmCacheZero: RuntimeStartupTaskV1 = {
    id: "init",
    kind: "CORE_INITIALIZATION",
    state: "RUNNING",
    progress: {loadedBytes: 0, totalBytes: null},
  };
  expect(tracker.observe([warmCacheNull], 200)).toBeNull();
  expect(tracker.observe([warmCacheZero], 300)).toBeNull();
});

it("smooths indeterminate download speed over a sliding window and hides speed before stability or on stall", () => {
  const tracker = new StartupTransferTracker();
  const make = (loadedBytes: number): RuntimeStartupTaskV1[] => [{
    id: "core",
    kind: "CORE_INITIALIZATION",
    state: "RUNNING",
    progress: {loadedBytes, totalBytes: null},
  }];

  // First sample and sub-400ms interval show bytes only without jittery speed.
  const first = tracker.observe(make(524_288), 0);
  expect(first).toEqual({taskId: "core", kind: "CORE_INITIALIZATION", loadedBytes: 524_288, rateBps: null});
  expect(formatStartupTransfer(first!.loadedBytes, first!.rateBps)).toBe("已下载 512 KB");

  const early = tracker.observe(make(1_572_864), 250);
  expect(early?.rateBps).toBeNull();

  // At 500ms (>= 400ms min window): delta = 2 MiB over 0.5s -> 4.0 MB/s.
  const stable = tracker.observe(make(2_621_440), 500);
  expect(stable?.rateBps).toBe(4_194_304);
  expect(formatStartupTransfer(stable!.loadedBytes, stable!.rateBps)).toBe("已下载 2.5 MB (4.0 MB/s)");

  // Sliding 2s window smooths steady 250ms ticks accurately.
  let latest = stable;
  for (let tick = 3; tick <= 10; tick += 1) {
    latest = tracker.observe(make(524_288 + tick * 1_048_576), tick * 250);
  }
  expect(latest?.rateBps).toBe(4_194_304);

  // Stall timeout hides speed while keeping downloaded bytes.
  const stalled = tracker.stall(2_500 + STARTUP_RATE_STALL_MS);
  expect(stalled).toEqual({
    taskId: "core",
    kind: "CORE_INITIALIZATION",
    loadedBytes: 524_288 + 10 * 1_048_576,
    rateBps: null,
  });

  // Resuming after a stall rebuilds a fresh window instead of averaging across the pause.
  const resumed = tracker.observe(make(524_288 + 11 * 1_048_576), 6_000);
  expect(resumed?.rateBps).toBeNull();
  const resumedRate = tracker.observe(make(524_288 + 13 * 1_048_576), 6_500);
  expect(resumedRate?.rateBps).toBe(4_194_304);
});

it("resets transfer rate cleanly on network wait, task switch, and non-monotonic drops", () => {
  const tracker = new StartupTransferTracker();
  const core = (loadedBytes: number): RuntimeStartupTaskV1 => ({
    id: "core",
    kind: "CORE_INITIALIZATION",
    state: "RUNNING",
    progress: {loadedBytes, totalBytes: null},
  });
  const start = (loadedBytes: number): RuntimeStartupTaskV1 => ({
    id: "start",
    kind: "GAME_START",
    state: "RUNNING",
    progress: {loadedBytes, totalBytes: null},
  });

  tracker.observe([core(1_048_576)], 0);
  const running = tracker.observe([core(3_145_728)], 500);
  expect(running?.rateBps).toBe(4_194_304);

  // Network WAITING pauses speed immediately while keeping total bytes.
  const paused = tracker.pause();
  expect(paused).toEqual({taskId: "core", kind: "CORE_INITIALIZATION", loadedBytes: 3_145_728, rateBps: null});
  expect(tracker.observe([core(3_145_728)], 750, true)?.rateBps).toBeNull();

  // Recovery after WAITING restarts rate cleanly.
  expect(tracker.observe([core(4_194_304)], 1_000, false)?.rateBps).toBeNull();
  expect(tracker.observe([core(5_242_880)], 1_500, false)?.rateBps).toBe(2_097_152);

  // Switching to a new indeterminate task resets the window cleanly.
  const switched = tracker.observe([{...core(5_242_880), state: "COMPLETED"}, start(262_144)], 1_750);
  expect(switched).toEqual({taskId: "start", kind: "GAME_START", loadedBytes: 262_144, rateBps: null});

  // Defensive reset on non-monotonic byte drop.
  tracker.observe([start(1_048_576)], 2_250);
  const regressed = tracker.observe([start(524_288)], 2_500);
  expect(regressed).toEqual({taskId: "start", kind: "GAME_START", loadedBytes: 524_288, rateBps: null});
});
