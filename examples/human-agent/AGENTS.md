# Slidev Studio 人机协同制作（0.6.1）

这是普通、可移植的 Slidev 工程，人用 Studio 编辑排版，coding agent 在同一份源码中补充内容、组件、效果与逻辑。

## 先读入口

- 按实际安装版本阅读：`node_modules/slidev-addon-studio/skills/studio-authoring/SKILL.md`。
- 接入指南：`node_modules/slidev-addon-studio/docs/custom-code/agent-guide.md`，详细组件和 runtime 规范见其链接。
- 如果搜索工具默认忽略 `node_modules/`，直接按上述路径读取文件。不要猜测 addon 接口或修改其安装目录。

## 依赖与工程

- `slides.md` 是入口，Vue 组件放 `components/`，本地素材放 `public/`，样式沿用工程约定。
- Studio 0.6.0 的标准桌面工程默认复用同盘共享运行时。改文稿、组件、素材、样式不需要重新安装依赖。
- 不随意删除 `node_modules`、覆盖共享链接、编辑其中的包或重新生成锁文件。
- 确需新增第三方依赖时，先说明取舍并获用户确认；修改 `package.json` 后由 Studio 重新打开/准备工程，自动安全回退项目独立依赖。独立 Slidev 工程按其既有依赖流程维护。

## 协作与可编辑性

- 接手前请人应用并保存，读取最新文件；修改期间暂停在 Studio 编辑同一页。
- Studio 校验源码快照，冲突会返回 409；不要强制覆盖，重新读取并确认最新内容，选区失效时重新点选。
- 保留用户已经调整的 `v-drag`、props、文字、素材及无关样式。只局部修改，不重新生成整份 `slides.md`。
- 需要独立移动和改格式的标题、说明优先使用 Studio 文本框。例如：

```html
<div data-studio-element="text" v-drag="[60,40,360,NaN]" style="font-size:28px;line-height:1.3;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;min-height:1em;margin:0;padding:0">活动标题</div>
```

- `NaN` 表示自动高度；固定高度、内边距或垂直对齐见随包技能。文档流内容保留普通 Markdown。
- 需要独立排版的数学公式使用 `StudioFormula`，保留 `latex` 字面量和 `v-drag` 位置。行内公式、逐行高亮和工程自定义宏使用 Slidev 原生语法。
- 需要分别移动的对象不要封装进整页组件。组件保留单个真实 DOM 根；位置由页面 `v-drag` 管理。
- 可编辑内容使用静态字面量 props、`<studio lang="yaml">` 显式字段；富文本和图片使用对应字段标记。

## Runtime 和交付

- 只从 `slidev-addon-studio/runtime` 导入公共 API，不导入 addon 内部 store。
- 组件使用 `useStudioContext()`，业务副作用检查 `context.active.value`；缩略图、组件库与编辑状态不执行真实操作。
- 内置答题复用 `useQuiz()`；自定义 store 使用 `context.runtime.pinia`，不安装第二个 Pinia。工程 setup 可用 `getStudioRuntime(app)`。
- import 时不联网、不启动计时、不提交答案。整场服务观察 `runtime.canRunServices`，明确启停并清理；跨设备同步须另行确认方案。
- 按实际任务完成初稿排版，运行 `pnpm build` 和必要检查；交付说明可拖动、可编辑、需代码修改的入口与实际验证结果。
