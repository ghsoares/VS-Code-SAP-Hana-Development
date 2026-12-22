import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { renderSqlRun, type SqlRun } from './sqlResultsHtml';

/** Shows the results of the last execution beside the editor, always in the same panel. */
export class SqlResultsPanel implements vscode.Disposable {
	private panel?: vscode.WebviewPanel;

	show(run: SqlRun): void {
		if (this.panel == null) {
			this.panel = vscode.window.createWebviewPanel(
				'sapHanaStudio.sqlResults',
				'',
				{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
				{ enableScripts: false, enableFindWidget: true, localResourceRoots: [] }
			);
			this.panel.onDidDispose(() => { this.panel = undefined; });
		} else {
			this.panel.reveal(undefined, true);
		}
		this.panel.title = `SQL: ${run.tenantName}`;
		this.panel.webview.html = renderSqlRun(run, randomBytes(16).toString('hex'));
	}

	dispose(): void {
		this.panel?.dispose();
	}
}
