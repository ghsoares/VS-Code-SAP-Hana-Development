import * as vscode from 'vscode';
import { LoginStatus, SapTenant } from './sapTenant';

export abstract class SapTreeItem extends vscode.TreeItem {
	constructor(
		public label: string,
		public path: vscode.Uri,
		public collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
		public parent: SapTreeItem = null
	) {
		super(label, collapsibleState);
		this.path = this.path.with({ scheme: 'sapHanaStudio' });
	}

	abstract updateContext(): void;
};

export class SapTenantTreeItem extends SapTreeItem {
	constructor(
		public readonly tenant: SapTenant
	) {
		super(tenant.name, vscode.Uri.from({ scheme: '', 'authority': tenant.name }));
		tenant.events.on('loginStatusChanged', () => this.updateContext());
		this.updateContext();
	}

	updateContext(): void {
		this.iconPath = new vscode.ThemeIcon('database');
		this.tooltip = `${this.tenant.name} Tenant`;

		this.command = null;

		switch (this.tenant.loginStatus) {
			case LoginStatus.LoggedIn: {
				this.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
				this.contextValue = 'tenant';
				this.tooltip += ` (Logged in)`;
			} break;
			case LoginStatus.NotLogged: {
				this.collapsibleState = vscode.TreeItemCollapsibleState.None;
				this.contextValue = 'tenantOff';
				this.tooltip += ` (Need to log in)`;
				this.command = {
					title: "Login",
					command: "sapHanaStudio.login",
					arguments: [ this ]
				};
			} break;
			case LoginStatus.NeedPasswordChange: case LoginStatus.Unavailable: {
				this.collapsibleState = vscode.TreeItemCollapsibleState.None;
				this.contextValue = 'tenantInvalid';
				if (this.tenant.loginStatus == LoginStatus.Unavailable) {
					this.label += ' (Unavailable)';
					this.tooltip += ` (Unavailable)`;
				}
			} break;
		}

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });
	}
};

export abstract class SapTreeProvider<Entry extends SapTreeItem | SapTenantTreeItem> implements vscode.TreeDataProvider<Entry> {
	private _onDidChangeTreeData: vscode.EventEmitter<Entry | undefined | null | void> = new vscode.EventEmitter<Entry | undefined | null | void>();
	readonly onDidChangeTreeData: vscode.Event<Entry | undefined | null | void> = this._onDidChangeTreeData.event;

	private currentTreeItems: Map<string, Entry> = new Map();

	constructor(public readonly tenants: Map<string, SapTenant>) { 
		tenants.forEach((tenant, tenantName) => {
			tenant.events.on('loginStatusChanged', () => {
				const item = this.getTreeItemFromPath(vscode.Uri.from({
					scheme: 'sapHanaStudio',
					authority: tenantName,
					path: '/'
				})) as SapTenantTreeItem;
				if (item != null) {
					this.refresh();
				}
			});
		});
	}

	getTreeItem(element: Entry): vscode.TreeItem {
		this.currentTreeItems.set(element.path.authority + element.path.path, element);
		return element;
	}

	async getChildren(element?: Entry): Promise<Entry[]> {
		if (element == null) {
			// Check all tenant status
			await Promise.all(Array.from(this.tenants.values()).map(async (tenant) => {
				if (tenant.loginStatus === LoginStatus.Unchecked) {
					await tenant.checkLogin().catch(err => {
						vscode.window.showErrorMessage(`Error when checking '${tenant.name}': ${err}`);
						console.error(err);
					});
				}
			}));

			// List all tenants
			return Array.from(this.tenants.values()).map(tenant => {
				return new SapTenantTreeItem(tenant);
			}) as Entry[];
		}
		return [];
	}

	refresh(item: Entry = null): void {
		this._onDidChangeTreeData.fire(item);
	}

	refreshPath(uri: vscode.Uri, parent: boolean = false): void {
		const item = this.getTreeItemFromPath(uri);
		if (item != null) {
			if (parent && !(item instanceof SapTenantTreeItem)) this.refresh(item.parent as Entry);
			else this.refresh(item);
		}
	}

	getTreeItemFromPath(uri: vscode.Uri): Entry {
		return this.currentTreeItems.get(uri.authority + uri.path);
	}
}