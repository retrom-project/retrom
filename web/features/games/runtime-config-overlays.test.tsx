import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type * as ApiClient from "@/lib/api/client";
import type {Schema} from "@/lib/api/types";
import {RuntimeConfigEditor} from "./runtime-config-editor";

const mocks = vi.hoisted(() => ({get: vi.fn(), post: vi.fn()}));
vi.mock("@/lib/api/client", async original => ({...await original<typeof ApiClient>(), api: {GET: mocks.get, POST: mocks.post}}));
afterEach(() => {cleanup(); vi.clearAllMocks();});
const base: Schema<"RuntimeConfig"> = {content: {kind: "SOFTPAL_PROJECT"},
  cores: {softpal: {options: {language: "tc", textEncoding: "sjis", soundApi: "preloaded"}}}};
const catalog = {bindings: [{coreId: "softpal", providerId: "retrom-runtime", targetId: "softpal", contentKinds: ["SOFTPAL_PROJECT"]}],
  cores: [{id: "softpal", name: "SoftPAL"}], providers: [{providerId: "retrom-runtime", targets: [{id: "softpal", targetOptionsSchema: {
    type: "object", properties: {overlayRoot: {type: "string"}, overlayFontPath: {type: "string"},
      soundApi: {type: "string", enum: ["auto", "combined", "preloaded"]}, language: {type: "string", enum: ["jp", "cn", "tc"]}},
  }}]}]};
function editor(onChange = vi.fn()) {
  return render(<RuntimeConfigEditor gameId="game" version={1} value={base} coreId="softpal" coreIds={["softpal"]}
    files={[]} onCoreChange={vi.fn()} onChange={onChange} onUploaded={vi.fn()} />);
}

it("places patch selection in the option grid and hides only managed fields", async () => {
  mocks.get.mockResolvedValue({data: catalog, response: new Response()});
  const root = ".retrom/patches/chs";
  const patched = {...base, cores: {softpal: {options: {...base.cores!.softpal.options,
    textEncoding: "gbk", overlayRoot: root, overlayFontPath: root + "/font.ttf"}}}};
  mocks.post.mockResolvedValue({data: {selectedId: "original", items: [
    {id: "original", label: "原版资源", configuration: base}, {id: root, label: "中文补丁", configuration: patched},
  ]}, response: new Response()});
  const onChange = vi.fn(); editor(onChange);
  const selector = await screen.findByRole("combobox", {name: "启动方案"});
  const sound = await screen.findByRole("combobox", {name: "音效接口"});
  await waitFor(() => expect(screen.queryByLabelText("资源覆盖目录")).not.toBeInTheDocument());
  expect(screen.queryByLabelText("覆盖字体路径")).not.toBeInTheDocument();
  expect(selector.closest(".form-grid")).toBe(sound.closest(".form-grid"));
  fireEvent.change(selector, {target: {value: root}});
  expect(onChange).toHaveBeenLastCalledWith(patched);
  expect(patched.cores.softpal.options).toMatchObject({language: "tc", soundApi: "preloaded"});
});

it("leaves no selector wrapper or grid placeholder without patch schemes", async () => {
  mocks.get.mockResolvedValue({data: catalog, response: new Response()});
  mocks.post.mockResolvedValue({data: {selectedId: "", items: []}, response: new Response()});
  const view = editor();
  await screen.findByRole("combobox", {name: "音效接口"});
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(screen.queryByRole("combobox", {name: "启动方案"})).not.toBeInTheDocument();
  expect(view.container.querySelector(".launch-scheme-selector")).toBeNull();
  expect(screen.getByLabelText("资源覆盖目录")).toBeInTheDocument();
  expect(screen.getByLabelText("覆盖字体路径")).toBeInTheDocument();
});
