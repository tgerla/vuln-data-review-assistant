const vscode = require("vscode");
const path = require("path");
const fsp = require("fs/promises");
const { analyze, NEEDS_REVIEW } = require("./parse");

const RECORD_GLOB = "data/**/ANCHORE-*.toml";

class Provider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    this.records = [];
    this.simpleOnly = false;
    this.approved = new Map();
    this.byUri = new Map();
    this.groupVersions = new Map();
    this.scanning = false;
  }

  // Full scan: throttled reads with a cheap substring prefilter.
  async refresh(clearApproved = false) {
    if (this.scanning) return;
    this.scanning = true;
    try {
      if (clearApproved) this.approved.clear();
      const uris = await vscode.workspace.findFiles(RECORD_GLOB);
      const found = new Map();
      let next = 0;
      const worker = async () => {
        while (next < uris.length) {
          const uri = uris[next++];
          try {
            const text = await fsp.readFile(uri.fsPath, "utf8");
            if (!text.includes("needs_review")) continue;
            const info = analyze(text);
            if (info) found.set(uri.toString(), { uri, ...info });
          } catch (e) {
            /* unreadable file: skip */
          }
        }
      };
      await Promise.all(Array.from({ length: 16 }, worker));
      for (const [key, rec] of this.approved) if (!found.has(key)) found.set(key, rec);
      this.byUri = found;
      this.rebuild();
    } finally {
      this.scanning = false;
    }
  }

  // Incremental update for one changed file.
  async refreshOne(uri) {
    const key = uri.toString();
    let info = null;
    try {
      info = analyze(await fsp.readFile(uri.fsPath, "utf8"));
    } catch (e) {
      /* deleted */
    }
    const prev = this.byUri.get(key);
    if (info) this.byUri.set(key, { uri, ...info });
    else if (!this.approved.has(key)) this.byUri.delete(key);
    else if (prev) prev.approved = true;
    this.rebuild();
  }

  rebuild() {
    this.records = [...this.byUri.values()];
    this._emitter.fire();
  }

  toggleSimpleOnly() {
    this.simpleOnly = !this.simpleOnly;
    this._emitter.fire();
    return this.simpleOnly;
  }

  markApproved(record) {
    record.approved = true;
    this.approved.set(record.uri.toString(), record);
  }

  // "vendor - product" -> records[]
  grouped(includeFiltered = false) {
    const tree = new Map();
    for (const r of this.records) {
      if (!includeFiltered && this.simpleOnly && !r.simple) continue;
      const groups = new Set();
      for (const { vendor, product } of r.products) {
        const key = `${vendor} - ${product}`;
        if (groups.has(key)) continue;
        groups.add(key);
        if (!tree.has(key)) tree.set(key, []);
        tree.get(key).push(r);
      }
    }
    return tree;
  }

  collapseGroup(name) {
    // A new tree item identity restores its default collapsed state on refresh.
    this.groupVersions.set(name, (this.groupVersions.get(name) || 0) + 1);
  }

  nextRecord(record) {
    const ordered = [];
    const seen = new Set();
    for (const [, records] of [...this.grouped()].sort((a, b) => a[0].localeCompare(b[0]))) {
      for (const r of [...records].sort(recordOrder)) {
        const key = r.uri.toString();
        if (!seen.has(key)) {
          seen.add(key);
          ordered.push(r);
        }
      }
    }
    const current = ordered.findIndex((r) => r.uri.toString() === record.uri.toString());
    return current < 0 ? undefined : ordered.slice(current + 1).find((r) => !r.approved);
  }

  recordNode(uri) {
    const key = uri.toString();
    for (const group of this.getChildren()) {
      const record = group.records.find((r) => r.uri.toString() === key);
      if (record) return { kind: "record", record, groupName: group.name };
    }
  }

  getParent(node) {
    if (node.kind !== "record") return undefined;
    return this.getChildren().find((group) => group.name === node.groupName);
  }

  getTreeItem(node) {
    if (node.kind === "group") {
      const pending = node.records.filter((r) => !r.approved);
      const simple = pending.filter((r) => r.simple).length;
      const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = JSON.stringify(["group", node.name, this.groupVersions.get(node.name) || 0]);
      item.description = `${pending.length} left, ${simple} simple`;
      item.iconPath = new vscode.ThemeIcon("package");
      item.contextValue = simple ? "groupWithSimple" : "group";
      if (!pending.length) {
        item.label = strike(node.name);
        item.iconPath = new vscode.ThemeIcon("check", new vscode.ThemeColor("disabledForeground"));
        item.description = "all done";
      }
      return item;
    }
    const r = node.record;
    const id = path.basename(r.uri.fsPath, ".toml");
    const item = new vscode.TreeItem(id, vscode.TreeItemCollapsibleState.None);
    item.id = JSON.stringify(["record", node.groupName, r.uri.toString()]);
    if (r.approved) {
      item.label = strike(id);
      item.description = strike("reviewed");
      item.iconPath = new vscode.ThemeIcon("check", new vscode.ThemeColor("disabledForeground"));
      item.contextValue = "done";
    } else {
      item.description = r.simple ? "simple: single less_than" : `needs 2nd look: ${r.reason}`;
      item.iconPath = r.simple
        ? new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
        : new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"));
      item.contextValue = "record";
    }
    item.command = {
      command: "vscode.open",
      title: "Open",
      arguments: [r.uri, r.approved ? undefined : { selection: new vscode.Range(r.line, 0, r.line, 0) }],
    };
    return item;
  }

  getChildren(node) {
    if (!node) {
      return [...this.grouped()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, records]) => ({ kind: "group", name, records }));
    }
    if (node.kind === "group") {
      return [...node.records]
        .sort(recordOrder)
        .map((record) => ({ kind: "record", record, groupName: node.name }));
    }
    return [];
  }
}

