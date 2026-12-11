import * as vscode from 'vscode';
import * as cp from 'child_process';
import { HeliosDBClient } from './client';
import { ConnectionTreeProvider } from './views/connections';
import { ExplorerTreeProvider } from './views/explorer';
import { BranchesTreeProvider } from './views/branches';
import { VectorStoresTreeProvider } from './views/vectors';
import { HistoryTreeProvider } from './views/history';
import { QueryResultsPanel } from './panels/results';
import { VectorSearchPanel } from './panels/vectorSearch';
import { NLQueryPanel } from './panels/nlQuery';

let client: HeliosDBClient | undefined;
let statusBarItem: vscode.StatusBarItem;

function extractItemName(arg: unknown, key: 'branch' | 'store' | 'table'): string | undefined {
    if (typeof arg === 'string') return arg;
    if (arg && typeof arg === 'object') {
        const obj = arg as Record<string, any>;
        if (obj[key]?.name) return String(obj[key].name);
        if (typeof obj.label === 'string') return obj.label;
    }
    return undefined;
}

function getStandaloneClient(): HeliosDBClient {
    if (client) return client;
    const cfg = vscode.workspace.getConfiguration('heliosdb');
    return new HeliosDBClient('http://127.0.0.1:8080', {
        proxyUrl: cfg.get<string>('proxyUrl', 'http://127.0.0.1:9093'),
        proxyAdminUrl: cfg.get<string>('proxyAdminUrl', 'http://127.0.0.1:9090'),
        tenantId: cfg.get<string>('tenantId', ''),
        codekbMcpUrl: cfg.get<string>('codekbMcpUrl', 'http://127.0.0.1:8765/mcp')
    });
}

