// test/autoSelection.test.ts — 自动选择纯逻辑单测（去重/门控/配置钳制/in-flight）
//
// 只测 src/autoSelection.ts 的纯函数部分；命令式接线（选区监听/状态栏/命令注册）
// 依赖 VS Code 宿主，由任务 5 的迁移验证覆盖（计划 §7）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_SELECTION_CONFIG,
  buildAutoSelectionConfig,
  isDuplicateSelection,
  shouldSkipAutoInsert,
  createInFlightGuard,
  registerAutoSelection,
} from '../src/autoSelection';
import type { SelectionKey } from '../src/autoSelection';
import * as stub from './vscode-stub';

test('isDuplicateSelection: 窗口内同选区 → true；超窗/异选区/无记录 → false', () => {
  const key: SelectionKey = { fsPath: 'a.ts', startLine: 1, startChar: 0, endLine: 2, endChar: 5 };
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, key, 2000, 3000), true);
  // 边界：now - at === dedupeMs 视为不重复（与现 0.7.0 的 `<` 比较一致）
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, key, 4000, 3000), false);
  assert.equal(isDuplicateSelection({ ...key, at: 1000 }, { ...key, startLine: 9 }, 2000, 3000), false);
  assert.equal(isDuplicateSelection(null, key, 1000, 3000), false);
});

test('shouldSkipAutoInsert: 门控真值表', () => {
  assert.equal(shouldSkipAutoInsert(false, true), true); // 面板未开 + 要求开 → 跳过（不弹面板）
  assert.equal(shouldSkipAutoInsert(true, true), false); // 面板可见 → 继续
  assert.equal(shouldSkipAutoInsert(false, false), false); // 不要求面板开 → 官方行为（开面板并插入）
  assert.equal(shouldSkipAutoInsert(true, false), false);
});

test('buildAutoSelectionConfig: 缺省与钳制', () => {
  assert.deepEqual(buildAutoSelectionConfig(undefined), DEFAULT_AUTO_SELECTION_CONFIG);
  assert.equal(buildAutoSelectionConfig({ delayMs: 10 }).delayMs, 100); // 下限钳制
  assert.equal(buildAutoSelectionConfig({ delayMs: 99999 }).delayMs, 5000); // 上限钳制
  assert.equal(buildAutoSelectionConfig({ dedupeMs: -5 }).dedupeMs, 0);
  assert.equal(buildAutoSelectionConfig({ dedupeMs: 999999 }).dedupeMs, 60000);
});

test('createInFlightGuard: 在途时第二次 acquire 失败', () => {
  const g = createInFlightGuard();
  assert.equal(g.tryAcquire(), true);
  assert.equal(g.tryAcquire(), false); // 官方 insertWaiter 单槽，在途不得并发
  g.release();
  assert.equal(g.tryAcquire(), true);
});

// ---- registerAutoSelection 接线（mock 定时器 + stub 选区事件投递）----

/** 假编辑器：file scheme + 非空选区（scheduleFromSelection/fireInsert 的最小形状） */
function fakeEditor(): unknown {
  return {
    document: { uri: { scheme: 'file', fsPath: 'C:\\t\\a.ts' } },
    selection: { isEmpty: false, start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
  };
}

function setStubEditor(editor: unknown): void {
  (stub.window as { activeTextEditor?: unknown }).activeTextEditor = editor;
}

function emitSelection(editor: unknown): void {
  for (const cb of [...stub.selectionListeners]) cb({ textEditor: editor });
}

test('自动触发对照：选区事件 + 防抖到期后插入被调用一次', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const disposable = registerAutoSelection({
    context: {} as never,
    getActiveChatProvider: () => ({}) as never, // 面板可见 → 门控通过
    insertSelectionToChat: async () => {
      calls++;
    },
  });
  const editor = fakeEditor();
  try {
    setStubEditor(editor);
    emitSelection(editor);
    t.mock.timers.tick(800); // delayMs 默认 700
    assert.equal(calls, 1);
  } finally {
    disposable.dispose();
    setStubEditor(undefined);
  }
});

test('dispose 清理在途防抖定时器（0.7.0 deactivate 保真）', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const disposable = registerAutoSelection({
    context: {} as never,
    getActiveChatProvider: () => ({}) as never,
    insertSelectionToChat: async () => {
      calls++;
    },
  });
  const editor = fakeEditor();
  try {
    setStubEditor(editor);
    emitSelection(editor);
    disposable.dispose(); // 防抖在途时停用扩展（窗口重载）
    t.mock.timers.tick(800); // 到期时刻已过
    assert.equal(calls, 0); // 定时器应已被清理，不得在停用后触发插入
  } finally {
    disposable.dispose();
    setStubEditor(undefined);
  }
});
