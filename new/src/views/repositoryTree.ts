import * as vscode from 'vscode';
import { FileNode, PackageNode, type RepositoryNode, type TenantNode } from './nodes';
import { TenantTreeProvider } from './tenantTreeProvider';

interface LoadedChildren {
	nodes: (PackageNode | FileNode)[];
	isStale: boolean;
}

/**
 * VS Code asks again for the children of every open package below a refreshed one. To send a
 * single request to the server, refresh() closes these packages and reload() reuses their content.
 */
export class RepositoryTreeProvider extends TenantTreeProvider<PackageNode | FileNode> {
	/** Files which were listed, to find them when they are saved in an editor. */
	private readonly files = new Map<string, FileNode>();
	private children = new WeakMap<TenantNode | PackageNode, LoadedChildren>();

	/** Loads a package again, closing the ones inside of it. Without a node, does it for all the tenants. */
	override refresh(node?: RepositoryNode): void {
		if (node == null) {
			this.children = new WeakMap();
		} else if (!(node instanceof FileNode)) {
			this.children.delete(node);
		}
		super.refresh(node);
	}

	/** Loads a package again after a change directly in it, keeping the ones inside of it as they are. */
	reload(node: TenantNode | PackageNode): void {
		const loaded = this.children.get(node);
		if (loaded != null) loaded.isStale = true;
		super.refresh(node);
	}

	protected getItem(node: PackageNode | FileNode): vscode.TreeItem {
		const isFile = node instanceof FileNode;
		const item = new vscode.TreeItem(node.name, isFile
			? vscode.TreeItemCollapsibleState.None
			: vscode.TreeItemCollapsibleState.Collapsed);
		item.id = isFile ? node.uri.toString() : node.id;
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

		const loaded = this.children.get(node);
		if (loaded != null && !loaded.isStale) return loaded.nodes;

		const openPackages = new Map(loaded?.nodes.filter(child => child instanceof PackageNode).map(child => [child.name, child]));
		const entries = await node.tenant.repository.listPackage(node.path);
		const nodes = entries.map(entry => {
			if (entry.isDirectory) return openPackages.get(entry.name) ?? new PackageNode(node, entry.name);

			const file = new FileNode(node, entry.name, entry.isActive);
			this.files.set(file.uri.toString(), file);
			return file;
		});
		this.children.set(node, { nodes, isStale: false });
		return nodes;
	}

	/** Updates the state of a file, which is only known by listing its package. */
	refreshFile(uri: vscode.Uri): void {
		const file = this.files.get(uri.toString());
		if (file != null) this.reload(file.parent);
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

