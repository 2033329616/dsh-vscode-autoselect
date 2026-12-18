// test/bridge/replacement.test.ts — 桥接替换模式状态机测试（v5 语义原生化）
//
// harness 移植自 dsh-auto-selection/tools/test-replacement-state-machine.js（v0.2–v0.7 补丁时代）。
// 与旧 harness 的关键差异：旧版用 new Function 直接调用补丁片段；本版用 node:vm 驱动
// **真实构建产物**（buildBridgeClient 内联 client.js + core.js）——与 client-build.test.ts
// 同一哲学：「生产运行的逻辑 = 单测验证的逻辑」。
//
// mock 复现真实世界已观测的行为（来源：v4 webview 日志 + app.asar 逆向，见 handover §4.1）：
// - 桥接插入的 @ 引用不会变成 chip（el.querySelectorAll 恒空）；
// - execCommand insertText：折叠选区（追加）立即生效；非折叠选区只有在 selectionchange
//   已让 Lexical 同步后才生效，否则被回滚（no-op，ack 仍为 true）；
// - 程序化 addRange 后，selectionchange→Lexical 同步是异步的（mock 时钟 +0ms 投递）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildBridgeClient } from '../../scripts/bridge-build.mjs';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

// ---- 手动时钟（旧 harness makeClock 原样移植；补 clearTimeout）----
function makeClock() {
  let now = 1_000_000;
  let timers: { id: number; fn: () => void; due: number }[] = [];
  let id = 1;
  return {
    now: () => now,
    setTimeout(fn: () => void, ms?: number): number {
      const t = { id: id++, fn, due: now + (ms || 0) };
      timers.push(t);
      return t.id;
    },
    clearTimeout(id2: number): void {
      timers = timers.filter((t) => t.id !== id2);
    },
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        timers.sort((a, b) => a.due - b.due || a.id - b.id);
        const t = timers.find((x) => x.due <= target);
        if (!t) break;
        timers = timers.filter((x) => x !== t);
        now = t.due;
        t.fn();
      }
      now = target;
    },
  };
}

interface EnvOpts {
  textarea?: boolean;
  initial?: string;
}

// ---- mock 环境（旧 harness makeEnv 移植 + vm 驱动所需扩展）----
function makeEnv(opts: EnvOpts = {}) {
  const clock = makeClock();
  const logs: string[] = [];
  const consoleMock = {
    info: (m: unknown) => void logs.push(String(m)),
    warn: (m: unknown) => void logs.push(String(m)),
    log: (m: unknown) => void logs.push(String(m)),
    error: (m: unknown) => void logs.push(String(m)),
  };
  const content = { v: opts.initial ?? '' };
  const stats = { rollback: 0, apply: 0 };

  const el: Record<string, unknown> & {
    isContentEditable: boolean;
    value?: string;
    selectionStart?: number;
    selectionEnd?: number;
    childNodes: unknown[];
    focus(): void;
    setSelectionRange(s: number, e: number): void;
  } = {
    tagName: opts.textarea ? 'textarea' : 'div',
    isContentEditable: opts.textarea !== true,
    isConnected: true,
    childNodes: [{ mock: 'p' }],
    querySelectorAll: () => [], // 实测：桥接插入的引用不是 chip
    contains: () => true,
    focus() {},
    getBoundingClientRect: () => ({ height: 42 }),
    dispatchEvent: () => true,
    setSelectionRange(s: number, e: number) {
      el.selectionStart = s;
      el.selectionEnd = e;
    },
  };
  Object.defineProperty(el, 'textContent', {
    get: () => content.v,
    set: (v: string) => void (content.v = String(v)),
  });
  if (opts.textarea === true) {
    el.value = opts.initial ?? '';
    el.selectionStart = el.value.length;
    el.selectionEnd = el.value.length;
  }

  const sel = {
    rangeCount: 0,
    isCollapsed: true,
    anchorNode: null as unknown,
    focusNode: null as unknown,
    synced: true,
    removeAllRanges() {
      this.rangeCount = 0;
    },
    addRange(r: { collapsed: boolean; startContainer: unknown; endContainer: unknown }) {
      this.rangeCount = 1;
      this.isCollapsed = !!r.collapsed;
      this.anchorNode = r.startContainer;
      this.focusNode = r.endContainer;
      this.synced = false;
      clock.setTimeout(() => {
        this.synced = true;
      }, 0); // selectionchange → Lexical 同步（异步）
    },
  };

  const docListeners: Record<string, ((ev: unknown) => void)[]> = {};
  const winListeners: Record<string, ((ev: unknown) => void)[]> = {};
  const acks: { kind: string; ok?: boolean }[] = [];

  const doc = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (docListeners[type] ||= []).push(fn);
    },
    removeEventListener() {},
    querySelectorAll: () => [el],
    head: { append() {} },
    body: { append() {} },
    baseURI: 'http://127.0.0.1:3080/',
    createRange() {
      return {
        collapsed: false,
        startContainer: null as unknown,
        endContainer: null as unknown,
        selectNodeContents(n: { childNodes: unknown[] }) {
          this.startContainer = n;
          this.endContainer = n;
          this.collapsed = n.childNodes.length === 0;
        },
        // 真实 DOM 语义：collapse() 把范围折叠为一个点（参数只是方向），collapsed 恒为 true
        collapse(toStart: boolean) {
          this.collapsed = true;
          this.startContainer = toStart ? this.startContainer : this.endContainer;
          this.endContainer = this.startContainer;
        },
        setStartBefore(n: unknown) {
          this.startContainer = n;
          this.collapsed = false;
        },
        setEnd(n: unknown) {
          this.endContainer = n;
          this.collapsed = this.startContainer === n;
        },
        toString() {
          return content.v;
        },
      };
    },
    // execCommand mock = Lexical 语义状态机（旧 harness 对 insertTextIntoFocused 的 mock 行为，
    // 移植到真实 insertTextIntoFocused 所依赖的 execCommand 上）
    execCommand(cmd: string, _ui: boolean, value?: string): boolean {
      if (cmd !== 'insertText') return false;
      if (el.isContentEditable) {
        if (sel.rangeCount === 0) return true; // 无选区：no-op
        if (sel.isCollapsed) {
          content.v += String(value ?? '');
          stats.apply++;
          return true; // 光标处追加
        }
        if (!sel.synced) {
          stats.rollback++;
          return true; // Lexical 回滚：ack 仍为 true 但毫无变化
        }
        content.v = String(value ?? '');
        stats.apply++;
        return true; // 替换选区
      }
      return false; // textarea 不走 execCommand（insertTextIntoFocused 走 writeEditableValue 路径）
    },
  };

  const parent = {
    postMessage(msg: { kind: string; ok?: boolean }) {
      acks.push(msg);
    },
  };

  const win: Record<string, unknown> = {
    getSelection: () => sel,
    location: { href: 'http://127.0.0.1:3080/' },
    fetch: async () => {
      throw new Error('fetch 在测试环境不可用（拦截层替换前不得被调用）');
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (winListeners[type] ||= []).push(fn);
    },
    removeEventListener() {},
    parent,
    __ModuleLoader__: {
      load(mod: { id: string; factory: (require: (name: string) => unknown) => void }) {
        win.__factory = mod.factory;
      },
    },
  };

  return { clock, logs, consoleMock, el, sel, win, doc, parent, acks, stats, content, winListeners, docListeners };
}

