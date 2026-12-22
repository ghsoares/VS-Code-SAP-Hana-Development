import * as vscode from 'vscode';
import { LoggedOutError, LoginStatus, SapTenant } from './sapTenant';

export class SapTenantTreeItem extends vscode.TreeItem {
	public readonly path: vscode.Uri;

	constructor(
		public readonly tenantName: string,
		public loginStatus: LoginStatus
	) {
		super(`${tenantName}`, vscode.TreeItemCollapsibleState.None);
		
		this.iconPath = new vscode.ThemeIcon('database');
		this.path = vscode.Uri.from({
			scheme: 'sapHanaStudio',
			authority: tenantName
		});

		this.updateContext();
	}

	updateContext(): void {
		this.tooltip = `${this.tenantName} Tenant`;

		this.command = null;

		switch (this.loginStatus) {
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
				if (this.loginStatus == LoginStatus.Unavailable) {
					this.label += ' (Unavailable)';
					this.tooltip += ` (Unavailable)`;
				}
			} break;
		}

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });
	}
}

export class SapFolderTreeItem extends vscode.TreeItem { 
	public readonly path: vscode.Uri;

	constructor(
		public parent: SapFileTreeEntry,
		public tenant: SapTenantTreeItem,
		public readonly name: string
	) {
		super(`${name}`, vscode.TreeItemCollapsibleState.Collapsed);

		this.path = parent.path.with({
			path: parent.path.path + '/' + name
		});

		this.tooltip = `${this.path.path}`;
		this.iconPath = vscode.ThemeIcon.Folder;
		this.contextValue = 'package';

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });
	}
}

export class SapFileTreeItem extends vscode.TreeItem {
	public readonly path: vscode.Uri;

	constructor(
		public parent: SapFileTreeEntry,
		public tenant: SapTenantTreeItem,
		public readonly name: string,
		public active: boolean
	) {
		super(`${name}`, vscode.TreeItemCollapsibleState.None);

		this.path = parent.path.with({
			path: parent.path.path + '/' + name
		});
		this.iconPath = vscode.ThemeIcon.File;

		this.updateContext();
	}

	updateContext(): void {
		this.tooltip = `${this.path.path}`;

		if (!this.active) {
			this.tooltip += ' (inactive)';
			this.contextValue = 'fileInactive';
		} else {
			this.contextValue = 'file';
		}

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });

		this.command = {
			title: "",
			command: "vscode.open",
			arguments: [ this.path ]
		};
	}
}

export type SapFileTreeEntry = SapTenantTreeItem | SapFolderTreeItem | SapFileTreeItem;

export class SapFileTreeProvider implements vscode.TreeDataProvider<SapFileTreeEntry> {
	private _onDidChangeTreeData: vscode.EventEmitter<SapFileTreeEntry | undefined | null | void> = new vscode.EventEmitter<SapFileTreeEntry | undefined | null | void>();
  	readonly onDidChangeTreeData: vscode.Event<SapFileTreeEntry | undefined | null | void> = this._onDidChangeTreeData.event;

	private currentTreeItems: Map<string, SapFileTreeEntry> = new Map();

	constructor(public readonly tenants: Map<string, SapTenant>) { }

	getTreeItem(element: SapFileTreeEntry): vscode.TreeItem {
		this.currentTreeItems.set(element.path.authority + element.path.path, element);

		return element;
	}

	async getChildren(element?: SapFileTreeEntry): Promise<SapFileTreeEntry[]> {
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
		} else if (element instanceof SapTenantTreeItem || element instanceof SapFolderTreeItem) {
			const tenant = this.tenants.get(element.path.authority);
			if (tenant == null) return [];

			if (tenant.loginStatus === LoginStatus.Unchecked) {
				await tenant.checkLogin().catch(err => {
					vscode.window.showErrorMessage(`Error when checking '${tenant.name}': ${err}`);
				});
			}

			const tenantTreeItem = element instanceof SapTenantTreeItem ? element : element.tenant;

			if (tenant.loginStatus === LoginStatus.NotLogged) {
				vscode.window.showWarningMessage(`Tenant '${tenant.name}' logged out, please log in`);
				tenantTreeItem.loginStatus = tenant.loginStatus;
				tenantTreeItem.updateContext();
				this.refresh(tenantTreeItem);
				return [];
			}

			const isTenant = element instanceof SapTenantTreeItem;
			
			// List folder children
			const tree: any = (await tenant.request({
				method: 'GET',
				url: isTenant ? '/sap/hana/xs/dt/base/file?depth=1' : `/sap/hana/xs/dt/base/file${element.path.path}?depth=1`
			}).catch(err => {
				if (err instanceof LoggedOutError) {
					tenantTreeItem.loginStatus = tenant.loginStatus;
					tenantTreeItem.updateContext();
					this.refresh(tenantTreeItem);
				}
				return { data: { 'Children': [] } }
			})).data;
			const children: any[] = tree['Children'] ?? [];
			children.sort((a, b) => {
				return Number(b['Directory']) - Number(a['Directory']) || a['Name'].localeCompare(b['Name']);
			});

			return children.map(c => {
				const isFolder: boolean = c['Directory'];

				if (isFolder) {
					return new SapFolderTreeItem(element, tenantTreeItem, c['Name']);
				} else {
					const active = c['Attributes']?.['SapBackPack']?.['Activated'] ?? false;

					return new SapFileTreeItem(element, tenantTreeItem, c['Name'], active);
				}
			});
		}
		return [];
	}

	refresh(item: SapFileTreeEntry = null): void {
		this._onDidChangeTreeData.fire(item);
	}

	refreshPath(uri: vscode.Uri, parent: boolean = false): void {
		const item = this.getTreeItemFromPath(uri);
		if (item != null) {
			if (parent && !(item instanceof SapTenantTreeItem)) this.refresh(item.parent);
			else this.refresh(item);
		}
	}

	getTreeItemFromPath(uri: vscode.Uri): SapFileTreeEntry {
		return this.currentTreeItems.get(uri.authority + uri.path);
	}
}