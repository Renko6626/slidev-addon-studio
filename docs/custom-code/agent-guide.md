# Coding agent 人机协同制作指南

人和 coding agent 在同一份工程中多轮协同创作：人用 Studio 编辑内容、排版和试播，agent 完成受托的内容、组件、效果或逻辑修改。分工随任务变化，人的创作入口应持续保留。整体定位与约束见[源码仓库 overall](https://github.com/Renko6626/slidev-addon-studio/blob/main/docs/overall.md)。按项目实际安装的版本确认接口，不把当前源码能力套到旧 npm 或 Windows 包。

## 如何快速配置给你的 Coding Agent

Studio 新建工程自带 `AGENTS.md`（核心约定）与 `CLAUDE.md`（引用同目录规则）。在工程根目录启动 agent：Codex、Antigravity、Cursor 等支持项目 AGENTS.md 的工具会加载该约定；Claude Code 通过 CLAUDE.md 读取它。若工具或版本未自动加载，明确要求读取这两个文件中的入口。

技能无需安装也可直接读：`node_modules/slidev-addon-studio/skills/studio-authoring/SKILL.md`。如果默认搜索忽略 node_modules，直接读取该路径与本指南。希望自动发现技能时，将安装包的整个 `skills/studio-authoring/` 复制到以下项目目录（目录中包含 SKILL.md）：

| Agent | 项目技能目录 |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/studio-authoring/` |
| [Codex](https://developers.openai.com/api/reference/cli) | `.agents/skills/studio-authoring/` |
| [Antigravity](https://antigravity.google/docs/ide/skills/) | `.agents/skills/studio-authoring/`（旧版可用 `.agent/skills/`） |
| [Cursor](https://forum.cursor.com/t/cursor-and-gathering-context/166932/5) | `.cursor/skills/studio-authoring/` |

重新打开 agent 会话，按工具支持方式选择或要求使用 studio-authoring；升级 addon 后按需刷新复制的技能。不要修改共享 node_modules 或自动写入机器全局配置。完整可复制工程位于安装包 `examples/human-agent/`，使用公共包入口。

## 制作与修改的交付约定

- 需要独立移动并改格式的标题、说明和题干优先使用独立 Studio 文本框（见随包技能示例），普通文档流内容保留 Markdown；需要分别移动的内容保持独立页面对象。
- 卡片等整体排版可以封装为组件，但常改文字、图片和必要外观通过显式字段暴露。复杂特效放组件内部，不吞掉正文的编辑入口。
- 接手前请人应用并保存当前编辑，读取最新工程；修改期间暂停在 Studio 编辑同一内容，完成后查看刷新结果。Studio 校验源码快照，冲突返回 HTTP 409。重新读取并确认最新文件；选区失效时重新点选，不强制覆盖。
- agent 承担初稿任务时给出可用排版；后续改逻辑要保留用户改过的 v-drag、字段和素材，只修改本次范围，不重新覆盖整份文稿。
- 交付时说明“哪些能拖、哪些能改字/换图、哪些还需改代码”，不要把画面能显示当作人可以编辑。

字段标记和组件边界见 [组件规范](components.md)。共享状态或外部数据按需阅读 [代码约定](conventions.md)，普通静态内容无需配齐多层目录。

## 开始修改前

人可以通过 Studio“视图 → 源码 → 保存并复制页面引用”将定位信息和自己的修改要求一起发给 agent。引用是可直接阅读的文本，包含工程目录、入口文件、显示页码、实际 Markdown 路径及页起始行、播放预览地址、选区和当前页原始 Markdown。选中一个或多个对象时，每个对象还包含所属源码块（`文件:起始行-结束行`，从 1 计数）、源码片段、组件定义、选中的组件或布局字段及编辑能力（`canvas`、`fields`、`layoutField`、`source`）。引用还列出实际存在的工程 AGENTS.md 和当前 addon 技能的绝对路径。源码面板另显示已存在的 CLAUDE.md，可在桌面打开工程目录或在浏览器复制路径。未能定位的选区明确标出，不提供猜测出来的行号；保存后选区失效时停止复制，需重新选中。共享块只表示所属范围。

引用是一次快照，不是持久 ID 或任务指令。收到后仍先核对磁盘当前代码：页码、行号可能变化，结合源码片段及相邻上下文确认目标；若多处匹配或对象已失效，不能猜测。日志可能早于最近一次修复。工程脚本列表只是定位入口，不代表完整依赖。复杂修改在工程目录中进行，Studio 不提供新的 Vue/TS 编辑器。桌面项目无法编译时，原生工程管理菜单可复制运行诊断；修复后再重新加载，保留既有人工布局。

例如选中卡片内标题时，引用中的目标信息可能是：

```text
当前页：第 3 页
当前页源码：D:/deck/pages/intro.md:12
选区：1 个对象

选中对象 1：GuestCard
对象类型：component
编辑能力：fields
所属源码块：D:/deck/pages/intro.md:19
组件名称：GuestCard
组件定义：D:/deck/components/GuestCard.vue
组件来源：project
组件字段：title
选中对象的页面源码：
<GuestCard title="嘉宾介绍" v-drag="[60,80,840,250]" />
```

`canvas` 表示可在画布操作对象外框，不保证内部内容均可编辑；`fields` 表示组件字段入口；`layoutField` 表示布局属性入口；`source` 表示需查源码。实际复制还会包含工程信息、播放地址和当前页完整 Markdown。

1. 阅读项目 AGENTS.md 和依赖；确认正在修改活动工程还是 Studio addon。桌面工程的包别名是 `slidev-addon-studio`，本文安装路径是 `node_modules/slidev-addon-studio/docs/custom-code/agent-guide.md`。
2. 明确要改的是外观、共享规则、外部数据还是宿主能力；只修改对应范围。
3. 查找已有组件和 store。使用内置题目时复用 useQuiz，不新建另一份相同答案状态。
4. 说明状态归属：当前组件、当前浏览器试播，或外部活动服务。Pinia 的共享范围不跨设备。
5. 0.6.0 标准桌面工程默认同盘共享运行时。改 slides.md、components、public 或 CSS 不需要装包；不要删除 node_modules、改共享链接或安装包。确需新增第三方依赖先说明取舍获用户确认，修改 package.json 后由 Studio 重新打开/准备，自动安全回退到项目独立依赖。重要接口/模型变更、后台服务和部署方式同样先确认。

## 常见任务入口

| 用户要求 | 推荐修改 |
| --- | --- |
| 改计数器样式 | components 中的显示组件及 props |
| 把计数器移到另一侧 | 页面上的 v-drag 配置或 Studio 操作 |
| 改计分规则 | store action/纯规则函数，不在模板里累加 |
| 同一份分数显示在几页 | 多处显示组件读取同一 store |
| 请求题库 | services 请求和格式转换，store 接收业务数据 |
| 手机遥控 | 先确认活动服务路线；消息最终调用同一业务操作 |
| 新的互动类型 | 一个 store 和一个组件起步，按实际需要增加其他层 |

## 公式、表格、字体与页面

- 需要独立移动或双击修改的公式使用 `StudioFormula`，以静态 `latex` 属性保存表达式，尺寸和位置由 `v-drag` 管理。保留原文中的行内公式、逐行高亮及工程宏。示例和转义规则见[随包技能](../../skills/studio-authoring/SKILL.md)。
- 人需要直接编辑行列和单元格时使用静态字面量 props 的 `StudioTable`，具体最简示例见技能；动态数据/表达式留给 agent。已有 Markdown 表格可在 Studio 转换为可编辑表格。
- 导入的项目字体文件保存在 `public/fonts/`，注册在 `public/fonts/studio-fonts.css`；素材和注册一起随工程分享。系统字体只存族名，需跨电脑一致时导入有分发授权的字体。
- `hide: true` 的页面保留源码，可在页面恢复面板取消隐藏（已加载的 Markdown）；不要把隐藏当作删除。遇到外部源码冲突按上文重新读取和确认。

## 写代码时

- 组件/应用代码仅使用公共 runtime 入口，不依赖编辑器内部 state、DOM 选择器或 Slidev 私有文件。
- 组件通过上下文 Pinia 取得 store；服务显式接收依赖。import 时不启动活动。
- props 保存配置，store 保存试播状态；操作经过 action，计数只由一个业务入口维护。
- 每个 service 写清启动者和停止者；所有定时器和事件订阅有清理。
- 页面 active 和组件 mounted 分开；预览使用示例数据，不发送正式操作。
- 不为少量低频使用自动增加队列、重试、恢复状态、数据库表或幂等协议。
- 不把只读 Pinia facade 当作安全沙箱；本阶段针对可信作者代码。

## 交付证据

视觉修改应主动查看实际渲染：复用引用中的播放地址（同一工程的开发服务），或在没有服务时运行该工程自己的 `pnpm dev --port 3031`（空闲端口）/实际入口的 Slidev 命令。页地址的 `?studio=0` 查看播放，`?studio=1` 查看编辑状态；以真实 base 路径和当前页映射为准。使用已有截图工具查看改动页，有问题就修正；只停止自己启动的服务。详细步骤和无截图环境时的处理见随包 Skill 的「自行查看实际效果」。

列出改动文件、使用接口、实际运行命令和结果，以及未验证项。新增测试只覆盖具体核心行为缺口，复用现有 fixture。检查通过后结束，不重复全量验证。浏览器最多截图；发布、远程后台和跨仓库模板同步需要另有明确范围。


## 接口速查

从 `slidev-addon-studio/runtime` 导入 `getStudioRuntime`、`useStudioContext`、`useQuiz`、`dispatchInteraction` 及其公共类型。addon 已在 setup 安装宿主；工程 setup 使用 `getStudioRuntime(app)`，组件使用 `useStudioContext()`。

- 当前页答案：`useQuiz().question(id)` 返回 computed，只读且可能为 undefined。
- 整场次数：`useQuiz().correctCount`，每页每题首次答对贡献一次。
- 页面操作：`useQuiz().dispatch(signal)`；组件外操作：`dispatchInteraction(runtime, signal)`。
- 局部清空：`clear-pending` 只清选择和反馈；整场重置：`runtime.resetTrial()`。
- 自定义 store：传入上下文的 `runtime.pinia`，需要随整场重置时登记 `runtime.onReset` 并保留取消函数。

旧代码 `dispatchInteraction(signal)` 需改为显式传宿主。不要从模块顶层保存一个主宿主供所有组件复用，这会绕过组件库和缩略图的独立状态。无网络的 service 组装示意见[代码约定](conventions.md#service-组装示意)。
