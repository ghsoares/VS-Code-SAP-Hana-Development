import * as vscode from 'vscode';
import * as path from 'path';

export class SapFileItem extends vscode.TreeItem {
	constructor(
		public parent: SapFileItem,
		public label: string,
		public readonly path: string,
		public readonly isTenant: boolean,
		public readonly isFolder: boolean,
		public readonly tenantName: string
	) {
		super(label, isFolder ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);

		this.tooltip = `[${tenantName}] ${path}`;
		this.resourceUri = vscode.Uri.from({
			scheme: 'sapHanaStudio',
			authority: tenantName,
			path,
			// query: Object.entries(metadata).map(e => `${e[0]}=${e[1]}`).join('&')
		});
		if (isTenant) {
			this.iconPath = new vscode.ThemeIcon('database');
		} else if (isFolder) {
			this.iconPath = vscode.ThemeIcon.Folder;
		} else {
			this.iconPath = vscode.ThemeIcon.File;
			this.command = {
				title: "",
				command: "vscode.open",
				arguments: [ this.resourceUri ]
			};
		}
	}
}