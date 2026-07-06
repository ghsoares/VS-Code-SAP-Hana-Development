import * as vscode from 'vscode';

export class SapCahngelistDecorationProvider implements vscode.FileDecorationProvider {
	async provideFileDecoration(uri: vscode.Uri): Promise<vscode.FileDecoration> {
		const contextValue = uri.query.match(/contextValue=([^&]+)/)?.[1] ?? null;
		const decoration: vscode.FileDecoration = {};

		if (contextValue != null) {
			switch (contextValue) {
				case 'changelistNotApproved': {
					decoration.badge = 'A';
					decoration.color = new vscode.ThemeColor('gitDecoration.modifiedResourceForeground');
					decoration.tooltip = "To be Approved";
				} break;
				case 'changelistApproved': {
					decoration.badge = 'R';
					decoration.color = new vscode.ThemeColor('gitDecoration.addedResourceForeground');
					decoration.tooltip = "Approved";
				} break;
				case 'changelist': {
					decoration.tooltip = "Released";
				} break;
			}
		}

		return decoration;
	}

}