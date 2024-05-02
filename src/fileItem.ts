import * as vscode from 'vscode';
import * as path from 'path';

export class FileItem extends vscode.TreeItem {
	constructor(
		public readonly label: string,
		public readonly path: string,
		public readonly isTenant: boolean,
		public readonly isFolder: boolean,
		public readonly tenantIdx: number
	) {
		super(label, isFolder ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);

		this.tooltip = label;
		if (isTenant) {
			this.iconPath = new vscode.ThemeIcon('database');
		} else if (isFolder) {
			this.iconPath = vscode.ThemeIcon.Folder;
		} else {
			this.iconPath = vscode.ThemeIcon.File;
			this.resourceUri = vscode.Uri.parse(label);
		}
	}
}