export function activate(context: vscode.ExtensionContext) {
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusBarItem.text = '$(database) HeliosDB: Disconnected';
    statusBarItem.command = 'heliosdb.connect';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    const connectionProvider = new ConnectionTreeProvider(context);
    const explorerProvider = new ExplorerTreeProvider();
    const branchesProvider = new BranchesTreeProvider();
    const vectorsProvider = new VectorStoresTreeProvider();
    const historyProvider = new HistoryTreeProvider();

    vscode.window.registerTreeDataProvider('heliosdb-connections', connectionProvider);
    vscode.window.registerTreeDataProvider('heliosdb-explorer', explorerProvider);
    vscode.window.registerTreeDataProvider('heliosdb-branches', branchesProvider);
    vscode.window.registerTreeDataProvider('heliosdb-vectors', vectorsProvider);
    vscode.window.registerTreeDataProvider('heliosdb-history', historyProvider);

    const commands = [
        vscode.commands.registerCommand('heliosdb.connect', async () => {
            const url = await vscode.window.showInputBox({
                prompt: 'Enter HeliosDB URL',
                placeHolder: 'http://localhost:8080',
                value: 'http://localhost:8080'
            });
            if (!url) return;

            const apiKey = await vscode.window.showInputBox({
                prompt: 'Enter API Key (optional)',
                password: true
            });

            const cfg = vscode.workspace.getConfiguration('heliosdb');
            try {
                client = new HeliosDBClient(url, {
                    apiKey: apiKey || undefined,
                    proxyUrl: cfg.get<string>('proxyUrl', 'http://127.0.0.1:9093'),
                    proxyAdminUrl: cfg.get<string>('proxyAdminUrl', 'http://127.0.0.1:9090'),
                    tenantId: cfg.get<string>('tenantId', ''),
                    codekbMcpUrl: cfg.get<string>('codekbMcpUrl', 'http://127.0.0.1:8765/mcp')
                });
                const defaultBranch = cfg.get<string>('defaultBranch', 'main');
                client.setCurrentBranch(defaultBranch);
                await client.connect();

                statusBarItem.text = `$(database) HeliosDB: ${defaultBranch}`;
                statusBarItem.tooltip = url;
                vscode.commands.executeCommand('setContext', 'heliosdb.connected', true);

                connectionProvider.refresh();
                explorerProvider.setClient(client);
                branchesProvider.setClient(client);
                vectorsProvider.setClient(client);

                vscode.window.showInformationMessage('Connected to HeliosDB');
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to connect: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.disconnect', async () => {
            client = undefined;
            statusBarItem.text = '$(database) HeliosDB: Disconnected';
            vscode.commands.executeCommand('setContext', 'heliosdb.connected', false);
            vscode.window.showInformationMessage('Disconnected from HeliosDB');
        }),

        vscode.commands.registerCommand('heliosdb.executeQuery', async (arg?: unknown) => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }

            let sql = '';
            const tableName = extractItemName(arg, 'table');
            if (typeof arg === 'string') {
                sql = arg;
            } else if (tableName) {
                sql = client.tableSelectSql(tableName);
            } else {
                const editor = vscode.window.activeTextEditor;
                if (!editor) return;
                const selection = editor.selection;
                sql = selection.isEmpty
                    ? editor.document.getText()
                    : editor.document.getText(selection);
            }

            if (!sql.trim()) {
                vscode.window.showWarningMessage('No SQL to execute');
                return;
            }

            try {
                const startTime = Date.now();
                const isSelect = /^\s*(SELECT|WITH|EXPLAIN|SHOW|VALUES|FROM\b)/i.test(sql);
                if (isSelect) {
                    const result = await client.query(sql);
                    const duration = Date.now() - startTime;
                    historyProvider.addQuery(sql, duration);
                    QueryResultsPanel.show(context.extensionUri, result, duration);
                } else {
                    const execRes = await client.execute(sql);
                    const duration = Date.now() - startTime;
                    historyProvider.addQuery(sql, duration);
                    QueryResultsPanel.show(
                        context.extensionUri,
                        {
                            columns: ['statement_type', 'affected_rows'],
                            rows: [{ statement_type: execRes.statementType, affected_rows: execRes.affectedRows }],
                            rowCount: 1
                        },
                        duration
                    );
                    explorerProvider.refresh();
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Query failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.explainQuery', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            const selection = editor.selection;
            const sql = selection.isEmpty
                ? editor.document.getText()
                : editor.document.getText(selection);
            try {
                const result = await client.explain(sql);
                QueryResultsPanel.showExplain(context.extensionUri, result);
            } catch (error) {
                vscode.window.showErrorMessage(`Explain failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.createBranch', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const name = await vscode.window.showInputBox({
                prompt: 'Enter branch name',
                placeHolder: 'feature-branch'
            });
            if (!name) return;
            const fromBranch = await vscode.window.showQuickPick(
                client.listBranches().then(b => b.map(br => br.name)),
                { placeHolder: 'Select source branch' }
            );
            try {
                await client.createBranch(name, fromBranch || 'main');
                branchesProvider.refresh();
                vscode.window.showInformationMessage(`Branch '${name}' created`);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to create branch: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.switchBranch', async (arg?: unknown) => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const branchName = extractItemName(arg, 'branch') || await vscode.window.showQuickPick(
                client.listBranches().then(b => b.map(br => br.name)),
                { placeHolder: 'Select branch to switch to' }
            );
            if (!branchName) return;

            client.setCurrentBranch(branchName);
            statusBarItem.text = `$(database) HeliosDB: ${branchName}`;
            branchesProvider.refresh();
            explorerProvider.refresh();
            vscode.window.showInformationMessage(`Switched to branch '${branchName}'`);
        }),

        vscode.commands.registerCommand('heliosdb.mergeBranch', async (arg?: unknown) => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const sourceBranch = extractItemName(arg, 'branch') || await vscode.window.showQuickPick(
                client.listBranches().then(b => b.map(br => br.name)),
                { placeHolder: 'Select branch to merge' }
            );
            if (!sourceBranch) return;
            const targetBranch = await vscode.window.showQuickPick(
                client.listBranches().then(b => b.map(br => br.name).filter(n => n !== sourceBranch)),
                { placeHolder: 'Select target branch' }
            );
            if (!targetBranch) return;
            try {
                await client.mergeBranch(sourceBranch, targetBranch, 'auto');
                branchesProvider.refresh();
                vscode.window.showInformationMessage(`Merged '${sourceBranch}' into '${targetBranch}'`);
            } catch (error) {
                vscode.window.showErrorMessage(`Merge failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.vectorSearch', async (arg?: unknown) => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const storeName = extractItemName(arg, 'store') || await vscode.window.showQuickPick(
                client.listVectorStores().then(s => s.map(vs => vs.name)),
                { placeHolder: 'Select vector store' }
            );
            if (!storeName) return;
            VectorSearchPanel.show(context.extensionUri, client, storeName);
        }),

        vscode.commands.registerCommand('heliosdb.nlQuery', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            NLQueryPanel.show(context.extensionUri, client);
        }),

        vscode.commands.registerCommand('heliosdb.refreshExplorer', () => {
            explorerProvider.refresh();
            branchesProvider.refresh();
            vectorsProvider.refresh();
        }),

        vscode.commands.registerCommand('heliosdb.exportData', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const table = await vscode.window.showQuickPick(
                client.listTables().then(t => t.map(tb => tb.name)),
                { placeHolder: 'Select table to export' }
            );
            if (!table) return;
            const format = await vscode.window.showQuickPick(['CSV', 'JSON'], {
                placeHolder: 'Select export format'
            });
            if (!format) return;
            const uri = await vscode.window.showSaveDialog({
                filters: { [format]: [format.toLowerCase()] }
            });
            if (!uri) return;
            try {
                const data = await client.exportTable(table, format.toLowerCase());
                await vscode.workspace.fs.writeFile(uri, Buffer.from(data));
                vscode.window.showInformationMessage(`Exported ${table} to ${uri.fsPath}`);
            } catch (error) {
                vscode.window.showErrorMessage(`Export failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.importData', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const uris = await vscode.window.showOpenDialog({
                filters: { 'Data Files': ['csv', 'json'] },
                canSelectMany: false
            });
            if (!uris || uris.length === 0) return;
            const selectedUri = uris[0]!;
            const table = await vscode.window.showInputBox({
                prompt: 'Enter table name',
                placeHolder: 'my_table'
            });
            if (!table) return;
            try {
                const data = await vscode.workspace.fs.readFile(selectedUri);
                const ext = selectedUri.path.split('.').pop() || 'json';
                await client.importData(table, data, ext);
                explorerProvider.refresh();
                vscode.window.showInformationMessage(`Imported data to ${table}`);
            } catch (error) {
                vscode.window.showErrorMessage(`Import failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.showTimeline', async () => {
            if (!client) {
                vscode.window.showWarningMessage('Not connected to HeliosDB');
                return;
            }
            const table = await vscode.window.showQuickPick(
                client.listTables().then(t => t.map(tb => tb.name)),
                { placeHolder: 'Select table to view timeline' }
            );
            if (!table) return;
            const timeline = await client.getTimeline(table);
            const panel = vscode.window.createWebviewPanel(
                'heliosdbTimeline',
                `Timeline: ${table}`,
                vscode.ViewColumn.One,
                { enableScripts: false }
            );
            panel.webview.html = generateTimelineHtml(timeline);
        }),

        vscode.commands.registerCommand('heliosdb.proxyExplainRoute', async () => {
            const editor = vscode.window.activeTextEditor;
            const sql = editor
                ? (editor.selection.isEmpty ? editor.document.getText() : editor.document.getText(editor.selection))
                : await vscode.window.showInputBox({ prompt: 'Enter SQL query for Proxy routing diagnostics' });
            if (!sql || !sql.trim()) return;
            try {
                const c = getStandaloneClient();
                const res = await c.proxyQuery(`EXPLAIN ${sql}`);
                QueryResultsPanel.show(
                    context.extensionUri,
                    { columns: res.columns || ['result'], rows: res.rows || [res], rowCount: res.row_count ?? 1 },
                    res.execution_time_ms || 0
                );
            } catch (error) {
                vscode.window.showErrorMessage(`Proxy routing explain failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.proxyShardStatus', async () => {
            try {
                const c = getStandaloneClient();
                const shards = await c.proxyShards();
                const doc = await vscode.workspace.openTextDocument({
                    content: JSON.stringify(shards, null, 2),
                    language: 'json'
                });
                await vscode.window.showTextDocument(doc);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to load Proxy shards: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.proxyVitals', async () => {
            try {
                const c = getStandaloneClient();
                const vitals = await c.proxyVitals();
                const doc = await vscode.workspace.openTextDocument({
                    content: JSON.stringify(vitals, null, 2),
                    language: 'json'
                });
                await vscode.window.showTextDocument(doc);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to load Proxy vitals: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.codekbAsk', async () => {
            const query = await vscode.window.showInputBox({
                prompt: 'Ask CodeKB-MCP about this codebase',
                placeHolder: 'How are shard slots computed?'
            });
            if (!query) return;
            try {
                const c = getStandaloneClient();
                const card = await c.codekbCall('ask', { question: query });
                const doc = await vscode.workspace.openTextDocument({
                    content: JSON.stringify(card, null, 2),
                    language: 'json'
                });
                await vscode.window.showTextDocument(doc);
            } catch (error) {
                vscode.window.showErrorMessage(`CodeKB query failed: ${error}`);
            }
        }),

        vscode.commands.registerCommand('heliosdb.codekbSetupMcp', async () => {
            const cfg = vscode.workspace.getConfiguration('heliosdb');
            const endpoint = cfg.get<string>('codekbMcpUrl', 'http://127.0.0.1:8765/mcp');
            const folder = vscode.workspace.workspaceFolders?.[0];
            if (!folder) {
                vscode.window.showInformationMessage(`Configure CodeKB MCP endpoint in .vscode/mcp.json: ${endpoint}`);
                return;
            }
            const mcpUri = vscode.Uri.joinPath(folder.uri, '.vscode', 'mcp.json');
            const payload = {
                servers: {
                    'heliosdb-codekb': {
                        type: 'http',
                        url: endpoint
                    }
                }
            };
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.vscode'));
            await vscode.workspace.fs.writeFile(mcpUri, Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf-8'));
            vscode.window.showInformationMessage(`Wrote ${mcpUri.fsPath}`);
        })
    ];

    context.subscriptions.push(...commands);

    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((doc) => {
            const cfg = vscode.workspace.getConfiguration('heliosdb');
            if (!cfg.get<boolean>('codekbAutoRefreshOnSave', false)) return;
            const fsPath = doc.uri.fsPath;
            const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
            if (!fsPath || doc.uri.scheme !== 'file' || !folder) return;
            const relPath = vscode.workspace.asRelativePath(doc.uri, false);
            cp.execFile(
                'heliosdb-codekb-mcp',
                ['ingest', '--source', folder.uri.fsPath, '--only-paths', relPath],
                () => {
                    // Best-effort incremental refresh
                }
            );
        })
    );

    const completionProvider = vscode.languages.registerCompletionItemProvider(
        ['sql', 'heliosdb-sql'],
        {
            async provideCompletionItems() {
                if (!client) return [];
                const items: vscode.CompletionItem[] = [];
                try {
                    const tables = await client.listTables();
                    for (const table of tables) {
                        const item = new vscode.CompletionItem(table.name, vscode.CompletionItemKind.Class);
                        item.detail = 'Table';
                        items.push(item);
                    }
                } catch {
                    // Ignore
                }
                const keywords = [
                    'USE BRANCH', 'CREATE DATABASE BRANCH', 'MERGE BRANCH', 'DROP BRANCH',
                    'AS OF TIMESTAMP', 'AS OF VERSION', '|>', 'EXTEND', 'AGGREGATE',
                    'VECTOR_SEARCH', 'COSINE_DISTANCE', 'EUCLIDEAN_DISTANCE', '/*+ helios:read=replica */'
                ];
                for (const keyword of keywords) {
                    const item = new vscode.CompletionItem(keyword, vscode.CompletionItemKind.Keyword);
                    item.detail = 'HeliosDB keyword';
                    items.push(item);
                }
                return items;
            }
        },
        '.'
    );

    context.subscriptions.push(completionProvider);
}

export function deactivate() {
    client = undefined;
}

function escapeTimelineHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function generateTimelineHtml(timeline: any[]): string {
    return `<!DOCTYPE html>
<html>
<head>
    <style>
        body { font-family: var(--vscode-font-family); padding: 20px; }
        .timeline { position: relative; padding-left: 30px; }
        .event { margin-bottom: 16px; padding: 10px; border: 1px solid var(--vscode-widget-border); border-radius: 4px; }
        .event-time { color: var(--vscode-descriptionForeground); font-size: 12px; }
        .event-type { font-weight: bold; }
    </style>
</head>
<body>
    <h2>Branch Timeline</h2>
    <div class="timeline">
        ${timeline.map(event => `
            <div class="event">
                <div class="event-time">${escapeTimelineHtml(String(event.timestamp ?? ''))}</div>
                <div class="event-type">${escapeTimelineHtml(String(event.type ?? ''))}</div>
                <div class="event-details">${escapeTimelineHtml(JSON.stringify(event.details ?? {}))}</div>
            </div>
        `).join('')}
    </div>
</body>
</html>`;
}
