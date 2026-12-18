// src/autoSelection.ts — 选中自动添加（dsh-auto-selection 原生能力，0.8.0 整合）
//
// 行为从 dsh-auto-selection v0.7.0（补丁架构时代的 extension.js 触发层）忠实移植，
// 剥离全部运行时补丁管理（桥接补丁/探测注入/watchFile——原生化后不再需要）：
// - 面板门控：直接调用官方同模块的 activeChatProvider（extension.ts 注入），
//   不再跨扩展 executeCommand 探测；
// - 插入路径：复用官方 addSelectionToChat 内部实现（同一进程），不再跨扩展调用命令。
import * as vscode from 'vscode';
import type { DshPanelProvider } from './panel/provider';

/** 设置节名（与 package.json contributes.configuration 一致） */
export const AUTO_SELECTION_SECTION = 'dshAutoSelection';

export interface AutoSelectionConfig {
  enabled: boolean;
  delayMs: number;
  dedupeMs: number;
  showStatusBar: boolean;
  requirePanelOpen: boolean;
}

/** 默认值与 package.json 声明一致；delayMs/dedupeMs 钳制区间与 schema 一致 */
export const DEFAULT_AUTO_SELECTION_CONFIG: AutoSelectionConfig = {
  enabled: true,
  delayMs: 700,
  dedupeMs: 3000,
  showStatusBar: true,
  requirePanelOpen: true,
};

function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

/** 纯函数：从原始设置值构建配置（缺省取默认、数值钳制）；非法值（NaN/非数）回退默认 */
export function buildAutoSelectionConfig(raw: Partial<AutoSelectionConfig> | undefined): AutoSelectionConfig {
  const d = DEFAULT_AUTO_SELECTION_CONFIG;
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  return {
    enabled: bool(raw?.enabled, d.enabled),
    delayMs: clampInt(num(raw?.delayMs, d.delayMs), 100, 5000),
    dedupeMs: clampInt(num(raw?.dedupeMs, d.dedupeMs), 0, 60000),
    showStatusBar: bool(raw?.showStatusBar, d.showStatusBar),
    requirePanelOpen: bool(raw?.requirePanelOpen, d.requirePanelOpen),
  };
}

/** 读 VS Code 设置并委托 buildAutoSelectionConfig（每次事件现读，配置改动即时生效） */
export function readAutoSelectionConfig(): AutoSelectionConfig {
  const c = vscode.workspace.getConfiguration(AUTO_SELECTION_SECTION);
  return buildAutoSelectionConfig({
    enabled: c.get<boolean>('enabled'),
    delayMs: c.get<number>('delayMs'),
    dedupeMs: c.get<number>('dedupeMs'),
    showStatusBar: c.get<boolean>('showStatusBar'),
    requirePanelOpen: c.get<boolean>('requirePanelOpen'),
  });
}

