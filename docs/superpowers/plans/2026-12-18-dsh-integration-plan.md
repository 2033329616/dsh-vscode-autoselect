# DSH 整合版（dsh-auto-selection 0.8.0）实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 subagent-driven-development（推荐）或 executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 把 dsh-auto-selection（自动添加选区到 DSH）与官方 DSH 面板扩展（Fengze233/dsh-vscode 0.5.4）合并为单一扩展 `local.dsh-auto-selection` 0.8.0，消灭全部运行时文件补丁。

**架构：** fork 上游 TypeScript 源码（MIT），新增 `src/autoSelection.ts` 原生实现触发层（选区监听/防抖/去重/门控/状态栏），v5 替换模式移植进 `bridge-client/lib/client.js` 工厂源码随构建分发；面板门控直接调用官方 `activeChatProvider` 闭包，插入复用官方 `addSelectionToChat` 内部路径。

**技术栈：** TypeScript + esbuild（上游构建链）；node:test + node:assert/strict（上游测试框架）；node:vm（桥接替换测试的 DOM mock 驱动）；VS Code Extension API ^1.91.0。

**规格：** `dsh-auto-selection/2026-12-18-dsh-integration-design.md`（本计划实现该设计；执行者两份都读。fork 建好后本计划移入 fork `docs/superpowers/plans/`，设计文档移入 `docs/superpowers/specs/`）

## 全局约束

- Node ≥ 22（本机 v24.20.0）、npm 11.19、git 2.55；VS Code engines `^1.91.0`（跟随上游，不改）
- 上游基线：main = 0.5.4（commit b38c0ee "Merge PR #65"）；fork 基于源码而非已装 bundle
- 扩展版本 **0.8.0**；桥接包 `BRIDGE_VERSION` 保持 **"0.5.4"**（不伪造版本号，见设计反目标）
- 扩展 ID 不变：`local.dsh-auto-selection`（publisher `local`，name `dsh-auto-selection`），displayName「DSH 选中自动添加」
- 设置项保留五项（纯中文文案，不做 l10n）：`dshAutoSelection.enabled`(true) / `delayMs`(700，钳制 100–5000) / `dedupeMs`(3000，钳制 0–60000) / `showStatusBar`(true) / `requirePanelOpen`(true)；**删除 `patchBridge`**；`dsh.*` 全部继承不改
- 命令：`dshAutoSelection.addSelection`（标题「将所选内容添加到 DSH 对话」，category「DSH 自动添加」）/ `dshAutoSelection.toggle`（「暂停 / 恢复『选中自动添加到 DSH』」）；键绑定 `ctrl+alt+d`（mac `cmd+alt+d`），when `editorHasSelection && !dshAutoSelectionPaused`
- 桥接 webview 日志标记 `[dsh-auto-sel:v5]` 保留；扩展输出通道「DSH 自动添加」保留
- 禁止任何运行时文件补丁（.orig 备份 / watchFile 重打 / 跨扩展 executeCommand / 探测命令注入）
- 迁移顺序硬约束：**先卸载官方 `fengze233.dsh-vscode-panel` → 再装 0.8.0 → 重载窗口**；两扩展禁止共存（view ID `dsh.panel` 冲突）
- DSH 桌面应用（`D:\Program Files (x86)\deepseek`）是运行时前置条件，整合不改变
- MIT 归属：保留上游 LICENSE 原文；README 注明 fork 自 Fengze233/dsh-vscode 0.5.4 及改动清单
- `npm test` 基线 479 个测试不得回归；环境性失败（如 `dsh` CLI 不在 PATH）记录在案、不阻塞（设计 §8）

## 审查重点（Review Focus）

规格隐含、且必须由对应任务测试钉住的失败模式（按最可能伤到使用者排序）：

