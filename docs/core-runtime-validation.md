# 运行产品验证边界

平台／核心对应关系、Provider Target 和公开存档能力由 runtime 的[支持清单](https://github.com/retrom-project/retrom-runtime/blob/master/docs/supported-platforms-and-cores.md)维护，内容格式与运行前提见 [Target 指南](https://github.com/retrom-project/retrom-runtime/blob/master/docs/targets/README.md)。已部署环境以配套版本为准；声明清单与逐核心实际验收是不同的记录。

Retrom 验证必须通过正常来源扫描、审核／发布、Run、受限资源和浏览器输入／checkpoint 链。一个 Target 存在、module 加载、ready 200 或出现标题图标都不能当作产品 PASS。

记录实际 coreId/providerId/targetId、源码／工具／Provider 摘要、核心指纹、合法素材的受控标识、画面或状态变化、输入、payload 保存与新实例恢复，以及故障、不适用或未执行的原因。支持 checkpoint 的 Target 必须验证退出后新 Run 恢复；GAME_SAVE 还需确认游戏内实际保存与读取。隔离 Web 项目应覆盖 SW／MessagePort／Range 及原生导航、import、Worker、media。

通用浏览器回归入口见[质量与测试](engineering-quality-and-testing.md)，完整追踪标准见[项目验收](project-acceptance.md)。结果随对应 CI、PR、Release 或本地报告提供，并绑定实际输入与覆盖范围。素材不足不能替换为假 ROM、假 HTTP payload 或假成功；局部通过不表示全部核心或作品兼容。

当变更涉及原生全局设置或可选语音时，补一条真实产品冷读短测：在隔离用户中从详情页启动，通过游戏菜单开启功能，取得实际输出，在游戏内保存并确认宿主同步，然后关闭旧浏览器。用空浏览器上下文重新登录同一用户，从详情页选择该存档并执行游戏内 LOAD；核对约定随存档传输的设置、实际资源、输出摘要和后续输入。原生读档时等待可见正文及场景／读指针稳定，不能只以对话窗口对象出现作为读档完成。选取旧卡片前先展开折叠的存档组，并用 Run 的存档 ID／版本确认选中了原记录。

对语音记录模型摘要、参数、PCM 格式／帧数／哈希、真实播放 source 的速率和自然结束或取消时序；BGM／SE 不计入语音。随后通过正常菜单关闭功能并同步，再用空浏览器冷读和继续正文，核对实际消费入口仍经过而字典／模型读取与合成输出不增加。仅设置变更应遵守 Target 的进度及保存卡语义，不能被当作新建剧情槽。只从同一供应地址加载 Worker／WASM 的测试可证明后端分发，不能替代上述详情页产品流程。收据只保存必要身份、版本、摘要、计数与时序，沿用[短测诊断出口](engineering-quality-and-testing.md#短测诊断输出)。
