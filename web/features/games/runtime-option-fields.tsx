import type { ReactNode } from "react";
import type { Schema } from "@/lib/api/types";
import {useState} from "react";
import { FormField } from "./form-field";
type Value = Schema<"RuntimeOptionValue">;
export type OptionDescriptor = {
  key: string;
  label: string;
  type: "string" | "integer" | "boolean" | "string-array";
  required: boolean;
  choices: string[];
  minimum?: number;
  maximum?: number;
};
function record(value: Value | undefined): value is { [key: string]: Value } {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function optionDescriptors(schema: {
  [key: string]: Value;
}): OptionDescriptor[] {
  if (!record(schema.properties)) {
    return [];
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).flatMap(([key, value]) => {
    const stringArray = record(value) && value.type === "array" && record(value.items) && value.items.type === "string";
    if (
      !record(value) ||
      !stringArray && !["string", "integer", "boolean"].includes(String(value.type))
    ) {
      return [];
    }
    return [
      {
        key,
        label:
          typeof value.title === "string"
            ? value.title
            : (optionLabels[key] ?? key),
        type: stringArray ? "string-array" : value.type as OptionDescriptor["type"],
        required: required.includes(key),
        choices: Array.isArray(value.enum)
          ? value.enum.filter(
              (item): item is string => typeof item === "string",
            )
          : [],
        minimum: typeof value.minimum === "number" ? value.minimum : undefined,
        maximum: typeof value.maximum === "number" ? value.maximum : undefined,
      },
    ];
  });
}
export function RuntimeOptionFields({
  fields,
  options,
  onChange,
  leading,
}: {
  fields: OptionDescriptor[];
  options: { [key: string]: Value };
  onChange: (options: { [key: string]: Value }) => void;
  leading?: ReactNode;
}) {
  function set(field: OptionDescriptor, text: string | boolean) {
    const next = { ...options };
    if (text === "") {
      delete next[field.key];
    } else {
      next[field.key] = field.type === "string-array" ? String(text).split(/\r?\n/u).filter(item => item !== "")
        : field.type === "integer" ? Number(text) : text;
    }
    onChange(next);
  }
  return (
    <div className="form-grid runtime-option-fields">
      {leading}
      {fields.map((field) => (
        <OptionField
          key={field.key}
          field={field}
          value={options[field.key]}
          onChange={(value) => set(field, value)}
        />
      ))}
    </div>
  );
}
function OptionField({
  field,
  value,
  onChange,
}: {
  field: OptionDescriptor;
  value: Value | undefined;
  onChange: (value: string | boolean) => void;
}) {
  if (field.type === "boolean") {
    return (
      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
          />
          {field.label}
        </span>
      </label>
    );
  }
  if (field.type === "string-array") {
    return <StringArrayField field={field} value={value} onChange={onChange} />;
  }
  const text = value === undefined || value === null ? "" : String(value);
  return (
    <FormField label={field.label}>
      {(labelId) => (
        field.choices.length ? (
          <select
            aria-labelledby={labelId}
            value={text}
            required={field.required}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">{optionEmptyLabels[field.key] ?? "使用默认值"}</option>
            {field.choices.map((choice) => (
              <option key={choice} value={choice}>
                {optionChoices[field.key]?.[choice] ?? choice}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-labelledby={labelId}
            value={text}
            required={field.required}
            type={field.type === "integer" ? "number" : "text"}
            min={field.minimum}
            max={field.maximum}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      )}
    </FormField>
  );
}
function StringArrayField({field, value, onChange}: {
  field: OptionDescriptor; value: Value | undefined; onChange: (value: string) => void;
}) {
  // Keep a trailing newline while typing the next item; empty lines are not
  // persisted as archive paths or engine arguments.
  const [draft, setDraft] = useState<string | null>(null);
  return <FormField label={field.label}>
    {(labelId) => (
      <textarea aria-labelledby={labelId} rows={3} value={draft ?? (Array.isArray(value) ? value.join("\n") : "")} required={field.required}
        onChange={(event) => {setDraft(event.target.value); onChange(event.target.value);}}
        onBlur={() => setDraft(null)} />
    )}
  </FormField>;
}
const optionChoices: Record<string, Record<string, string>> = {
  soundApi: {auto: "自动识别", combined: "合并加载与播放", preloaded: "独立加载与播放"},
  textEncoding: {
    auto: "自动识别（推荐）",
    original: "原版（日文 CP932）",
    cp932: "日文（CP932）",
    sjis: "日文（Shift-JIS）",
    "shift-jis": "日文（Shift-JIS / CP932）",
    gbk: "简体中文（GBK）",
    big5: "繁体中文（Big5）",
    cp949: "韩文（CP949）",
    cp1252: "西文（CP1252）",
    utf8: "UTF-8",
    "utf-8": "UTF-8",
    tunnel: "Tunnel 解码",
  },
  language: {chs: "简体中文（汉化资源）", original: "原版资源"},
  engineProfile: {
    auto: "自动识别（推荐）",
  },
  nls: {
    auto: "自动识别（推荐）",
    sjis: "日文（Shift-JIS）",
    gbk: "简体中文（GBK）",
    big5: "繁体中文（Big5）",
    utf8: "UTF-8",
    western: "西文（Windows-1252）",
    korean: "韩文（CP949）",
  },
  engineVersion: {
    auto: "自动识别（推荐）",
    renpy8: "Ren'Py 8（Python 3）",
    renpy7: "Ren'Py 7（Python 2.7）",
    love11: "LÖVE 11.5",
    love12: "LÖVE 12.0",
  },
  engineMode: {KIRIKIRI2: "吉里吉里 2", KIRIKIRI_Z: "吉里吉里 Z"},
  steamService: {DISABLED: "禁用", LOCAL: "本地兼容服务"},
  memoryProfile: {
    standard: "标准（4 MB，默认）",
    legacy600k: "早期机型兼容（600 KB）",
  },
  screenSize: {
    "128x128": "128×128（Nokia S40 小屏）",
    "128x160": "128×160（经典竖屏）",
    "176x208": "176×208（Nokia S60v2）",
    "176x220": "176×220（索爱 / 摩托罗拉）",
    "240x240": "240×240（正方形）",
    "240x320": "240×320（标准 QVGA 竖屏）",
    "320x240": "320×240（QVGA 横屏）",
    "360x640": "360×640（S60v5 竖屏）",
    "640x360": "640×360（S60v5 横屏）",
  },
  deviceProfile: {
    s60v3: "S60v3（240×320 按键机型）",
    s60v5: "S60v5（360×640 触屏机型）",
  },
  rotation: {
    "0": "0°（默认方向）",
    "90": "90°（顺时针横屏）",
    "180": "180°（上下倒置）",
    "270": "270°（逆时针横屏）",
  },
  renderer: {
    auto: "自动选择（WebGPU 优先）",
    webgpu: "WebGPU 硬件渲染",
    software: "CPU 软件渲染",
  },
  wiiController: {
    "wiimote-nunchuk": "Wii 遥控器 + 双节棍（默认）",
    "wiimote-nunchuk-motion": "Wii 遥控器 + 双节棍（双摇杆体感姿态）",
    wiimote: "Wii 遥控器（直握）",
    "wiimote-sideways": "Wii 遥控器（横握）",
    classic: "经典手柄（Classic Controller）",
    "wiimote-motionplus": "Wii 遥控器 Plus（右摇杆体感）",
    "wiimote-motionplus-nunchuk": "Wii 遥控器 Plus + 双节棍（右摇杆体感）",
  },
  biosRegion: {
    auto: "自动识别（默认）",
    us: "标准美版（SCPH-39001）",
    cn: "中国大陆行货（SCPH-50009 + ROM2）",
  },
};
const optionEmptyLabels: Record<string, string> = {
  screenSize: "自动识别（默认）",
};
const optionLabels: Record<string, string> = {
  deviceProfile: "机型固件",
  opencRuntime: "预装 Open C/C++ 运行库（PIPS / stdcpp）",
  qtRuntime: "预装 Qt for Symbian 运行库",
  rotation: "屏幕旋转",
  renderer: "渲染后端",
  wiiController: "Wii 控制器模式",
  upscale: "内部分辨率倍率",
  eeCycleRate: "EE 频率调节",
  biosRegion: "BIOS 区域",
  memoryProfile: "运行内存档位",
  screenSize: "屏幕分辨率",
  soundApi: "音效接口",
  textEncoding: "脚本文字编码",
  gbkWrappers: "GBK 兼容包装符",
  relaxedRuby: "宽松注音（Ruby）解析",
  engineProfile: "引擎构建版本",
  nls: "脚本文字编码",
  engineVersion: "引擎版本",
  engineMode: "引擎模式",
  overlayRoot: "资源覆盖目录",
  enginePath: "基础引擎路径",
  overlayFontPath: "覆盖字体路径",
  textCodepagePath: "补丁文字码表",
  overlayArchives: "资源补丁归档（每行一个路径，后者优先）",
  engineArguments: "引擎启动参数（每行一项）",
  steamService: "Steam 服务",
  engineId: "引擎",
  gameId: "游戏版本",
  root: "游戏资源目录",
  language: "语言",
  platform: "原游戏平台",
  extra: "版本说明",
  guiOptions: "游戏界面选项",
  filename: "识别文件",
  entryPath: "启动程序",
  memoryMB: "内存 (MB)",
  cycles: "运行速度",
  cpuType: "处理器",
  machine: "机型",
  sound: "声音",
};
