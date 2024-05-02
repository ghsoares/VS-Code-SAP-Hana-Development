import * as vscode from 'vscode';
import * as path from 'path';

export class SapFileItem extends vscode.TreeItem {
	constructor(
		public label: string,
		public readonly path: string,
		public readonly isTenant: boolean,
		public readonly isFolder: boolean,
		public readonly tenantName: string
	) {
		super(label, isFolder ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);

		this.tooltip = `${tenantName}${path}`;
		if (isTenant) {
			this.iconPath = new vscode.ThemeIcon('database');
		} else if (isFolder) {
			this.iconPath = vscode.ThemeIcon.Folder;
			this.resourceUri = vscode.Uri.parse(label);
		} else {
			const uri = vscode.Uri.parse(`sapHanaStudio://${tenantName}${path}`);

			this.iconPath = vscode.ThemeIcon.File;
			this.resourceUri = vscode.Uri.parse(label);
			this.command = {
				title: "",
				command: "vscode.open",
				arguments: [ uri ]
			};
		}
	}
}