type Env = ReturnType<typeof makeEnv>;

// ---- 构建产物（每次测试运行构建一次，全部场景共享；每场景用全新 vm context 跑 factory）----
const buildDir = join(tmpdir(), `dsh-replacement-build-${process.pid}`);
let cachedCode: string | null = null;

function builtClientCode(): string {
  if (cachedCode === null) {
    cachedCode = readFileSync(
      buildBridgeClient({
        coreSource: join(process.cwd(), 'bridge-client', 'lib', 'core.js'),
        clientTemplate: join(process.cwd(), 'bridge-client', 'lib', 'client.js'),
        outDir: buildDir,
      }),
      'utf8',
    );
  }
  return cachedCode;
}

after(() => {
  rmSync(buildDir, { recursive: true, force: true });
});

// ---- 在 vm context 中物化 factory（每场景一次 → 闭包状态天然隔离）----
function materialize(env: Env): void {
  const ctx: Record<string, unknown> = {
    window: env.win,
    document: env.doc,
    console: env.consoleMock,
    parent: env.parent,
    setTimeout: env.clock.setTimeout,
    clearTimeout: env.clock.clearTimeout,
    // Date.now 接 mock 时钟；new Date() 保留真实行为（core.js 个别路径可能用到）
    Date: class extends Date {
      static now(): number {
        return env.clock.now();
      }
    },
    navigator: { clipboard: {}, language: 'zh-CN' },
    URL,
    Event: class {
      type = '';
      bubbles = false;
      constructor(t: string, o?: { bubbles?: boolean }) {
        this.type = t;
        this.bubbles = !!o?.bubbles;
      }
    },
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    requestAnimationFrame: (fn: () => void) => env.clock.setTimeout(fn, 16),
  };
  ctx.globalThis = ctx;
  ctx.self = env.win;
  vm.createContext(ctx);
  vm.runInContext(builtClientCode(), ctx); // window.__ModuleLoader__.load 捕获 factory
  const factory = env.win.__factory as ((require: (name: string) => unknown) => void) | undefined;
  if (typeof factory !== 'function') {
    throw new Error('factory 应经 window.__ModuleLoader__.load 注册');
  }
  factory(() => ({})); // require stub：包名/平台种子词一律返回空对象
}