1. **连续/重复框选**：同一选区在 `dedupeMs` 窗口内重复触发（拖动选择、官方重发）→ 不得堆积两条引用。→ 钉住测试：任务 3 `isDuplicateSelection` 系列。
2. **插入在途时新选区到达**：官方 `insertWaiter` 单槽，并发调用互相干扰 → in-flight 防护必须跳过第二次触发。→ 钉住测试：任务 3 `InFlight` 系列。
3. **防抖等待期间面板可见性变化**：调度时面板开着、触发时已关 → 门控必须在**触发时刻**复查，不能在调度时判定。→ 钉住测试：任务 3 `shouldSkipAutoInsert` 系列 + fire 时复查步骤。
4. **两阶段替换期间用户打字**：phase2 执行前选区漂移 → 必须中止、不得误写用户内容。→ 钉住测试：任务 2 SC7。
5. **设置/状态栏暂停后自动添加**：`enabled=false` 或暂停状态下自动触发必须立即停止；手动命令（命令面板）不受暂停影响（键绑定隐藏但命令可用，与现 0.7.0 一致）。→ 钉住测试：任务 3 `buildAutoSelectionConfig` 钳制系列 + 暂停语义步骤。

---

### 任务 1：fork 基座与基线验证

**文件：**
- 创建：`d:\ProgramData\workspace\程序分析\dsh-vscode-fork\`（完整克隆）
- 移动：`dsh-auto-selection\2026-12-18-dsh-integration-design.md` → `dsh-vscode-fork\docs\superpowers\specs\`
- 移动：`dsh-auto-selection\2026-12-18-dsh-integration-plan.md`（本文件）→ `dsh-vscode-fork\docs\superpowers\plans\`

- [ ] **步骤 1：完整克隆并记录基线**

```powershell
cd d:\ProgramData\workspace\程序分析
git clone https://github.com/Fengze233/dsh-vscode.git dsh-vscode-fork
git -C dsh-vscode-fork log --oneline -1   # 预期 b38c0ee（或更新；记录实际 HEAD）
```

克隆的 `origin` 即官方仓库（设计 §5.1 的 upstream 语义由 origin 承担，不再另加重复远程——建造者调整，已在交接消息声明）。

- [ ] **步骤 2：安装依赖并跑基线测试**

运行：`npm install`，然后 `npm test`（= `node scripts/build.mjs --test && node scripts/test.mjs`）
预期：479 个测试通过。**若出现环境性失败**（集成测试需要 `dsh` CLI 在 PATH 等）：记录失败清单到交接消息，不阻塞后续任务；单元/构建测试必须全绿。

- [ ] **步骤 3：验证完整构建**

运行：`npm run compile`
预期：产出 `out/extension.js`、`out/uninstall.js`、`out/test/`、`out/bridge-client/lib/client.js`（含 `/*__CORE_INLINE__*/` 替换完成，无占位符残留——`test/bridge/client-build.test.ts` 已覆盖）。

- [ ] **步骤 4：文档移入 fork 并 commit**

```powershell
cd dsh-vscode-fork
mkdir docs\superpowers\specs, docs\superpowers\plans
git -C .. move 设计文档 docs\superpowers\specs\2026-12-18-dsh-integration-design.md
git -C .. move 计划文档 docs\superpowers\plans\2026-12-18-dsh-integration-plan.md
git add docs; git commit -m "docs: add integration design and implementation plan"
```

（`dsh-auto-selection\handover.md` 与 `integration-analysis.md` 留在原处：前者待任务 4 改写，后者是历史背景。）

---

### 任务 2：桥接替换模式原生化（v5 → client.js 源码）

**文件：**
- 修改：`bridge-client\lib\client.js`（`insertMentions` 函数，194–217 行；锚点 = 215–216 行 `const text = mentions.join(' ') + ' ';` / `return insertTextIntoFocused(el, text);`）
- 创建：`test\bridge\replacement.test.ts`

**不移植的东西**（明确排除）：`PATCH_MARKER`/`LEGACY_MARKERS`/`transformClientContent`/`.orig` 还原逻辑——源码即权威，无需标记与还原。

- [ ] **步骤 1：编写失败的测试（移植 8 场景状态机）**

创建 `test/bridge/replacement.test.ts`。harness 从 `dsh-auto-selection\tools\test-replacement-state-machine.js`（218 行）移植，机制对照：

- `makeClock()`：手动时钟（`now`/`setTimeout`/`advance`），原样移植；
- `makeEnv()`：mock `el`（contenteditable/textarea 两型，`textContent` getter/setter 映射 `content.v`）、`sel`（`addRange` 后 `synced=false`，`clock.setTimeout(0)` 翻真——复现 Lexical 异步选区同步）、`doc`（`addEventListener` 收集、`createRange`）、`consoleMock`（`logs[]`）、`insertTextIntoFocused` mock（**回滚语义必须保留**：contenteditable 折叠选区→立即追加；非折叠且 `!synced`→回滚 no-op 返回 true；非折叠且 `synced`→整体替换；textarea→按 selectionStart/End 替换）；
- **驱动方式（与旧 harness 的关键差异，建造者注意）**：旧 harness 直接调用补丁片段函数；新 harness 用 `node:vm` 驱动**真实构建产物**——`buildBridgeClient({coreSource, clientTemplate, outDir: tmpdir})`（先例：`test/bridge/client-build.test.ts`）→ 读 `tmpdir/lib/client.js` → 在 vm context 中执行，mock 全局：`window.__ModuleLoader__.load`（捕获 factory）、`window`（`getSelection`/`addEventListener('message')`/`__dshVscodeBridgeReady`）、`document`（mock）、`console`、`setTimeout`（接 fake clock）、`Date`（接 mock now）、`parent.postMessage`（捕获 ack）、`navigator`（可选 stub）；调用 `factory(() => ({}))`（require stub 返回空对象；若 factory 对未知 require 抛错，按实际调用补 stub——建造者裁量）；
- 触发插入：向 message handler 派发 `{ kind: 'insertMentions', mentions: [...] }`（client.js 636 行处理器，无握手门槛），回执从 `parent.postMessage` 捕获（`{kind:'insertMentionsAck', ok}`）；若 message 监听器要求先握手，则先派发 `{kind:'bridgeHello', token:'t'}`（615 行）——建造者按源码实况定；
- **每个场景用全新 vm context**（factory 闭包状态天然隔离）。

8 个场景与断言（取值逐字来自现 harness，引用文本 `A=['@f.sh: 25~26']`、`B=['@f.sh: 45~52']`）：

| 场景 | 步骤 | 断言 |
|---|---|---|
| SC1 空框 | 插入 A → advance(1000) → 插入 B | 终态 `content.v === '@f.sh: 45~52 '`（首次追加、再选替换） |
| SC2 有前缀 | 初始 `'hi'` → 插入 A → 插入 B | 先 `'hi @f.sh: 25~26 '`，后 `'hi @f.sh: 45~52 '`（替换保留 hi） |
| SC3 手动编辑 | `'hi'` → 插入 A → `type(' x')` → 插入 B | `'hi @f.sh: 25~26 x @f.sh: 45~52 '`（手动编辑后追加，绝不覆盖） |
| SC4 幂等 | 插入 A → 重发 A | 终态 `'@f.sh: 25~26 '`（只一条，不堆积） |
| SC5 清空不复活 | 插入 A → `content.v=''`（模拟 DSH 发送后清空）→ 插入 B | `'@f.sh: 45~52 '`（不复活旧前缀） |
| SC6 脱节落追加 | `content.v` 不以记录 prefix 开头（人为改写）→ 插入 | 安全追加 `'hi @f.sh: 25~26 @f.sh: 45~52 '`（startsWith 校验失败 → 追加） |
| SC7 漂移中止 | 插入 A → phase2 前破坏选区（`sel.synced` 或 rangeCount 置坏）→ advance | 终态仍 `'@f.sh: 25~26 '`（不误写）且 `logs` 含 `'drift'` |
| SC8 textarea | `textarea:true` 初始空 → 插入 A → 插入 B | 先 `'@f.sh: 25~26 '`，后 `'@f.sh: 45~52 '`（setSelectionRange 整体重写路径） |

测试名格式：`test('SC1 空输入框：首次追加、再选替换', ...)` 等 8 个 + 1 个产物冒烟（构建产物含 `[dsh-auto-sel:v5]` 日志标记）。

- [ ] **步骤 2：运行测试验证失败**

运行：`npm test`（或先 `node scripts/build.mjs --test` 再 `node --test out/test/bridge/replacement.test.js`）
预期：新测试 FAIL（当前 `insertMentions` 是纯追加：SC1 第二次插入会得到 `'@f.sh: 25~26 @f.sh: 45~52 '`）；其余 479 个基线测试不受影响。

- [ ] **步骤 3：把 v5 逻辑移植进 `insertMentions`**

修改 `bridge-client/lib/client.js`：保留 194–214 行（元素定位/焦点/光标移到末尾）不动，把 215–216 行两行锚点替换为 v5 原生逻辑。权威实现 = `dsh-auto-selection\extension.js` 的 `PATCH_REPLACEMENT`（82–185 行，逐行移植），要点：

- 状态放 **factory 闭包**（`let replaceState = { prefix:'', lastEl:null, lastInsertTs:0, lastUserEditTs:0, prog:false, bound:false }`），**不用 `globalThis`**（旧补丁的 `globalThis.__dshAutoSelState` 是补丁时代的妥协；闭包状态随页面重载自然重置，且每场景测试隔离更干净）；
- 用户编辑监听（`beforeinput`/`input`，capture）：`prog` 期间跳过、`target !== lastEl` 跳过 → 记 `lastUserEditTs`；与既有 undo 跟踪（`bindUndoTracking`/`programmaticWrite`，224–258 行）**互不合并**——两套监听各自独立，现逻辑已验证，YAGNI；
- 替换判定：`dasHasPrev && lastUserEditTs < lastInsertTs && (cur.length > 0 || prefix.length === 0)`；
- contenteditable 替换：`cur.startsWith(prefix)` 通过 → 两阶段（phase1 `selectNodeContents` 全选 + 更新状态 + 立即 `return true`；phase2 `setTimeout(150)` 漂移检查（`rangeCount===0 || isCollapsed || anchor/focus 不在 el 内` → 记 drift 日志中止）→ `prog=true` → `insertTextIntoFocused(el, prefix+text)` → 日志 phase2/phase2+400ms）；
- textarea 替换：`setSelectionRange(0, cur.length)` + 同步整体重写；
- 追加路径：末尾非空白（空格/tab/换行/回车以外）补一个空格分隔；`insertTextIntoFocused` 成功后才更新 `prefix = cur + sep` 与 `lastEl`；
- 日志：`[dsh-auto-sel:v5]` 的 `phase1`/`phase2`/`phase2+400ms`/`sync` 四类，字段与现实现一致（`cur/prefix/ins`、`cmdOk/before/afterSync/payload`、`after`、`replace/ins`）——排查手册（handover §7.1）继续可用。

- [ ] **步骤 4：运行测试验证通过**

运行：`npm test`
预期：8 场景 + 冒烟全 PASS；479 基线无回归（`client-build.test.ts` 的产物校验仍过——模板占位符机制未动）。

- [ ] **步骤 5：Commit**

```bash
git add bridge-client/lib/client.js test/bridge/replacement.test.ts
git commit -m "feat(bridge): native replace-mode for mention insertion (port of dsh-auto-selection v5)"
```

---

### 任务 3：扩展侧原生自动选择（autoSelection.ts + package.json 合并）

**文件：**
- 创建：`src\autoSelection.ts`
- 修改：`src\extension.ts`（`activate()` 内挂载；`addSelectionToChat` 1071–1100 行保持原样，作为共享插入入口）
- 修改：`package.json`（并入 `dshAutoSelection.*` 设置、两条命令、键绑定）
- 创建：`test\autoSelection.test.ts`

**接口钉死**（任务内一致使用）：

```ts
// src/autoSelection.ts
import type { DshPanelProvider } from './panel/provider';

