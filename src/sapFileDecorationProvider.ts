import * as vscode from 'vscode';

export class SapFileDecorationProvider implements vscode.FileDecorationProvider {
	async provideFileDecoration(uri: vscode.Uri): Promise<vscode.FileDecoration> {
		const contextValue = uri.query.match(/contextValue=([^&]+)/)?.[1] ?? null;
		const tenantName = uri.authority ?? null;
		const decoration: vscode.FileDecoration = {};

		if (contextValue != null) {
			switch (contextValue) {
				case 'fileInactive': {
					decoration.badge = 'I';
					decoration.color = new vscode.ThemeColor('gitDecoration.modifiedResourceForeground');
				} break;
			}
		}
		if (tenantName != null) {
			decoration.tooltip = tenantName;
		}

		return decoration;
	}

}