import * as vscode from 'vscode';
import { FileNode, PackageNode, type RepositoryNode } from './nodes';
import { TenantTreeProvider } from './tenantTreeProvider';

export class RepositoryTreeProvider extends TenantTreeProvider<PackageNode | FileNode> {
	/** Files which were listed, to find them when they are saved in an editor. */
	private readonly files = new Map<string, FileNode>();

	protected getItem(node: PackageNode | FileNode): vscode.TreeItem {
		const isFile = node instanceof FileNode;
		const item = new vscode.TreeItem(node.name, isFile
			? vscode.TreeItemCollapsibleState.None
			: vscode.TreeItemCollapsibleState.Collapsed);
		item.id = node.uri.toString();
		item.iconPath = isFile ? vscode.ThemeIcon.File : vscode.ThemeIcon.Folder;
		item.tooltip = node.path;
		item.resourceUri = node.uri;
		item.contextValue = 'package';

		if (isFile) {
			item.contextValue = node.isActive ? 'file' : 'file.inactive';
			item.command = { command: 'vscode.open', title: 'Open', arguments: [node.uri] };
			if (!node.isActive) {
				item.tooltip += ' (inactive)';
				// Read by the InactiveDecorationProvider
				item.resourceUri = node.uri.with({ query: 'state=inactive' });
			}
		}
		return item;
	}

	protected async loadChildren(node: RepositoryNode): Promise<(PackageNode | FileNode)[]> {
		if (node instanceof FileNode) return [];

		const entries = await node.tenant.repository.listPackage(node.path);
		return entries.map(entry => {
			if (entry.isDirectory) return new PackageNode(node, entry.name);

			const file = new FileNode(node, entry.name, entry.isActive);
			this.files.set(file.uri.toString(), file);
			return file;
		});
	}

	/** Updates the state of a file, which is only known by listing its package. */
	refreshFile(uri: vscode.Uri): void {
		const file = this.files.get(uri.toString());
		if (file != null) this.refresh(file.parent);
	}
}

/** Highlights the files with changes which were not activated. */
export class InactiveDecorationProvider implements vscode.FileDecorationProvider {
	constructor(private readonly scheme: string) { }

	provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		if (uri.scheme !== this.scheme || uri.query !== 'state=inactive') return undefined;
		return new vscode.FileDecoration('I', 'Inactive', new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
	}
}

