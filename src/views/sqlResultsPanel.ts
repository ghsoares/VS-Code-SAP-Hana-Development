import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { CSV_SETTINGS_COMMAND, EXPORT_CSV_COMMAND, renderSqlRun, SHOW_VALUE_COMMAND, type SqlRun } from './sqlResultsHtml';

/** Shows the results of the last execution beside the editor, always in the same panel. */
export class SqlResultsPanel implements vscode.Disposable {
	private panel?: vscode.WebviewPanel;
	private currentRun?: SqlRun;

	/** What the panel is showing. */
	get run(): SqlRun | undefined {
		return this.currentRun;
	}

	show(run: SqlRun): void {
		if (this.panel == null) {
			this.panel = vscode.window.createWebviewPanel(
				'sapHanaStudio.sqlResults',
				'',
				{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
				{
					enableScripts: true,
					enableCommandUris: [SHOW_VALUE_COMMAND, EXPORT_CSV_COMMAND, CSV_SETTINGS_COMMAND],
					enableFindWidget: true,
					localResourceRoots: []
				}
			);
			this.panel.onDidDispose(() => {
				this.panel = undefined;
				this.currentRun = undefined;
			});
		} else {
			this.panel.reveal(undefined, true);
		}
		this.currentRun = run;
		this.panel.title = `SQL: ${run.tenantName}`;
		this.panel.webview.html = renderSqlRun(run, randomBytes(16).toString('hex'));
	}

	dispose(): void {
		this.panel?.dispose();
	}
}
