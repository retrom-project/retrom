# 文曲星 LavaX 运行接入

文曲星 LavaX（`lavax` / `lavaxemu`）沿用统一 content/config、资源计划和 EmulatorJS Target 适配。支持单个 `.lav` / `.pac` 文件以及包含伴随资源目录（如 `LavaData/`、`GVMdata/`、`LTScore/`）的规格化 `.zip` / 目录导入；入口、格式识别、伴随文件装配、输入映射及即时存档语义归 `retrom-runtime`，Host 不增加引擎专属 Go 装配或数据库字段。

平台／核心映射及公开存档能力从 runtime 的[支持清单](https://github.com/retrom-project/retrom-runtime/blob/master/docs/supported-platforms-and-cores.md)查询，内容前提从 [Target 指南](https://github.com/retrom-project/retrom-runtime/blob/master/docs/targets/README.md)进入。接入变更按[统一集成流程](platform-cores-integration.md)处理，不在本文复制核心固定版本或机器清单。

实际可用性应通过[正常来源导入](import-source-examples.md)、审核、真实浏览器输入和所声明的保存／新实例恢复链验证，要求见[运行产品验证](core-runtime-validation.md)。