const recordOrder = (a, b) =>
  Number(!!a.approved) - Number(!!b.approved) ||
  Number(b.simple) - Number(a.simple) ||
  a.uri.fsPath.localeCompare(b.uri.fsPath);

// TreeItem labels have no strikethrough styling, so use combining long stroke overlay.
const strike = (t) => [...t].map((c) => c + "\u0336").join("");

async function removeFlag(uri) {
  const doc = await vscode.workspace.openTextDocument(uri);
  for (let i = 0; i < doc.lineCount; i++) {
    if (NEEDS_REVIEW.test(doc.lineAt(i).text)) {
      const edit = new vscode.WorkspaceEdit();
      edit.delete(uri, doc.lineAt(i).rangeIncludingLineBreak);
      await vscode.workspace.applyEdit(edit);
      await doc.save();
      return true;
    }
  }
  return false;
}

function activate(context) {
  const provider = new Provider();
  const view = vscode.window.createTreeView("vulnDataReview.needsReview", { treeDataProvider: provider });
  let syncPending = false;
  let syncPaused = false;
  let syncTask;
  const syncSelection = () => {
    syncPending = true;
    if (syncPaused || syncTask) return syncTask;
    syncTask = (async () => {
      await Promise.resolve();
      while (syncPending && !syncPaused) {
        syncPending = false;
        const editor = vscode.window.activeTextEditor;
        const node = view.visible && editor && provider.recordNode(editor.document.uri);
        if (node) {
          try {
            await view.reveal(node, { select: true, focus: false });
          } catch (error) {
            console.error("Could not synchronize the review tree selection:", error);
          }
        }
      }
    })().finally(() => {
      syncTask = undefined;
      if (syncPending && !syncPaused) syncSelection();
    });
    return syncTask;
  };
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = "vulnDataReview.needsReview.focus";
  const updateStatus = () => {
    const reviewed = provider.records.filter((r) => r.approved).length;
    const remaining = provider.records.length - reviewed;
    status.text = `$(checklist) ${reviewed} reviewed, ${remaining} remaining`;
    status.tooltip = "Vuln data review progress (reviewed = this session)";
    status.show();
  };
  context.subscriptions.push(
    provider.onDidChangeTreeData(updateStatus),
    provider.onDidChangeTreeData(syncSelection),
    vscode.window.onDidChangeActiveTextEditor(syncSelection),
    view.onDidChangeVisibility(syncSelection)
  );
  updateStatus();
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg("vulnDataReview.refresh", () => provider.refresh(true));
  reg("vulnDataReview.toggleSimpleOnly", () => {
    view.message = provider.toggleSimpleOnly() ? "Showing simple records only" : undefined;
  });
  reg("vulnDataReview.approve", async (node) => {
    if (node && node.record && (await removeFlag(node.record.uri))) {
      const next = provider.nextRecord(node.record);
      syncPaused = true;
      try {
        await syncTask;
        provider.markApproved(node.record);
        const group = provider.grouped(true).get(node.groupName);
        const nextNode = next && provider.recordNode(next.uri);
        if (group && group.every((record) => record.approved) && nextNode && nextNode.groupName !== node.groupName) {
          provider.collapseGroup(node.groupName);
        }
        provider.rebuild();
        if (next) {
          await vscode.commands.executeCommand("vscode.open", next.uri, {
            selection: new vscode.Range(next.line, 0, next.line, 0),
          });
        }
      } finally {
        syncPaused = false;
        syncSelection();
      }
    }
  });
  reg("vulnDataReview.approveSimple", async (node) => {
    if (!node || node.kind !== "group") return;
    const simple = node.records.filter((r) => r.simple && !r.approved);
    if (!simple.length) return vscode.window.showInformationMessage("No simple records in this group.");
    const ok = await vscode.window.showWarningMessage(
      `Remove needs_review from ${simple.length} simple record(s) in ${node.name}?`,
      { modal: true },
      "Remove"
    );
    if (ok !== "Remove") return;
    for (const r of simple) if (await removeFlag(r.uri)) provider.markApproved(r);
    provider.rebuild();
  });
  reg("vulnDataReview.approveCurrent", async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const rec = provider.records.find((r) => r.uri.toString() === ed.document.uri.toString());
    if (await removeFlag(ed.document.uri)) {
      if (rec) provider.markApproved(rec);
      provider.rebuild();
    }
  });

  const watcher = vscode.workspace.createFileSystemWatcher(`**/${RECORD_GLOB}`);
  const pending = new Set();
  let timer;
  const later = (uri) => {
    pending.add(uri.toString());
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const batch = [...pending].map((u) => vscode.Uri.parse(u));
      pending.clear();
      if (batch.length > 50) return provider.refresh();
      for (const u of batch) await provider.refreshOne(u);
    }, 500);
  };
  watcher.onDidChange(later);
  watcher.onDidCreate(later);
  watcher.onDidDelete(later);
  context.subscriptions.push(view, watcher, status);

  provider.refresh();
}

module.exports = { activate, deactivate() {} };
