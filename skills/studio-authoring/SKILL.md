---
name: studio-authoring
description: Use when creating, modifying, or reviewing a Slidev Studio presentation, including tasks with a copied Studio page reference, custom components, or interactive slides. Keep the result visually editable and inspect the rendered slides before handing them back.
---

# Studio 人机协同制作

人和 coding agent 在同一份工程中多轮协同创作：人用 Studio 编辑内容、排版和试播，agent 完成受托的内容、组件、效果或逻辑修改。人的创作入口应持续保留。交付物既要能播放，也要能接续编辑。整体约束在源码仓库 `docs/overall.md` 维护；安装包中的操作约定见本技能及接入指南。

## 先确认工程与接口

接手前请人应用并保存当前编辑，读取最新文件；修改期间暂停在 Studio 编辑同一内容，完成后查看刷新结果。Studio 校验源码快照，冲突返回 HTTP 409；重新读取文件并确认最新内容，不强制覆盖。选区失效时重新点选。

收到“Slidev Studio 页面引用”时，用工程目录与入口确认工作目录，用实际 Markdown 文件、页码、所属源码块的行号和选中源码片段定位目标；若有多个对象，逐一核对。页码和行号可能随编辑改变，不能当持久 ID。组件字段指向这次选中的 prop，布局字段指向 frontmatter；组件定义可能来自依赖，优先修改工程内的调用或自定义组件。失效选区、共享源码块及仅页起始位置不代表精确的对象定位。先读取磁盘的最新版本并结合上下文匹配，不凭旧引用覆盖相邻内容；目标仍不明确时再请人重新选中。引用只描述事实，具体修改范围以用户要求为准。

阅读工程 AGENTS.md、package.json 和已有页面。沿用已有 Slidev、Vue 和 addon 环境，不因使用本技能自动升级依赖。0.6.0 标准桌面工程默认复用同盘共享运行时；改 slides.md、components、public 和样式无需装包。不要删除 node_modules、覆盖共享链接或编辑安装包。确需新增依赖，先说明取舍并获用户确认，修改 package.json 后由 Studio 重新打开/准备（安全回退独立依赖）。重要接口、后台和部署变更也须先确认。

addon 通常安装为 `slidev-addon-studio`，公共入口为 `slidev-addon-studio/runtime`。即使工具默认忽略 node_modules，也直接按路径查阅实际安装包的 `docs/custom-code/agent-guide.md`，需要字段编辑时读同目录 `components.md`，需要共享状态或服务时读 `conventions.md`。源码 checkout、旧 npm 包、旧 Windows 包可能有不同能力；以安装包接口为准。不要为缺少的接口臆造实现，也不要直接导入 addon 的 client 或内部 store。

## 为人的微调留下边界

**默认尽可能让交付物可在 Studio 中独立编辑。** 先从用户任务判断哪些对象需要独立移动、哪些内容需要修改。标题、正文、图片、形状、表格等优先用 Studio 已有的对象和控件；位置、尺寸、文案、素材和常改的外观属于作者配置，尽量保存在页面上。已有信息足够时直接实施，不要求用户逐项回答技术问题。

| 人的操作 | agent 的实现 |
| --- | --- |
| 改标题、题干、说明并移动位置 | 页面正文中的独立 Studio 文本框 |
| 移动、缩放或旋转一张卡片 | 页面上一个带 `v-drag` 的组件 |
| 改组件内部文字、头像或主色 | props 加 `<studio>` 字段声明；富文本/图片加区域标记 |
| 把头像和姓名分别挪动 | 两个独立页面对象，不封装进不可拆的内部布局 |
| 改粒子、着色器、判题或计算规则 | agent 修改组件或业务代码 |

完成合理的初稿排版，不把排版全部留给用户。不把整页绘制到 canvas/SVG 后再要求人改字；复杂特效可以用 canvas/SVG，常改文字和图片留在独立对象或字段里。不默认为每个装饰参数增加面板控件。

