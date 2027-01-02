import {cleanup, fireEvent, render, screen, within} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {optionDescriptors, RuntimeOptionFields} from "./runtime-option-fields";

afterEach(cleanup);

it("edits string arrays one item per line without changing order or filenames", () => {
  const fields = optionDescriptors({properties: {
    overlayArchives: {type: "array", maxItems: 32, items: {type: "string"}},
    unsupported: {type: "array", items: {type: "integer"}},
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields}
    options={{overlayArchives: ["patch z.xp3", "patch a.xp3"], engineMode: "KIRIKIRI2"}} onChange={onChange} />);
  const input = screen.getByRole("textbox", {name: "资源补丁归档（每行一个路径，后者优先）"});
  expect(input).toHaveValue("patch z.xp3\npatch a.xp3");
  expect(screen.queryByLabelText("unsupported")).toBeNull();
  fireEvent.change(input, {target: {value: "patch a.xp3\n\nsub/patch z.xp3\n"}});
  expect(input).toHaveValue("patch a.xp3\n\nsub/patch z.xp3\n");
  expect(onChange).toHaveBeenLastCalledWith({overlayArchives: ["patch a.xp3", "sub/patch z.xp3"], engineMode: "KIRIKIRI2"});
  fireEvent.change(input, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({engineMode: "KIRIKIRI2"});
});

it("presents engine and Steam choices in Chinese while preserving configuration values", () => {
  const fields = optionDescriptors({properties: {
    engineMode: {type: "string", enum: ["KIRIKIRI2", "KIRIKIRI_Z"]},
    steamService: {type: "string", enum: ["DISABLED", "LOCAL"]},
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields}
    options={{engineMode: "KIRIKIRI_Z", steamService: "DISABLED", overlayRoot: "locale"}} onChange={onChange} />);
  const engine = screen.getByRole("combobox", {name: "引擎模式"});
  expect(within(engine).getByRole("option", {name: "吉里吉里 2"})).toHaveValue("KIRIKIRI2");
  expect(within(engine).getByRole("option", {name: "吉里吉里 Z"})).toHaveValue("KIRIKIRI_Z");
  const steam = screen.getByRole("combobox", {name: "Steam 服务"});
  expect(within(steam).getByRole("option", {name: "禁用"})).toHaveValue("DISABLED");
  expect(within(steam).getByRole("option", {name: "本地兼容服务"})).toHaveValue("LOCAL");
  fireEvent.change(steam, {target: {value: "LOCAL"}});
  expect(onChange).toHaveBeenLastCalledWith({engineMode: "KIRIKIRI_Z", steamService: "LOCAL", overlayRoot: "locale"});
  fireEvent.change(engine, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({steamService: "DISABLED", overlayRoot: "locale"});
});

it("presents LÖVE engineVersion choices in Chinese while preserving option values", () => {
  const fields = optionDescriptors({properties: {
    engineVersion: {type: "string", enum: ["auto", "love11", "love12"]},
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields} options={{engineVersion: "auto"}} onChange={onChange} />);
  const select = screen.getByRole("combobox", {name: "引擎版本"});
  expect(within(select).getByRole("option", {name: "自动识别（推荐）"})).toHaveValue("auto");
  expect(within(select).getByRole("option", {name: "LÖVE 11.5"})).toHaveValue("love11");
  expect(within(select).getByRole("option", {name: "LÖVE 12.0"})).toHaveValue("love12");
  fireEvent.change(select, {target: {value: "love12"}});
  expect(onChange).toHaveBeenLastCalledWith({engineVersion: "love12"});
  fireEvent.change(select, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({});
});

it("presents PCSX2 biosRegion choices in Chinese while preserving option values", () => {
  const fields = optionDescriptors({properties: {
    biosRegion: {type: "string", enum: ["auto", "cn", "us"]},
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields} options={{biosRegion: "auto"}} onChange={onChange} />);
  const select = screen.getByRole("combobox", {name: "BIOS 区域"});
  expect(within(select).getByRole("option", {name: "自动识别（默认）"})).toHaveValue("auto");
  expect(within(select).getByRole("option", {name: "标准美版（SCPH-39001）"})).toHaveValue("us");
  expect(within(select).getByRole("option", {name: "中国大陆行货（SCPH-50009 + ROM2）"})).toHaveValue("cn");
  fireEvent.change(select, {target: {value: "cn"}});
  expect(onChange).toHaveBeenLastCalledWith({biosRegion: "cn"});
  fireEvent.change(select, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({});
});

it("presents J2ME screenSize choices in Chinese while preserving option values", () => {
  const fields = optionDescriptors({properties: {
    screenSize: {
      type: "string",
      enum: ["128x128", "128x160", "176x208", "176x220", "240x240", "240x320", "320x240", "360x640", "640x360"],
    },
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields} options={{}} onChange={onChange} />);
  const select = screen.getByRole("combobox", {name: "屏幕分辨率"});
  expect(within(select).getByRole("option", {name: "自动识别（默认）"})).toHaveValue("");
  expect(within(select).getByRole("option", {name: "128×128（Nokia S40 小屏）"})).toHaveValue("128x128");
  expect(within(select).getByRole("option", {name: "176×208（Nokia S60v2）"})).toHaveValue("176x208");
  expect(within(select).getByRole("option", {name: "320×240（QVGA 横屏）"})).toHaveValue("320x240");
  fireEvent.change(select, {target: {value: "128x128"}});
  expect(onChange).toHaveBeenLastCalledWith({screenSize: "128x128"});
  fireEvent.change(select, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({});
});

it("presents QLIE text encoding and Chinese compatibility switches in Chinese", () => {
  const fields = optionDescriptors({
    required: ["textEncoding"],
    properties: {
      textEncoding: {type: "string", enum: ["auto", "sjis", "gbk", "utf8"]},
      gbkWrappers: {type: "boolean"},
      relaxedRuby: {type: "boolean"},
    },
  });
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields} options={{textEncoding: "auto"}} onChange={onChange} />);
  const encoding = screen.getByRole("combobox", {name: "脚本文字编码"});
  expect(within(encoding).getByRole("option", {name: "自动识别（推荐）"})).toHaveValue("auto");
  expect(within(encoding).getByRole("option", {name: "日文（Shift-JIS）"})).toHaveValue("sjis");
  expect(within(encoding).getByRole("option", {name: "简体中文（GBK）"})).toHaveValue("gbk");
  expect(within(encoding).getByRole("option", {name: "UTF-8"})).toHaveValue("utf8");
  const gbkWrappers = screen.getByRole("checkbox", {name: "GBK 兼容包装符"});
  const relaxedRuby = screen.getByRole("checkbox", {name: "宽松注音（Ruby）解析"});
  expect(gbkWrappers).not.toBeChecked();
  expect(relaxedRuby).not.toBeChecked();
  fireEvent.click(gbkWrappers);
  expect(onChange).toHaveBeenLastCalledWith({textEncoding: "auto", gbkWrappers: true});
  fireEvent.click(relaxedRuby);
  expect(onChange).toHaveBeenLastCalledWith({textEncoding: "auto", relaxedRuby: true});
});

it("presents Dolphin Wii controller choices in Chinese while preserving option values", () => {
  const fields = optionDescriptors({properties: {
    wiiController: {
      type: "string",
      enum: ["classic", "wiimote", "wiimote-motionplus", "wiimote-motionplus-nunchuk", "wiimote-nunchuk", "wiimote-nunchuk-motion", "wiimote-sideways"],
    },
  }});
  const onChange = vi.fn();
  render(<RuntimeOptionFields fields={fields} options={{wiiController: "wiimote-nunchuk"}} onChange={onChange} />);
  const select = screen.getByRole("combobox", {name: "Wii 控制器模式"});
  expect(within(select).getByRole("option", {name: "Wii 遥控器 + 双节棍（默认）"})).toHaveValue("wiimote-nunchuk");
  expect(within(select).getByRole("option", {name: "Wii 遥控器 + 双节棍（双摇杆体感姿态）"})).toHaveValue("wiimote-nunchuk-motion");
  expect(within(select).getByRole("option", {name: "Wii 遥控器（横握）"})).toHaveValue("wiimote-sideways");
  expect(within(select).getByRole("option", {name: "经典手柄（Classic Controller）"})).toHaveValue("classic");
  expect(within(select).getByRole("option", {name: "Wii 遥控器 Plus（右摇杆体感）"})).toHaveValue("wiimote-motionplus");
  expect(within(select).getByRole("option", {name: "Wii 遥控器 Plus + 双节棍（右摇杆体感）"})).toHaveValue("wiimote-motionplus-nunchuk");
  fireEvent.change(select, {target: {value: "wiimote-nunchuk-motion"}});
  expect(onChange).toHaveBeenLastCalledWith({wiiController: "wiimote-nunchuk-motion"});
  fireEvent.change(select, {target: {value: ""}});
  expect(onChange).toHaveBeenLastCalledWith({});
});

it.each([
  ["N2System", ["auto", "gbk", "sjis", "utf8"], "sjis", "日文（Shift-JIS）", "utf8"],
  ["Majiro", ["auto", "cp932", "gbk", "utf-8"], "cp932", "日文（CP932）", "utf-8"],
  ["NeXAS", ["auto", "big5", "cp932", "gbk", "utf8"], "cp932", "日文（CP932）", "utf8"],
  ["AdvHD", ["auto", "gbk", "sjis", "utf8"], "sjis", "日文（Shift-JIS）", "utf8"],
] as const)(
  "presents %s text encoding and overlay fields in Chinese",
  (_name, encodings, jpValue, jpLabel, utf8Value) => {
    const fields = optionDescriptors({
      required: ["textEncoding"],
      properties: {
        textEncoding: {type: "string", enum: [...encodings]},
        overlayRoot: {type: "string"},
        overlayFontPath: {type: "string"},
      },
    });
    const onChange = vi.fn();
    render(<RuntimeOptionFields fields={fields} options={{textEncoding: "auto"}} onChange={onChange} />);
    const encoding = screen.getByRole("combobox", {name: "脚本文字编码"});
    expect(within(encoding).getByRole("option", {name: "自动识别（推荐）"})).toHaveValue("auto");
    expect(within(encoding).getByRole("option", {name: "简体中文（GBK）"})).toHaveValue("gbk");
    if ((encodings as readonly string[]).includes("big5")) {
      expect(within(encoding).getByRole("option", {name: "繁体中文（Big5）"})).toHaveValue("big5");
    }
    expect(within(encoding).getByRole("option", {name: jpLabel})).toHaveValue(jpValue);
    expect(within(encoding).getByRole("option", {name: "UTF-8"})).toHaveValue(utf8Value);
    const overlayRoot = screen.getByRole("textbox", {name: "资源覆盖目录"});
    const overlayFontPath = screen.getByRole("textbox", {name: "覆盖字体路径"});
    fireEvent.change(encoding, {target: {value: "gbk"}});
    expect(onChange).toHaveBeenLastCalledWith({textEncoding: "gbk"});
    fireEvent.change(overlayRoot, {target: {value: "patch/chs"}});
    expect(onChange).toHaveBeenLastCalledWith({textEncoding: "auto", overlayRoot: "patch/chs"});
    fireEvent.change(overlayFontPath, {target: {value: "patch/chs/font.ttf"}});
    expect(onChange).toHaveBeenLastCalledWith({textEncoding: "auto", overlayFontPath: "patch/chs/font.ttf"});
  },
);