/** 一次选区的身份标识（去重用） */
export interface SelectionKey {
  fsPath: string;
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

/** 纯函数：同文件同选区且在去重窗口内 → true（边界 now-at === dedupeMs 视为不重复） */
export function isDuplicateSelection(
  last: (SelectionKey & { at: number }) | null,
  key: SelectionKey,
  now: number,
  dedupeMs: number,
): boolean {
  if (last === null) return false;
  if (last.fsPath !== key.fsPath) return false;
  if (last.startLine !== key.startLine || last.startChar !== key.startChar) return false;
  if (last.endLine !== key.endLine || last.endChar !== key.endChar) return false;
  return now - last.at < dedupeMs;
}

/** 纯函数：自动触发的门控判定 = 要求面板开 且 面板不可见（跳过时不弹面板） */
export function shouldSkipAutoInsert(panelVisible: boolean, requirePanelOpen: boolean): boolean {
  return requirePanelOpen && !panelVisible;
}

/** 纯函数：in-flight 防护——官方桥接的回执等待槽（insertWaiter）是单例，在途时拒绝并发 */
export function createInFlightGuard(): { tryAcquire(): boolean; release(): void } {
  let pending = false;
  return {
    tryAcquire(): boolean {
      if (pending) return false;
      pending = true;
      return true;
    },
    release(): void {
      pending = false;
    },
  };
}

export interface AutoSelectionDeps {
  context: vscode.ExtensionContext;
  /** 与官方 activeChatProvider（extension.ts）同语义：可见面板 provider；null = 无可见面板 */
  getActiveChatProvider: () => DshPanelProvider | null;
  /** 官方 addSelectionToChat 本体：生成 @路径: 起~止 引用并插入（面板未开时打开并插入） */
  insertSelectionToChat: () => Promise<void>;
}

function sameKey(a: SelectionKey, b: SelectionKey): boolean {
  return (
    a.fsPath === b.fsPath &&
    a.startLine === b.startLine &&
    a.startChar === b.startChar &&
    a.endLine === b.endLine &&
    a.endChar === b.endChar
  );
}

function selectionKeyOf(editor: vscode.TextEditor): SelectionKey {
  const { start, end } = editor.selection;
  return {
    fsPath: editor.document.uri.fsPath,
    startLine: start.line,
    startChar: start.character,
    endLine: end.line,
    endChar: end.character,
  };
}

/**
 * 注册「选中自动添加」全部能力：选区监听（防抖/去重/竞态复查/门控/in-flight）、
 * 手动命令（不门控）、暂停开关（状态栏 + context key）、输出通道日志。
 * 返回的 Disposable 由调用方 push 进 context.subscriptions。
 */
export function registerAutoSelection(deps: AutoSelectionDeps): vscode.Disposable {
  const output = vscode.window.createOutputChannel('DSH 自动添加');
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusItem.command = 'dshAutoSelection.toggle';

  const inFlight = createInFlightGuard();
  /** 状态栏临时暂停标记（仅运行时，不写入设置） */
  let paused = false;
  let debounceTimer: NodeJS.Timeout | undefined;
  /** 最近一次插入的选区（去重用） */
  let lastInsert: (SelectionKey & { at: number }) | null = null;

  function log(msg: string): void {
    try {
      output.appendLine(`[${new Date().toISOString().slice(11, 23)}] ${msg}`);
    } catch {
      /* 忽略日志失败 */
    }
  }

  function effectiveEnabled(): boolean {
    return !paused && readAutoSelectionConfig().enabled;
  }

  function refreshStatus(): void {
    const cfg = readAutoSelectionConfig();
    if (!cfg.showStatusBar) {
      statusItem.hide();
      return;
    }
    const on = effectiveEnabled();
    statusItem.text = on ? '$(check) DSH 自动添加' : '$(circle-slash) DSH 自动添加';
    statusItem.tooltip = on
      ? 'DSH：选中代码后将自动把「文件+行号」引用插入对话输入框（点击暂停）'
      : 'DSH：自动添加已暂停或已在设置中关闭（点击尝试恢复）';
    statusItem.show();
  }

  /** 执行插入（官方路径）；in-flight 防护：官方 insertWaiter 单槽，并发会互相干扰 */
  async function runAdd(source: string): Promise<void> {
    if (!inFlight.tryAcquire()) {
      log(`${source}: 已有插入在飞行中，跳过`);
      return;
    }
    log(`${source}: 执行插入`);
    try {
      await deps.insertSelectionToChat();
      log(`${source}: 完成`);
    } catch {
      log(`${source}: 异常（官方命令内部已提示）`);
    } finally {
      inFlight.release();
    }
  }

  function clearDebounce(): void {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  }

  /** 选区变化：去重 + 防抖后安排一次插入（自动触发，受门控约束） */
  function scheduleFromSelection(e: vscode.TextEditorSelectionChangeEvent): void {
    if (!effectiveEnabled()) return;
    const editor = e.textEditor;
    // 官方插入路径只支持已保存到磁盘的文件（scheme === file）
    if (editor.document.uri.scheme !== 'file') return;
    const sel = editor.selection;
    if (sel === undefined || sel.isEmpty) return;

    const cfg = readAutoSelectionConfig();
    const key = selectionKeyOf(editor);
    if (isDuplicateSelection(lastInsert, key, Date.now(), cfg.dedupeMs)) {
      log(`dedupe: 跳过重复选区 行${sel.start.line + 1}-${sel.end.line + 1}`);
      return;
    }

    clearDebounce();
    log(`schedule: ${key.fsPath} 行${sel.start.line + 1}-${sel.end.line + 1}，${cfg.delayMs}ms 后插入`);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void fireInsert(key);
    }, cfg.delayMs);
  }

  /** 防抖到期后真正插入；先做竞态与去重复查，再门控（触发时刻判定，非调度时刻） */
  async function fireInsert(scheduledKey: SelectionKey): Promise<void> {
    if (!effectiveEnabled()) {
      log('fireInsert: 已暂停/关闭');
      return;
    }
    // 竞态防护：触发时焦点可能已离开编辑器，或选区又发生了变化
    const active = vscode.window.activeTextEditor;
    if (active === undefined) {
      log('fireInsert: 无活动编辑器');
      return;
    }
    const sel = active.selection;
    if (sel.isEmpty) {
      log('fireInsert: 选区已折叠');
      return;
    }
    const curKey = selectionKeyOf(active);
    if (active.document.uri.fsPath !== scheduledKey.fsPath) {
      log('fireInsert: 活动编辑器已切换');
      return;
    }
    if (!sameKey(curKey, scheduledKey)) {
      log(
        `fireInsert: 选区已变化 行${scheduledKey.startLine + 1}-${scheduledKey.endLine + 1} -> 行${curKey.startLine + 1}-${curKey.endLine + 1}`,
      );
      return;
    }

    const cfg = readAutoSelectionConfig();
    if (isDuplicateSelection(lastInsert, curKey, Date.now(), cfg.dedupeMs)) return;

    // 门控：面板未开且要求面板开 → 静默跳过（不弹面板）；原生函数同步可得，无探测降级路径
    const panelVisible = deps.getActiveChatProvider() !== null;
    if (shouldSkipAutoInsert(panelVisible, cfg.requirePanelOpen)) {
      log('requirePanelOpen: DSH 面板未打开，跳过自动插入（不弹面板）');
      return;
    }

    log(`fireInsert: 插入选区引用（行${curKey.startLine + 1}-${curKey.endLine + 1}）`);
    lastInsert = { ...curKey, at: Date.now() };
    await runAdd('fireInsert');
  }

  /** 命令面板 / 快捷键入口：立即把当前选区加入 DSH 对话（不门控、不去重） */
  async function addSelectionNow(): Promise<void> {
    log('addSelectionNow: 命令面板/快捷键触发');
    const editor = vscode.window.activeTextEditor;
    // 记录本次选区并取消在途防抖，避免稍后自动触发对同一选区重复插入；
    // 空选区/无编辑器的校验与提示由官方 insertSelectionToChat 内部完成（避免双重提示）
    if (editor !== undefined && !editor.selection.isEmpty) {
      lastInsert = { ...selectionKeyOf(editor), at: Date.now() };
    }
    clearDebounce();
    await runAdd('addSelectionNow');
  }

  /** 状态栏点击：临时暂停/恢复（不修改用户设置） */
  function toggleAuto(): void {
    if (!readAutoSelectionConfig().enabled) {
      void vscode.window.showInformationMessage(
        '「dshAutoSelection.enabled」当前为 false，自动添加已在设置中关闭；请先在设置中开启。',
      );
      return;
    }
    paused = !paused;
    void vscode.commands.executeCommand('setContext', 'dshAutoSelectionPaused', paused);
    refreshStatus();
    void vscode.window.showInformationMessage(
      paused
        ? 'DSH 自动添加已暂停（自动插入与快捷键停用；命令面板命令仍可用）。'
        : 'DSH 自动添加已恢复。',
    );
  }

  log('activated (dsh-auto-selection 原生自动添加, 0.8.0)');
  refreshStatus();

  return vscode.Disposable.from(
    output,
    statusItem,
    vscode.window.onDidChangeTextEditorSelection(scheduleFromSelection),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(AUTO_SELECTION_SECTION)) refreshStatus();
    }),
    vscode.commands.registerCommand('dshAutoSelection.addSelection', addSelectionNow),
    vscode.commands.registerCommand('dshAutoSelection.toggle', toggleAuto),
    // 停用（窗口重载）时清理在途防抖定时器：与 0.7.0 deactivate 保真，
    // 避免残留定时器在扩展停用后触发一次插入
    { dispose: () => clearDebounce() },
  );
}
