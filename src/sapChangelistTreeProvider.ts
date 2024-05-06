import * as vscode from 'vscode';
import { LoginStatus, SapTenant } from './sapTenant';
import { SapTenantTreeItem } from './sapFileTreeProvider';

export class SapChangelistTreeItem extends vscode.TreeItem {
	constructor(
		public tenant: SapTenantTreeItem,
		public changeId: string,
		public description: string
	) {
		super(`${changeId} ${description}`, vscode.TreeItemCollapsibleState.None);

		this.tooltip = changeId;
		this.iconPath = new vscode.ThemeIcon('pencil');
		this.resourceUri = tenant.path.with({
			query: 'changeId=' + encodeURIComponent(changeId) + '&contextValue=' + this.contextValue
		});
	}
}

export type SapChangelistTreeEntry = SapTenantTreeItem | SapChangelistTreeItem;

export class SapChangelistTreeProvider implements vscode.TreeDataProvider<SapChangelistTreeEntry> {
	private _onDidChangeTreeData: vscode.EventEmitter<SapChangelistTreeEntry | undefined | null | void> = new vscode.EventEmitter<SapChangelistTreeEntry | undefined | null | void>();
  	readonly onDidChangeTreeData: vscode.Event<SapChangelistTreeEntry | undefined | null | void> = this._onDidChangeTreeData.event;

	private currentTreeItems: Map<string, SapChangelistTreeEntry> = new Map();

	constructor(public readonly tenants: Map<string, SapTenant>) { }

	getTreeItem(element: SapChangelistTreeEntry): vscode.TreeItem {
		this.currentTreeItems.set(element.resourceUri.authority + element.resourceUri.path, element);
		return element;
	}

	async getChildren(element?: SapChangelistTreeEntry): Promise<SapChangelistTreeEntry[]> {
		if (element == null) {
			// Check all tenant status
			await Promise.all(Array.from(this.tenants.values()).map(async (tenant, idx) => {
				if (tenant.loginStatus === LoginStatus.Unchecked) {
					await tenant.checkLogin().catch(err => {
						vscode.window.showErrorMessage(`Error when checking '${tenant.name}': ${err}`);
					});
				}
			}));

			// List all tenants
			return Array.from(this.tenants.values()).map(tenant => {
				return new SapTenantTreeItem(tenant.name, tenant.loginStatus);
			});
		} else if (element instanceof SapTenantTreeItem) {
			const tenant = this.tenants.get(element.path.authority);
			if (tenant == null) return [];

			// Changelists
			const changelists = await tenant.getChangelists();

			return changelists.map(changelist => new SapChangelistTreeItem(element, changelist.changeId, changelist.description));
		}
		return [];
	}

	refresh(item: SapChangelistTreeEntry = null): void {
		this._onDidChangeTreeData.fire(item);
	}

	refreshPath(uri: vscode.Uri, parent: boolean = false): void {
		const item = this.getTreeItemFromPath(uri);
		if (item != null) {
			if (parent && !(item instanceof SapTenantTreeItem)) this.refresh(item.tenant);
			else this.refresh(item);
		}
	}

	getTreeItemFromPath(uri: vscode.Uri): SapChangelistTreeEntry {
		return this.currentTreeItems.get(uri.authority + uri.path);
	}
}