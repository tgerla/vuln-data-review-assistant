const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { pathToFileURL } = require("node:url");

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return { dispose() {} };
    };
  }
  fire(value) {
    for (const listener of this.listeners) listener(value);
  }
}

const recordText = (vendor, simple = true) => `needs_review = true
[[vuln.providers.nvd.products.override.cpe]]
vendor = "${vendor}"
product = "widget"
[[vuln.providers.nvd.products.override.cpe.affected]]
[vuln.providers.nvd.products.override.cpe.affected.version]
${simple ? 'less_than = "1.0"' : 'equals = "1.0"'}
`;

async function waitFor(condition) {
  const end = Date.now() + 2000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error("Timed out waiting for extension");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("tree follows the active record and next record after approval", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vuln-review-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const uris = ["a", "b", "c", "d", "e"].map((name) => {
    const fsPath = path.join(dir, `ANCHORE-${name}.toml`);
    return { fsPath, toString: () => pathToFileURL(fsPath).toString() };
  });
  await Promise.all(uris.map((uri, i) => fs.writeFile(
    uri.fsPath,
    recordText(i === 2 || i === 4 ? "z" : "a", i !== 2 && i !== 3) +
      (i === 0 ? '[[vuln.providers.nvd.products.override.cpe]]\nvendor = "a"\nproduct = "widget"\n' : "")
  )));

  const editorChanged = new EventEmitter();
  const visibilityChanged = new EventEmitter();
  const commands = new Map();
  const reveals = [];
  const expanded = new Set();
  let provider;
  let revealGate;
  const view = {
    visible: false,
    onDidChangeVisibility: visibilityChanged.event,
    async reveal(node, options) {
      const parent = provider.getParent(node);
      assert.ok(parent);
      const child = provider.getChildren(parent).find((item) => item.record.uri.toString() === node.record.uri.toString());
      assert.equal(provider.getTreeItem(node).id, provider.getTreeItem(child).id);
      if (revealGate) await revealGate;
      expanded.add(provider.getTreeItem(parent).id);
      reveals.push({ node, options });
    },
    dispose() {},
  };
  let document;
  const vscode = {
    EventEmitter,
    TreeItem: class { constructor(label) { this.label = label; } },
    TreeItemCollapsibleState: { Collapsed: 1, None: 0 },
    ThemeIcon: class {},
    ThemeColor: class {},
    Range: class {},
    WorkspaceEdit: class { delete(uri, range) { this.range = range; } },
    StatusBarAlignment: { Left: 1 },
    window: {
      activeTextEditor: { document: { uri: uris[0] } },
      createTreeView(id, options) {
        provider = options.treeDataProvider;
        provider.onDidChangeTreeData(() => {
          const ids = new Set(provider.getChildren().map((group) => provider.getTreeItem(group).id));
          for (const id of expanded) if (!ids.has(id)) expanded.delete(id);
        });
        return view;
      },
      createStatusBarItem() { return { show() {}, dispose() {} }; },
      onDidChangeActiveTextEditor: editorChanged.event,
    },
    workspace: {
      async findFiles() { return uris; },
      async openTextDocument(uri) {
        const lines = (await fs.readFile(uri.fsPath, "utf8")).split("\n");
        document = {
          uri,
          lineCount: lines.length,
          lineAt(i) { return { text: lines[i], rangeIncludingLineBreak: i }; },
          async save() { await fs.writeFile(uri.fsPath, lines.join("\n")); },
          lines,
        };
        return document;
      },
      async applyEdit(edit) { document.lines.splice(edit.range, 1); return true; },
      createFileSystemWatcher() {
        return { onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} };
      },
    },
    commands: {
      registerCommand(id, fn) { commands.set(id, fn); return { dispose() {} }; },
      async executeCommand(id, uri) {
        assert.equal(id, "vscode.open");
        vscode.window.activeTextEditor = { document: { uri } };
        editorChanged.fire(vscode.window.activeTextEditor);
      },
    },
  };
  const originalLoad = Module._load;
  try {
    Module._load = function (request, ...args) {
      return request === "vscode" ? vscode : originalLoad.call(this, request, ...args);
    };
    require("../src/extension").activate({ subscriptions: [] });
  } finally {
    Module._load = originalLoad;
  }

  await waitFor(() => provider.records.length === 5);
  assert.equal(provider.getChildren(provider.getChildren()[0]).length, 3);
  assert.equal(reveals.length, 0);
  view.visible = true;
  visibilityChanged.fire({ visible: true });
  await waitFor(() => reveals.length === 1);
  assert.equal(reveals.at(-1).node.record.uri, uris[0]);
  assert.deepEqual(reveals.at(-1).options, { select: true, focus: false });

  vscode.window.activeTextEditor = { document: { uri: uris[2] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  await waitFor(() => reveals.at(-1).node.record.uri === uris[2]);
  assert.equal(reveals.at(-1).node.groupName, "z - widget");

  let releaseReveal;
  revealGate = new Promise((resolve) => { releaseReveal = resolve; });
  vscode.window.activeTextEditor = { document: { uri: uris[0] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  vscode.window.activeTextEditor = { document: { uri: uris[1] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  revealGate = undefined;
  releaseReveal();
  await waitFor(() => reveals.at(-1).node.record.uri === uris[1]);

  vscode.window.activeTextEditor = { document: { uri: uris[2] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  await waitFor(() => reveals.at(-1).node.record.uri === uris[2]);
  await commands.get("vulnDataReview.toggleSimpleOnly")();
  const count = reveals.length;
  editorChanged.fire(vscode.window.activeTextEditor);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reveals.length, count);

  vscode.window.activeTextEditor = { document: { uri: uris[0] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  await waitFor(() => reveals.at(-1).node.record.uri === uris[0]);
  await commands.get("vulnDataReview.approve")(provider.recordNode(uris[0]));
  await waitFor(() => reveals.at(-1).node.record.uri === uris[1]);
  assert.equal(vscode.window.activeTextEditor.document.uri, uris[1]);
  assert.equal((await fs.readFile(uris[0].fsPath, "utf8")).includes("needs_review"), false);

  const groupId = () => provider.getTreeItem(provider.getChildren().find((group) => group.name === "a - widget")).id;
  const originalId = groupId();
  assert.ok(expanded.has(originalId));
  await commands.get("vulnDataReview.approve")(provider.recordNode(uris[1]));
  await waitFor(() => reveals.at(-1).node.record.uri === uris[4]);
  assert.equal(groupId(), originalId);
  assert.ok(expanded.has(originalId), "a hidden pending record keeps the group open");

  await commands.get("vulnDataReview.toggleSimpleOnly")();
  let releaseLastReveal;
  revealGate = new Promise((resolve) => { releaseLastReveal = resolve; });
  vscode.window.activeTextEditor = { document: { uri: uris[3] } };
  editorChanged.fire(vscode.window.activeTextEditor);
  await new Promise((resolve) => setImmediate(resolve));
  const approval = commands.get("vulnDataReview.approve")(provider.recordNode(uris[3]));
  await waitFor(async () => !(await fs.readFile(uris[3].fsPath, "utf8")).includes("needs_review"));
  revealGate = undefined;
  releaseLastReveal();
  await approval;
  await waitFor(() => reveals.at(-1).node.record.uri === uris[4]);
  assert.notEqual(groupId(), originalId);
  assert.equal(expanded.has(groupId()), false);
  assert.ok(expanded.has(provider.getTreeItem(provider.getParent(provider.recordNode(uris[4]))).id));

  const lastGroup = () => provider.getTreeItem(provider.getChildren().find((group) => group.name === "z - widget")).id;
  const lastGroupId = lastGroup();
  await commands.get("vulnDataReview.approve")(provider.recordNode(uris[4]));
  await waitFor(() => reveals.at(-1).node.record.uri === uris[2]);
  assert.equal(lastGroup(), lastGroupId);
  await commands.get("vulnDataReview.approve")(provider.recordNode(uris[2]));
  await waitFor(() => reveals.at(-1).node.record.uri === uris[2]);
  assert.equal(lastGroup(), lastGroupId, "the last group stays open when there is no next record");
});