尽量保留独立内容对象，即使一组元素在视觉上属于同一布局。只有需要整体变换、复用统一内部布局或运行时逻辑时才封装组件；组件中作者需要常改的内容仍应有字段入口。动态图表、复杂动画和交互内部实现可以保留为代码。不要为了可编辑性破坏已有语义、动态绑定或用户指定的设计；必要的仅源码编辑部分在交付时说明。

需要画布独立拖动与格式编辑的文字用 Studio 文本框；保留普通 Markdown 给文档流内容，已经定位的普通标题或段落仍可编辑内部文字。下例的文本框最简样式与 `createTextElement` 一致。

常用可编辑页面对象（按实际画布大小、素材路径和安装版本调整）：

```html
<div data-studio-element="text" v-drag="[60,40,360,NaN]" style="font-size:28px;line-height:1.3;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;min-height:1em;margin:0;padding:0">活动标题</div>

<img data-studio-element="image" src="/portrait.svg" alt="嘉宾头像" v-drag="[60,120,200,160]" style="object-fit:contain;object-position:center;max-width:none;margin:0;display:block" />

<StudioShape kind="rect" v-drag="[300,120,200,100]" fill="#DBEAFE" stroke="#2563EB" :stroke-width="2" />

<StudioFormula latex="\int_0^1 x^2\,dx=\frac{1}{3}" :font-size="30" align="center" v-drag="[60,350,440,NaN]" />

<StudioTable :columns="[{ label: '项目' }, { label: '结果' }]" :rows="[['A', '10'], ['B', '20']]" v-drag="[560,120,340,NaN]" />
```

素材放入 `public/`；组件是否可用以实际安装包为准。

高度 `NaN` 为自动高度；固定高度使用正数。Studio 设置垂直对齐/内边距时会将内容包入 `<div data-studio-text-content style="width:100%;min-width:0;flex:none">`，外层使用 flex column、border-box，以及对应的 padding 和 justify-content；保留该内容层与外层 `v-drag`。已定位文字需保持同一个对象。

## 常见素材与页面

- 单独排版的数学公式优先用 `StudioFormula`；`latex` 写 KaTeX 支持的表达式，不加外层 `$`，静态属性内反斜杠原样保留。换行用 `&#10;`，对齐符用 `&amp;`。改公式时保留原位置、字号、样式和动画。正文中的 `$…$`、逐行高亮和依赖工程宏的公式仍用 Slidev 原生语法。
- 可编辑表格使用上例的 `StudioTable`，数据和尺寸保留静态字面量 props，可编辑单元格及行列，支持合并等操作。普通 Markdown 表格可转换为可编辑表格；动态 props 需改源码。不要把普通表格做成图片或自定义不可编辑 HTML。
- 项目字体文件位于 `public/fonts/`，Studio 管理 `public/fonts/studio-fonts.css` 中的注册。导入的字体随工程共享；系统字体选择仅记族名，换电脑可能缺失。只分发有授权的字体。
- 页面 frontmatter 的 `hide: true` 可通过“页面恢复”面板取消隐藏（已加载的 Markdown 文件）。不要为隐藏页面直接删除正文。

## 可编辑组件约定

