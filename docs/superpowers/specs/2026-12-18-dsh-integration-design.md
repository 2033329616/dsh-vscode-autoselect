# 设计文档：dsh-auto-selection 0.8.0 —— fork 整合版（单扩展）

> 日期：2026-12-18 · 状态：待批准
> 上游：[Fengze233/dsh-vscode](https://github.com/Fengze233/dsh-vscode)（MIT，基线 main = 0.5.4 / commit b38c0ee）
> 配套：`handover.md`（现补丁架构维护手册，整合后部分章节作废）、`integration-analysis.md`（可行性报告）

---

## 1. 意图与背后的原因

`dsh-auto-selection` 目前是"触发层"薄插件：选区监听 → 调官方扩展命令 → 靠**运行时文件补丁**
（3 份桥接 client.js + 1 份官方 extension.js）实现替换模式与面板门控。补丁架构的维护税
（锚点漂移、逐字节校验重装、三份同步、探测注入降级，见 handover §8.1）已经超过功能本身的复杂度。

上游官方扩展是 MIT 开源、带 479 个测试的完整 TypeScript 项目，且**被补丁文件的源码就在其仓库里**
（`bridge-client/lib/client.js`，构建时内联 `core.js`）。因此把"触发层 + 补丁层"整体升格为
上游代码库的原生功能，是比打补丁更稳的形态。

**一句话目标：装一个 `dsh-auto-selection` 0.8.0，得到官方 DSH 面板的全部功能 + 原生自动添加/替换模式。**

## 2. 目标 / 非目标 / 反目标

### 目标
1. 单扩展：安装 0.8.0（同 ID `local.dsh-auto-selection` 原地升级）即拥有面板 + 自动添加；
2. 官方 0.5.4 功能 100% 对齐（面板三形态、服务自启、鉴权中继、桥接、图片回退、缩放、远程、i18n、卸载钩子）；
3. v5 替换模式语义成为桥接源码的原生行为（handover §1 的替换/追加/幂等规则不变）；
4. 面板门控改为同模块直接函数调用（`activeChatProvider`），探测注入补丁作废；
5. 消灭全部运行时文件补丁：不再写任何 `.orig` 备份、watchFile 重打、跨扩展命令；
6. 桥接替换逻辑获得上游测试框架内的回归测试（移植现有 8 场景状态机测试）。

### 非目标
- 不给官方功能做任何增删改（包括不改官方命令/设置/视图的 ID 与行为）；
- 不打包 DSH 桌面应用（聊天 UI 仍是外部前置条件）；
- 不发布到 Marketplace（个人使用，本地 vsix）；
- 本期不做上游贡献/PR（后续可选）；
- 不改动 `dsh.*` 任何设置的语义与默认值。

### 反目标（技术上做得到、但做出来就算失败的事）
- 引入任何相对官方 0.5.4 的行为回归；
- 重新引入任何形式的运行时文件补丁（哪怕"只是临时"）；
- 破坏现有用户设置延续性（`dshAutoSelection.{enabled,delayMs,dedupeMs,showStatusBar,requirePanelOpen}` 必须原样生效）；
- 桥接包伪造高于上游的版本号（如 0.5.5+），污染未来与上游的同步。

## 3. 约束

| 约束 | 说明 |
|---|---|
| 许可证 | 上游 MIT（© 2026 Fengze233）：保留 LICENSE 原文，README 注明 fork 来源与改动范围 |
| 基线 | main HEAD（b38c0ee，"Merge PR #65"），package.json 版本 0.5.4；fork 基于源码而非已装 bundle，main 若含未发布改动可直接采用 |
| 构建环境 | Node ≥ 22（本机 v24.20.0）、npm 11.19、git 2.55；esbuild 构建；`npm test` 479 个测试（含真实 dsh web 流程，本机 DSH 已装） |
| VS Code | engines `^1.91.0`（跟随上游） |
| 运行时前置 | DSH 桌面应用（`D:\Program Files (x86)\deepseek`，服务 127.0.0.1:3080）必须存在 |
| 迁移顺序 | 官方扩展的卸载钩子（`out/uninstall.js`）会清理桥接包 → **必须先卸官方、再装整合版**；两扩展同时存在会撞 view ID（`dsh.panel`）与命令，禁止共存 |
| 现存补丁残留 | 迁移时 profile 内 3 份 v5 补丁 client.js 由整合版安装器按内容校验自动重装覆盖；官方目录内的补丁随官方卸载消失；`.orig` 备份残留无害 |

## 4. 用户已拍板的决定

1. **整合方式**：fork 上游源码，构建单一扩展（方案 A）；
2. **身份**：沿用名称「DSH 选中自动添加」、扩展 ID `dsh-auto-selection`（publisher `local`），原地升级；
3. **功能范围**：官方功能 100% 保留，自动添加成为原生能力。

## 5. 建造者决定（以下是我的决定，非用户拍板）

1. **fork 位置**：`d:\ProgramData\workspace\程序分析\dsh-vscode-fork\`，完整克隆（非浅克隆），
   添加 `upstream` 远程指向官方仓库，便于日后 `git fetch upstream && git merge` 同步更新。
   （`tools\_dsh-vscode-upstream` 浅克隆为本次分析的一次性产物，fork 建好后可删。）
2. **版本号**：扩展 0.8.0（延续用户自己的版本序列）；桥接包保持 `0.5.4` 不升号——
   整合版安装器以"版本或 client.js 内容不匹配"为重装条件，fork 源码即权威源，内容校验自洽；
   不伪造版本号以免污染未来与上游的同步。
3. **设置项**：
   - 保留 `dshAutoSelection.*` 五项：`enabled` / `delayMs`(700) / `dedupeMs`(3000) / `showStatusBar` / `requirePanelOpen`(true)，描述文案沿用现 0.7.0；
   - **删除 `patchBridge`**——整合后不存在"打补丁"，该设置失去意义（反目标第 3 条只约束其余五项）；
   - `dsh.*` 全部继承，不改默认值。
4. **自动选择原生实现**（新增 `src/autoSelection.ts`，从现 extension.js 触发层移植，~200 行 TS）：
   - 选区监听 `onDidChangeTextEditorSelection` + 防抖（delayMs）+ 去重（dedupeMs）+ in-flight 防护 + 竞态复查；
   - 门控：直接调用同模块的 `activeChatProvider()`（= `selectChatTarget(panels) ?? activeEditorProvider()` 的可见性判定）——
     `requirePanelOpen=true` 且无可见面板 → 静默跳过（记录日志）；不再需要探测命令、不再 fail-closed 降级；
   - 插入路径：复用官方 `addSelectionToChat` 的内部实现——在 `src/extension.ts` 中把该命令的处理体
     抽成可复用函数（bundle 中位于 ~5294 行），命令与自动选择共用；不再跨扩展 `executeCommand`；
   - 手动触发（`dshAutoSelection.addSelection` 命令 / Ctrl+Alt+D / 命令面板）**不门控**，保持官方行为（面板未开时打开并插入）；
   - 状态栏开关 + `dshAutoSelectionPaused` context key + 输出通道「DSH 自动添加」全链路日志（沿用现行为）。
5. **v5 替换补丁 → 桥接源码**：把现 extension.js 中 `PATCH_REPLACEMENT`（v5 两阶段替换逻辑，
   锚点为 `bridge-client/lib/client.js` 源码 215–216 行 `mentions.join` / `insertTextIntoFocused` 处）
   移植为源码原生代码：prefix 不变量 + 两阶段全选重写（phase1 设选区 / phase2 150ms 漂移检查后
   `insertText(prefix+新引用)`）+ `startsWith(prefix)` 脱节校验落追加 + textarea 回退路径。
   不再需要 PATCH_MARKER/LEGACY_MARKERS/还原逻辑。webview 日志标记 `[dsh-auto-sel:v5]` 保留（调试连续性）。
6. **测试移植**：`tools/test-replacement-state-machine.js` 的 8 场景（含 mock 复现"未同步选区被回滚"）
   移植到 `test/bridge/`，使用上游测试框架（node:test，参照现有 `test/bridge/*.test.ts` 风格）。
7. **迁移步骤**（见 §7）：先卸官方 → 装 0.8.0 → 重载窗口 → 按 handover §6 五场景验证。
8. **文档**：设计文档暂存本目录（工作区非 git 仓库）；fork 建好后移入 fork 的
   `docs/superpowers/specs/2026-12-18-dsh-integration-design.md` 并 commit；handover.md 更新为 fork 维护章节。
9. **新增文案不做 l10n**（建造者自查时补定的决定）：`dshAutoSelection.*` 设置与命令沿用现 0.7.0 的
   纯中文文案，不套官方 `%dsh.*%` + package.nls 模式——个人使用、与现有体验一致、改动面最小；
   日后若需要再 l10n 化。

## 6. 实现概要（供制定计划）

### 6.1 基线验证（步骤 0）
```
git clone（完整）→ dsh-vscode-fork/
npm install
npm test          # 479 个基线测试必须全绿（如有环境性失败，记录并继续，不阻塞）
npm run compile   # 产出 out/extension.js
```

### 6.2 自动选择模块（步骤 1）
- 新增 `src/autoSelection.ts`；`src/extension.ts` 激活时挂载、deactivate 时清理；
- `src/extension.ts`：将 `addSelectionToChat` 命令处理体抽为共享函数（供命令与 autoSelection 调用）；
- `package.json`：并入 `dshAutoSelection.*` 五项设置、两条命令、Ctrl+Alt+D 键绑定
  （`when: editorHasSelection && !dshAutoSelectionPaused`）；activationEvents 已含 `onStartupFinished`，无需新增；
- 门控语义表：
  | 触发 | requirePanelOpen=true | requirePanelOpen=false |
  |---|---|---|
  | 自动（框选） | 面板不可见 → 跳过+日志 | 不可见 → 打开面板并插入（官方行为） |
  | 手动（键/命令） | 打开面板并插入 | 打开面板并插入 |

### 6.3 桥接替换模式（步骤 2）
- 修改 `bridge-client/lib/client.js`（源码），将 insertMentions 的"追加"实现替换为 v5 两阶段逻辑；
- `npm run compile` / `scripts/bridge-build.mjs` 重新构建 → `out/bridge-client/lib/client.js` 产物含原生逻辑；
- 安装器（`src/bridge/installer.ts`）无需改动：它按自身源码内容做版本/内容校验，自然分发原生版本。

### 6.4 测试（步骤 3）
- `test/bridge/replacement.test.ts`：8 场景状态机测试（连选替换 / 打字后追加 / 前缀保留 / 重试幂等 / 清空不复活 / 跨元素隔离 / 脱节落追加 / 异步落地）；
- 上游 479 测试保持全绿。

### 6.5 打包与文档（步骤 4–5）
- `package.json`：version 0.8.0，publisher `local`，description 注明"含官方 DSH 面板全部功能 + 原生自动添加（fork 自 Fengze233/dsh-vscode 0.5.4）"；
- README：合并官方中英 README + 自动添加章节（使用方式/替换规则/FAQ 沿用现 README）+ fork 声明与改动清单；
- 保留官方 `uninstall` 钩子、walkthrough、l10n、图标资产；
- `npm run package` 或按 handover §8.3 手工打 vsix。

### 6.6 迁移与验证（步骤 6–7）
1. 卸载官方扩展 `fengze233.dsh-vscode-panel`（卸载钩子清理桥接）→ **先读 `src/uninstall.ts` 确认清理范围**；
2. 安装 `dsh-auto-selection-0.8.0.vsix`（同 ID 原地升级）→ 重载窗口；
3. 激活时整合版安装器向 profile 重装原生桥接（覆盖/重建 cordis.patch.yml 登记）；
4. 验证（handover §6 五场景）：
   - 空输入框连选 → 只剩第二个；
   - 打字后加片段 → 再选 → 替换旧片段且保留文字；
   - 混排 → 替换最后片段；打字隔开 → 追加；不成对堆积；
   - 面板未开框选 → 不弹不插（输出面板有跳过日志）；
   - 面板开着框选 → 正常插入；
   - 另加：官方功能抽查（面板三形态、右键添加文件、桥接文件点击打开、图片回退）。
5. 残留清理确认：profile 内无 `.dsh-auto-sel.orig` 依赖、无 v5 标记残留（原生源码无需标记）。

## 7. 验证计划（完成标准）

- [ ] `npm test` 全绿（479 基线 + 新增替换测试）；若基线中有环境性失败（如 `dsh` CLI 不在 PATH），按 §8 记录在案、不阻塞；
- [ ] `node --check` 产物通过；vsix 可安装；
- [ ] 迁移后五场景 + 官方功能抽查全部通过；
- [ ] 无任何运行时补丁残留（grep 安装目录与 profile：无 `dsh-auto-selection:v5` 标记依赖、无 watchFile 补丁代码）；
- [ ] 设置延续验证：0.7.0 的 `dshAutoSelection.*` 设置在 0.8.0 中继续生效（enabled=false 时不插入等）。

## 8. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 上游持续演进，fork 漂移 | git fork 工作流：`upstream` 远程 + 定期 merge；关注上游是否自行实现自动选择（issue #7/#10 同方向，0.5.4 已做手动版） |
| `uninstall.js` 清理范围不明 | 迁移前读 `src/uninstall.ts`（6.6KB）确认；若它删除 profile 桥接，整合版激活重装即可自愈 |
| 两扩展共存（用户忘卸官方） | 迁移步骤强制先卸官方；0.8.0 README 首行注明 |
| DSH 桌面应用升级改变输入框行为 | 与现状相同（桥接适配层问题），handover §4.1 的 Lexical 结论仍适用 |
| 基线测试含真实 dsh web 流程、环境依赖 | 步骤 0 先跑基线；环境性失败记录在案不阻塞 |

## 9. 现有资产清单（建造者可直接取用）

| 资产 | 位置 | 用途 |
|---|---|---|
| 现扩展源码（574 行） | `dsh-auto-selection/extension.js` | 触发层移植来源；`PATCH_REPLACEMENT`（82–185 行）= v5 替换逻辑权威实现 |
| 8 场景状态机测试 | `tools/test-replacement-state-machine.js` | 移植到 `test/bridge/` |
| 官方补丁测试 | `tools/test-official-patch.js` | 整合后作废（探测补丁消失） |
| 交接文档 | `handover.md` | §1 替换语义、§4.1 Lexical 结论、§6 验证场景、§7 排查手册（日志通道部分保留） |
| 可行性报告 | `integration-analysis.md` | 背景与方案对比 |
| 上游浅克隆（一次性） | `tools/_dsh-vscode-upstream` | 分析用；正式 fork 重新完整克隆后可删 |
| 0.7.0.vsix | `dsh-auto-selection-0.7.0.vsix` | 回滚保留 |

---

## 10. 建造者自查记录（2026-12-18）

无子代理工具，按 superpowers 流程由本人以"全新建造者"身份通读本文档做检查：

- **需要用户回答的问题：无。** 关键信息均有明确指向（v5 权威实现 = extension.js `PATCH_REPLACEMENT`；
  桥接锚点 = 源码 client.js 215–216 行；迁移前置 = 先读 `src/uninstall.ts`；测试框架 = `test/bridge/` 既有风格）。
- **次要决定（已定，标注为建造者决定）**：新增文案不做 l10n（§5.9）；基线环境性失败的放行口径（§7 第 1 条）。
- 文档状态 → 待用户批准。
