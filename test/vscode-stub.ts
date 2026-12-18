// test/vscode-stub.ts — 测试专用的 vscode 运行时桩
// 测试环境（node --test）没有 VS Code 宿主，被单测间接引用的模块（config.ts、
// panel/provider.ts 等）顶层 `import * as vscode` 需要在本模块作用域内解析。
// 这里只提供最小可用对象：接口形状以"被引用的那几个模块实际读到的成员"为准
// （v0.4.2 撤回 PR #11 后仍需 env/window/commands/Uri，因为 provider 会读它们）。
import type { ConfigurationChangeEvent, WebviewViewProvider } from 'vscode';

export const workspace = {
  getConfiguration: () => ({
    get: () => undefined,
  }),
  onDidChangeConfiguration: (_cb: (event: ConfigurationChangeEvent) => void) => ({ dispose: () => {} }),
  // DiffViewer（会话「本轮改动」卡片的 VS Code diff）在激活时注册虚拟文档提供者
  registerTextDocumentContentProvider: (
    _scheme: string,
    _provider: { provideTextDocumentContent: (uri: unknown) => string },
  ) => ({ dispose: () => {} }),
};

// 选区变化监听器注册表（autoSelection 单测用：测试可直接投递选区事件；dispose 时移除）
export const selectionListeners: ((event: unknown) => void)[] = [];

export const window = {
  showTextDocument: async () => undefined,
  showWarningMessage: async () => undefined,
  showInformationMessage: async () => undefined,
  createOutputChannel: (_name: string) => ({ appendLine: (_line: string) => {}, dispose: () => {} }),
  createStatusBarItem: (_alignment: number, _priority: number) => ({ show: () => {}, hide: () => {}, dispose: () => {} }),
  registerWebviewViewProvider: (_id: string, _provider: WebviewViewProvider) => ({ dispose: () => {} }),
  // 编辑区标签页：扩展激活时注册序列化器（重载窗口后恢复面板）
  registerWebviewPanelSerializer: (_id: string, _serializer: unknown) => ({ dispose: () => {} }),
  // 选区变化监听（autoSelection 用）：记录回调供测试投递，dispose 时移除
  onDidChangeTextEditorSelection: (cb: (event: unknown) => void) => {
    selectionListeners.push(cb);
    return {
      dispose: () => {
        const i = selectionListeners.indexOf(cb);
        if (i >= 0) selectionListeners.splice(i, 1);
      },
    };
  },
  // 活动编辑器（autoSelection 单测可写；默认无）
  activeTextEditor: undefined as unknown,
};

export const env = {
  language: 'en',
  // 远程分类（classifyRemote）读它：undefined 视为本地窗口
  remoteName: undefined,
  openExternal: async () => true,
  clipboard: {
    writeText: async () => undefined,
    readText: async () => '',
  },
};

export const commands = {
  executeCommand: async () => undefined,
  registerCommand: (_id: string, _callback: (...args: unknown[]) => unknown) => ({ dispose: () => {} }),
};

export const StatusBarAlignment = { Right: 2 };

// Disposable.from（autoSelection 用它聚合返回值；形状以实际读到的成员为准）
export const Disposable = {
  from: (...items: { dispose(): void }[]) => ({
    dispose: () => {
      for (const item of items) item.dispose();
    },
  }),
};

export const version = 'test';
export class ThemeColor {
  constructor(public id: string) {}
}

export const Uri = {
  file: (p: string) => ({ fsPath: p }),
  parse: (s: string) => ({ toString: () => s }),
  // DiffViewer 用 Uri.from 构造 `dsh-diff:` 虚拟文档
  from: (parts: { scheme: string; path: string }) => ({
    scheme: parts.scheme,
    path: parts.path,
    toString: () => `${parts.scheme}:${parts.path}`,
  }),
};

export default { workspace, window, env, commands, Uri, Disposable };