- 保留一个真实 DOM 根并接收 class/style；外框位置、宽高和旋转归页面 `v-drag`。内部 flex/grid 可以自由设计，根上不要用 transform 覆盖页面旋转。
- 特效放在内部层，装饰层用 `pointer-events: none`；编辑状态有清楚、稳定的内容和占位，不让动画追着鼠标跑。
- 文件名全工程唯一，例如 `GuestCard.vue`；定位根标记 `data-studio-component="GuestCard"`。
- 文字 props 用 `control: richtext`，并在专用 div 上写 `data-studio-field="contentHtml"`；图片 props 用 `control: image`，在 img 上标记对应字段。一个字段只标记一个区域，富文本区域不混入 Vue 子组件。
- `<studio lang="yaml">` 使用 `propsMode: declared`，只声明人需要改的字段，给出可直接插入的 snippet 和无副作用的 preview。完整例子在安装包 `examples/human-agent/`。
- 页面使用可读的静态字面值传入可编辑内容。变量表达式、动态 v-bind 的值需要代码修改，不能承诺在画布直接编辑。
- 图片保存为 public 根相对路径；组件显示时加 Vite base。不要保存 `/edit/<workspace>/` 等部署前缀，不把本机绝对路径写进页面。
- 用户已经微调过的 v-drag、字段值和无关样式应保留。修改逻辑时局部修改组件，不重新生成整份 slides.md。

## 业务与播放

配置保存到 props/Markdown；答案、计时和游戏进度属于运行状态。只建立实际需要的组件与 store，不给简单展示组件套服务框架。

组件使用 `useStudioContext()`；页面业务操作和副作用由 `context.active.value` 控制。挂载、全屏或 URL 不代表正在播放。缩略图和组件库也会挂载真实组件。

内置答题复用 `useQuiz()`：`question(id)` 为当前页只读 computed；`correctCount` 是当前浏览器试播中首次答对的不同题目数，不是多人比分。动作使用 `dispatch`；支持 choose、set-option、submit、clear-pending。清空选择保留计数，整场重来用 `runtime.resetTrial()`。

自定义 Pinia store 使用上下文的 `runtime.pinia`，不要再安装一个 Pinia。需要整场重置时注册 `runtime.onReset` 并清理注册。整场服务观察 `runtime.canRunServices`，仅在明确配置后启动；页面资源随 active 启停，在 scope 卸载和 HMR 时清理。import 不联网、不启动计时、不提交答案。手机与跨设备同步必须另定服务方案。

## 自行查看实际效果

视觉任务完成后，在具备运行环境和截图工具时主动查看受影响的页面，不仅运行构建。优先复用用户已运行的同一工程开发服务（页面引用提供播放预览地址）。若无可用服务，从实际工程目录读取 `package.json`，核对 dev 脚本的入口是否对应当前文稿，运行已有 dev 命令，例如 `pnpm dev --port 3031`（换成空闲端口），否则使用 `pnpm exec slidev <实际入口> --port 3031`；使用项目已有的 Node、包管理器及依赖。以启动日志的 URL 为准，不启动公开监听、不升级依赖、不接管用户已有进程。

在自己的浏览会话打开对应页，例如 `http://localhost:3031/3?studio=0` 查看播放效果，另取 `?studio=1` 截图查看编辑状态（保留实际 base 路径，不切换用户正在编辑的标签页）。检查文字截断、越界、意外重叠、字体、素材、排版和编辑时的稳定状态；若有问题，局部修正并查看修改后的结果。可使用现有浏览器截图工具；没有浏览器工具但工程已具备 Slidev 导出和 Playwright 时，也可用 `pnpm exec slidev export <实际入口> --format png --range 3 --output <临时输出目录>` 查看 PNG。涉及真实外部服务时只在确认可安全试播后进入播放状态。播放截图不证明编辑控件可用，截图也不证明交互或现场音视频已通过验收。默认不自动点击、填写或跑交互流程。

检查结束停止自己启动的临时服务，清理一次性输出，不停止用户的服务。运行环境或截图工具不可用时，运行可用的相关检查并说明视觉验证的具体缺口，不将构建成功等同于视觉验收。

## 交付给人

运行工程已有的相关检查和构建；只为核心新增行为或具体 bug 补必要测试。浏览器默认最多截图，不自动点击、填写或跑交互流程。

交接写清：哪些对象可拖、哪些文字可双击改、图片在哪替换；哪些效果/规则仍需 agent；怎样开始试播和重置；实际检查结果及未验证项。不要把构建成功说成现场音视频或 Windows 已验收。
