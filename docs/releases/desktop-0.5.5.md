# Slidev Studio 客户端 0.5.5（预发布）

Windows x64 轻量版与完整离线版均内置已发布的 Studio addon 0.5.5。可联网安装依赖时选轻量版；需离线新建标准工程时选完整版。完整解压到可写目录，运行 `Slidev Studio.exe`。已有工程不会自动升级，可在“文件 → 检查 Studio 更新”更新编辑器。

- 切页或外部 Agent 修改源码后，编辑器会拒绝过期写入；写入失败不会改变撤销和重做记录。
- “页面恢复”可恢复最近一次删除或找回隐藏页；素材库可定位本地引用、查看缺失文件，并保留原 URL 替换公共素材。详见[编辑器 0.5.5 发布说明](https://github.com/Renko6626/slidev-addon-studio/blob/v0.5.5/docs/releases/0.5.5.md)。

本地验证：558 项测试通过，1 项可选 HTTP QA 跳过；TypeScript、Vue 类型检查和当前源码示例构建（`check-deck-build.mjs`）通过。真实 Slidev 52.19.0 工程已验证保存、冲突拒写、删页恢复、取消隐藏、素材原位替换、冷重开和静态构建。

桌面 0.5.5 保持 Pre-release，Windows 实机验收待确认。稳定版仍为 [Desktop 0.5.4](https://github.com/Renko6626/slidev-addon-studio/releases/tag/desktop-v0.5.4)。