export interface AutoSelectionConfig {
  enabled: boolean; delayMs: number; dedupeMs: number;
  showStatusBar: boolean; requirePanelOpen: boolean;
}
export const DEFAULT_AUTO_SELECTION_CONFIG: AutoSelectionConfig =
  { enabled: true, delayMs: 700, dedupeMs: 3000, showStatusBar: true, requirePanelOpen: true };

/** 纯函数：从原始设置值构建配置（缺省取默认、数值钳制 delayMs∈[100,5000]、dedupeMs∈[0,60000]） */
export function buildAutoSelectionConfig(raw: Partial<AutoSelectionConfig> | undefined): AutoSelectionConfig;
/** 读 vscode 配置并委托 buildAutoSelectionConfig */
export function readAutoSelectionConfig(): AutoSelectionConfig;

export interface SelectionKey { fsPath: string; startLine: number; startChar: number; endLine: number; endChar: number; }
/** 纯函数：同 fsPath + 同选区 + now-at < dedupeMs → true */
export function isDuplicateSelection(
  last: (SelectionKey & { at: number }) | null, key: SelectionKey, now: number, dedupeMs: number): boolean;

/** 纯函数：门控判定 = requirePanelOpen && !panelVisible */
export function shouldSkipAutoInsert(panelVisible: boolean, requirePanelOpen: boolean): boolean;