// ---- 场景执行 API ----
function makeApi(env: Env) {
  function type(text: string): void {
    // 用户手动输入：内容变化 + beforeinput/input 事件（捕获阶段监听器按注册序触发）
    env.content.v += text;
    const ev = { target: env.el };
    for (const h of env.docListeners['beforeinput'] || []) h(ev);
    for (const h of env.docListeners['input'] || []) h(ev);
  }
  function insertRaw(mentions: string[]): { kind: string; ok?: boolean } {
    if (env.el.isContentEditable === false) {
      // textarea：光标置于末尾（真实 insertMentions 不为 textarea 设选区）
      env.el.selectionStart = env.el.value?.length ?? 0;
      env.el.selectionEnd = env.el.value?.length ?? 0;
    }
    for (const h of env.winListeners['message'] || []) {
      h({ data: { kind: 'insertMentions', mentions }, source: {}, origin: 'http://127.0.0.1:3080' });
    }
    const ack = env.acks[env.acks.length - 1];
    assert.ok(ack !== undefined && ack.kind === 'insertMentionsAck', '应回执 insertMentionsAck');
    return ack;
  }
  function insert(mentions: string[]): { kind: string; ok?: boolean } {
    const r = insertRaw(mentions);
    env.clock.advance(1000); // 让 phase2（150ms）与 selectionchange（+0ms）落地
    return r;
  }
  function advance(ms: number): void {
    env.clock.advance(ms);
  }
  return { type, insert, insertRaw, advance, env };
}

const A = '@f.sh: 25~26';
const B = '@f.sh: 45~52';

// 每场景：全新 env + 全新 factory 物化
function scenario(fn: (api: ReturnType<typeof makeApi>) => void): void {
  const env = makeEnv();
  materialize(env);
  fn(makeApi(env));
}

// ---- 8 场景（取值逐字来自 tools/test-replacement-state-machine.js）----

test('SC1 空输入框：首次追加、再选替换', () => {
  scenario((api) => {
    api.insert([A]);
    assert.equal(api.env.content.v, '@f.sh: 25~26 ');
    api.insert([B]);
    assert.equal(api.env.content.v, '@f.sh: 45~52 ');
  });
});

test('SC2 非空输入框：追加到已有文字后、再选替换且保留文字', () => {
  scenario((api) => {
    api.type('hi');
    api.insert([A]);
    assert.equal(api.env.content.v, 'hi @f.sh: 25~26 ');
    api.insert([B]);
    assert.equal(api.env.content.v, 'hi @f.sh: 45~52 ');
  });
});

test('SC3 插入后用户手动输入：必须追加，绝不覆盖', () => {
  scenario((api) => {
    api.type('hi');
    api.insert([A]);
    api.type('x');
    api.insert([B]);
    assert.equal(api.env.content.v, 'hi @f.sh: 25~26 x @f.sh: 45~52 ');
  });
});

test('SC4 官方桥接超时重发同一引用：幂等，不堆积', () => {
  scenario((api) => {
    api.insert([A]);
    api.insert([A]);
    assert.equal(api.env.content.v, '@f.sh: 25~26 ');
  });
});

test('SC5 发送后 DSH 静默清空输入框：不复活旧前缀', () => {
  scenario((api) => {
    api.type('hi');
    api.insert([A]);
    api.env.content.v = ''; // 模拟发送后清空（无事件）
    api.insert([B]);
    assert.equal(api.env.content.v, '@f.sh: 45~52 ');
  });
});

test('SC6 prefix 与实际内容脱节（外部改写）：安全落追加，绝不瞎重写', () => {
  // 旧 harness 直接篡改 globalThis 状态造脱节；闭包状态不可达，改为等价的外部改写：
  // 内容被 DSH 重渲染/会话切换等外部因素改掉，不再以记录的 prefix 开头。
  scenario((api) => {
    api.type('hi');
    api.insert([A]);
    api.env.content.v = 'external'; // 外部改写（无事件）→ prefix 'hi ' 脱节
    api.insert([B]);
    assert.equal(api.env.content.v, 'external @f.sh: 45~52 ');
  });
});

test('SC7 阶段2 前选区被 Lexical 重置（漂移）：中止，不误写', () => {
  scenario((api) => {
    api.insert([A]);
    api.insertRaw([B]); // phase1 已设选区（未推进时钟）
    api.env.sel.isCollapsed = true; // 模拟 Lexical 重置选区
    api.advance(1000);
    assert.equal(api.env.content.v, '@f.sh: 25~26 ');
    assert.ok(
      api.env.logs.some((l) => l.includes('drift')),
      `应有 drift 日志，实际: ${JSON.stringify(api.env.logs)}`,
    );
  });
});

test('SC8 textarea（非 Lexical）：替换走 setSelectionRange 整体重写', () => {
  const env = makeEnv({ textarea: true });
  materialize(env);
  const api = makeApi(env);
  api.insert([A]);
  assert.equal(env.el.value, '@f.sh: 25~26 ');
  api.insert([B]);
  assert.equal(env.el.value, '@f.sh: 45~52 ');
});

// ---- 产物冒烟：替换模式日志标记应随构建进入产物 ----
test('构建产物包含替换模式日志标记 [dsh-auto-sel:v5]', () => {
  assert.ok(builtClientCode().includes('[dsh-auto-sel:v5]'), '产物应含 v5 日志标记');
});