/** 纯函数：in-flight 防护（官方 insertWaiter 单槽）；tryAcquire 在途时返回 false */
export function createInFlightGuard(): { tryAcquire(): boolean; release(): void };

export interface AutoSelectionDeps {
  context: vscode.ExtensionContext;
  /** 与官方 activeChatProvider（extension.ts:1022）同语义：可见面板 provider，null=无可见面板 */
  getActiveChatProvider: () => DshPanelProvider | null;
  /** 官方 addSelectionToChat（extension.ts:1071）本体：手动语义（面板未开时打开并插入） */
  insertSelectionToChat: () => Promise<void>;
}
/** 注册全部（选区监听/防抖/去重/门控/状态栏/两条命令/输出通道）；返回 Disposable 由调用方 push 进 subscriptions */
export function registerAutoSelection(deps: AutoSelectionDeps): vscode.Disposable;
```

- [ ] **步骤 1：编写失败的测试（纯函数部分）**

创建 `test/autoSelection.test.ts`（node:test + assert/strict；vscode 依赖走 `test/vscode-stub.ts` 别名，先例 `test/config.test.ts`）：

```ts
test('isDuplicateSelection: 窗口内同选区 → true；超窗/异选区/无记录 → false', () => {
  const key = { fsPath: 'a.ts', startLine: 1, startChar: 0, endLine: 2, endChar: 5 };
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, key, 2000, 3000), true);
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, key, 4000, 3000), false); // 超窗（3000ms 边界：now-at === dedupeMs 视为不重复）
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, { ...key, startLine: 9 }, 2000, 3000), false);
  assert.equal(isDuplicateSelection(null, key, 1000, 3000), false);
});
test('shouldSkipAutoInsert: 门控真值表', () => {
  assert.equal(shouldSkipAutoInsert(false, true), true);   // 面板未开 + 要求开 → 跳过
  assert.equal(shouldSkipAutoInsert(true, true), false);
  assert.equal(shouldSkipAutoInsert(false, false), false); // 不要求 → 官方行为（开面板）
  assert.equal(shouldSkipAutoInsert(true, false), false);
});
test('buildAutoSelectionConfig: 缺省与钳制', () => {
  assert.deepEqual(buildAutoSelectionConfig(undefined), DEFAULT_AUTO_SELECTION_CONFIG);
  assert.equal(buildAutoSelectionConfig({ delayMs: 10 }).delayMs, 100);
  assert.equal(buildAutoSelectionConfig({ delayMs: 99999 }).delayMs, 5000);
  assert.equal(buildAutoSelectionConfig({ dedupeMs: -5 }).dedupeMs, 0);
});
test('createInFlightGuard: 在途时第二次 acquire 失败', () => {
  const g = createInFlightGuard();
  assert.equal(g.tryAcquire(), true);
  assert.equal(g.tryAcquire(), false);
  g.release();
  assert.equal(g.tryAcquire(), true);
});
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npm test` → 预期 FAIL（`src/autoSelection.ts` 不存在，模块解析失败）。

- [ ] **步骤 3：实现 `src/autoSelection.ts`**

纯函数按上面签名实现（函数体由实现者写，取值已钉死）。`registerAutoSelection` 的命令式接线按以下行为规格（从现 `dsh-auto-selection\extension.js` 186–574 行移植，**剥掉全部补丁管理代码**）：

- 激活时 `readAutoSelectionConfig()`；`onDidChangeConfiguration(dshAutoSelection.*)` 变化时重读（现实现为事件时现读，等价）；
- `vscode.window.onDidChangeTextEditorSelection`：`enabled` 且未暂停时 → 取选区（空选区忽略）→ `dedupeMs` 去重（`isDuplicateSelection`）→ 防抖 `delayMs`（新事件重置定时器）→ 到期 `fire`：
  1. 复查活动编辑器/选区仍有效（竞态复查，现 `fireInsert` 逻辑）；
  2. in-flight：`tryAcquire()` 失败 → 记日志跳过；
  3. **门控在触发时刻判定**：`getActiveChatProvider() === null && requirePanelOpen` → `shouldSkipAutoInsert` 为 true → 记日志「面板未开，跳过」并返回（不弹面板）；
  4. `await insertSelectionToChat()`（官方路径：生成 `@路径: 起~止` 引用 + 插入 + 提示消息，与现 0.7.0 行为一致）；`finally release()`；
- 手动命令 `dshAutoSelection.addSelection`：直接 `insertSelectionToChat()`——不门控、不防抖、不去重（键绑定在暂停时由 when 子句隐藏，命令面板始终可用）；
- `dshAutoSelection.toggle`：翻转暂停态 → `vscode.commands.executeCommand('setContext', 'dshAutoSelectionPaused', paused)` + 状态栏刷新；暂停只停自动触发，手动命令仍可用；
- 状态栏（`showStatusBar` 时）：`StatusBarAlignment.Right`，图标/文案区分自动开启与暂停，点击 = toggle（现 `refreshStatus` 行为）；
- 输出通道「DSH 自动添加」：移植现有日志行（选区事件/去重跳过/防抖调度/竞态守卫/门控跳过/执行结果），带毫秒时间戳。

- [ ] **步骤 4：接线 `src/extension.ts`**

在 `activate()` 内、`addSelectionToChat`（1071 行）与 `activeChatProvider`（1022 行）定义之后追加：

```ts
context.subscriptions.push(
  registerAutoSelection({
    context,
    getActiveChatProvider: activeChatProvider,
    insertSelectionToChat: addSelectionToChat,
  }),
);
```

顶部加 `import { registerAutoSelection } from './autoSelection';`。`addSelectionToChat` 与官方命令注册（1141 行）**不改**。

- [ ] **步骤 5：合并 `package.json` contributes**

- `contributes.commands` 追加两条（标题/category 见全局约束）；
- `contributes.keybindings` 追加 `ctrl+alt+d` / `cmd+alt+d`，when 见全局约束；
- `contributes.configuration.properties` 追加 `dshAutoSelection.*` 五项（`markdownDescription` 沿用现 0.7.0 文案，其中 `requirePanelOpen` 描述去掉"依赖官方扩展的可见性查询补丁"一句，改为"直接判定面板可见性"；**不加 `patchBridge`**）；
- `activationEvents` 不动（官方已含 `onStartupFinished`）；version 留待任务 4。

- [ ] **步骤 6：运行测试验证通过**

运行：`npm test`
预期：新测试全 PASS；479 基线无回归（`test/extension.test.ts` 等不受影响——未改官方行为路径）。

- [ ] **步骤 7：Commit**

```bash
git add src/autoSelection.ts src/extension.ts package.json test/autoSelection.test.ts
git commit -m "feat: native auto-selection (selection listener, gate, dedupe, statusbar)"
```

---

### 任务 4：版本、README 与打包

**文件：**
- 修改：`package.json`（version `0.8.0`；publisher `local`；name 保持 `dsh-auto-selection`；displayName「DSH 选中自动添加」；description 注明含官方面板全部功能 + fork 声明）
- 修改：`README.md` / `README.zh.md`（合并官方内容 + 自动添加章节 + fork 声明）
- 修改：`..\dsh-auto-selection\handover.md`（补丁章节标注作废，新增 fork 维护章节）
- 创建：`dsh-auto-selection\dsh-auto-selection-0.8.0.vsix`（构建产物拷贝）

- [ ] **步骤 1：package.json 身份与版本**

按全局约束改字段。注意：`main`/`uninstall`/`l10n`/`icon`/`engines`/`extensionKind`/`categories` 全部保留官方值；`repository` 保留官方 URL，另在 `package.json` 不体现 fork（fork 声明写 README）。桥接包 `bridge-client\package.json` 的 version **保持 0.5.4**（全局约束）。

- [ ] **步骤 2：README 合并**

官方中英 README 全文保留，追加「选中自动添加」章节（内容取自现 `dsh-auto-selection\README.md`：使用方式/替换模式规则/FAQ，删去已失效的补丁相关 FAQ）+ 顶部 fork 声明（基于 Fengze233/dsh-vscode 0.5.4，MIT © 2026 Fengze233；改动清单：新增 src/autoSelection.ts、桥接替换模式原生移植、dshAutoSelection.* 设置；上游功能未改动）。中英同步。

- [ ] **步骤 3：构建 vsix 并验证**

运行：`npm run compile`，然后 `npx vsce package --no-dependencies -o dsh-auto-selection-0.8.0.vsix`
预期：vsix 生成。vsce 若因 publisher/仓库校验报错：按报错调整（不得改回官方 publisher——扩展 ID 必须是 `local.dsh-auto-selection`）；vsce 不可用时按 handover §8.3 手工 zip 打包（extension.vsixmanifest 改 Version/Id/Publisher + `[Content_Types].xml` + `extension/` 目录）。
产物拷贝到 `dsh-auto-selection\dsh-auto-selection-0.8.0.vsix`。
验证：`node --check out\extension.js` 通过；vsix 内 `extension\out\bridge-client\lib\client.js` 含 `[dsh-auto-sel:v5]` 且不含 `/*__CORE_INLINE__*/`。

- [ ] **步骤 4：handover.md 更新**

`dsh-auto-selection\handover.md`：§4.3/§5/§8.1 等补丁章节顶部加「⚠ 已作废（0.8.0 起为 fork 原生实现）」标注；新增「fork 维护」章节：构建（npm install/test/compile/package）、上游同步（`git fetch origin && git merge origin/main`，桥接锚点变化时对照 `PATCH_REPLACEMENT` 语义重移植）、回滚（装回 0.7.0.vsix + 重装官方扩展）。

- [ ] **步骤 5：Commit**

```bash
git add package.json README.md README.zh.md
git commit -m "chore: release 0.8.0 (identity, docs, fork attribution)"
```

---

### 任务 5：迁移与验证（需要用户参与）

**文件：** 无代码修改；产出验证记录（写入 handover「fork 维护」章节或交接消息）。

**前置事实**（已确认）：官方卸载钩子 `runUninstallHook` 清理所有 profile 的桥接包 + npm 全局 node_modules 残留（`src/uninstall.ts`）；整合版安装器 `isBridgeUsable`（`src/bridge/installer.ts:439`）按「版本一致 **且** client.js/index.js 字节一致」判定，不满足即重装——**即使卸载钩子没跑、旧 v5 补丁桥接残留，整合版激活时也会按字节比对自动重装覆盖**，迁移自愈。

- [ ] **步骤 1：卸载官方扩展**

运行：`& "E:\Program Files (x86)\vscode\bin\code.cmd" --uninstall-extension fengze233.dsh-vscode-panel`
验证：`E:\Program Files (x86)\vscode\data\extensions\` 下 `fengze233.dsh-vscode-panel-0.5.4` 目录消失；登记表 `extensions.json` 无该条目。
（CLI 卸载是否触发 uninstall 钩子不确定——无妨，前置事实保证自愈。）

- [ ] **步骤 2：安装整合版**

运行：`& "E:\Program Files (x86)\vscode\bin\code.cmd" --install-extension "d:\ProgramData\workspace\程序分析\dsh-auto-selection\dsh-auto-selection-0.8.0.vsix" --force`
验证：登记表指向 `local.dsh-auto-selection-0.8.0`（替代 0.7.0）。

- [ ] **步骤 3：重载窗口（用户操作）**

请用户重载 VS Code 窗口。重载后自动化检查：
- profile 桥接自愈：`D:\ProgramData\.dsh\profiles\web\node_modules\dsh-vscode-bridge\lib\client.js` 与 fork `out\bridge-client\lib\client.js` **字节一致**（`Get-FileHash` MD5 相等）；
- 无补丁残留：fork 安装目录 grep 无 `PATCH_MARKER`/`watchFile`/`.dsh-auto-sel.orig` 逻辑；桥接产物含 `[dsh-auto-sel:v5]` 日志标记（设计保留项）；
- 输出面板「DSH 自动添加」有激活日志；DSH 面板正常打开（服务自启）。

- [ ] **步骤 4：手工验证清单（用户执行，逐条记录结果）**

1. 空输入框连选两个片段 → 只剩第二个（替换）；
2. 先打字 → 加片段 → 再选 → 替换旧片段且保留打过的字；
3. 片段+文字混排 → 再选替换最后片段；打字隔开后再选 → 追加；不成对堆积；
4. 面板未开时框选 → 不弹面板、不插入（输出面板有「跳过」日志）；
5. 面板打开时框选 → 正常插入；
6. 官方功能抽查：右键「将所选内容添加到 DSH」、资源管理器右键添加文件/文件夹、面板三形态（侧边栏/次侧边栏/编辑器标签）、桥接文件点击打开；
7. 设置延续：`dshAutoSelection.enabled=false` → 框选不插入（0.7.0 的设置值应继续生效）；状态栏点击暂停/恢复。

任何一条失败：桥接问题看 webview console `[dsh-auto-sel:v5]`（handover §7.1 方法不变）；触发问题看输出面板「DSH 自动添加」。

- [ ] **步骤 5：记录与收尾**

验证结果写入 handover「fork 维护」章节；清理一次性产物（`tools\_dsh-vscode-upstream` 浅克隆、`tools\_upstream-*` 临时文件——经用户确认）。

---

## 自检记录（writing-plans 自检）

1. **规格覆盖度**：设计 §6.1→任务 1；§6.2→任务 3；§6.3→任务 2；§6.4→任务 2 步骤 1；§6.5→任务 4；§6.6→任务 5；§5 建造者决定 1–9 全部落到对应任务（§5.9 无 l10n→任务 3 步骤 5）。无遗漏。
2. **步骤扫描**：纯函数签名与测试断言已钉死；`registerAutoSelection` 命令式部分给行为规格（移植来源行号 + 剥除项）而非逐行代码——算法在现 extension.js 已验证，属"实现者照移植"而非"需要决定"。无"待定"行。
3. **类型一致性**：`DshPanelProvider`（./panel/provider）、`activeChatProvider`（extension.ts:1022，`() => DshPanelProvider | null`）、`addSelectionToChat`（extension.ts:1071，`() => Promise<void>`）——任务 3 接口与上游源码实况一致；`buildBridgeClient` 签名照 `scripts/bridge-build.mjs` 导出。
4. **审查重点**：5 条全部映射到任务 2/3 的具体测试（SC7；isDuplicateSelection/InFlight/shouldSkipAutoInsert/config 钳制）；其中"门控在触发时刻复查"额外写进任务 3 步骤 3 的 fire 序列（测试只钉纯函数，接线行为由步骤 3 规格保证）。
5. **比例**：计划 ~330 行 vs 设计 ~190 行；代码块仅测试断言与接口签名，无函数体抄写。合格。
