import * as vscode from 'vscode';
import { SapFileItem } from './sapFileItem';
import { LoginStatus, SapTenant } from './sapTenant';

export class SapFileTreeProvider implements vscode.TreeDataProvider<SapFileItem> {
	private _onDidChangeTreeData: vscode.EventEmitter<SapFileItem | undefined | null | void> = new vscode.EventEmitter<SapFileItem | undefined | null | void>();
  	readonly onDidChangeTreeData: vscode.Event<SapFileItem | undefined | null | void> = this._onDidChangeTreeData.event;

	constructor(public readonly tenants: Map<string, SapTenant>) { }

	getTreeItem(element: SapFileItem): vscode.TreeItem {
		return element;
	}

	async getChildren(element?: SapFileItem): Promise<SapFileItem[]> {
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
				const item = new SapFileItem(tenant.name, '', true, false, tenant.name);
				item.tooltip = `${tenant.name} Tenant`;
				switch (tenant.loginStatus) {
					case LoginStatus.LoggedIn: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
						item.contextValue = 'tenant';
						item.tooltip += ` (Logged in)`;
					} break;
					case LoginStatus.NotLogged: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
						item.contextValue = 'tenantOff';
						item.tooltip += ` (Need to log in)`;
					} break;
					case LoginStatus.NeedPasswordChange: case LoginStatus.Unavailable: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
						item.contextValue = 'tenantInvalid';
						if (tenant.loginStatus == LoginStatus.Unavailable) {
							item.label += ' (Unavailable)';
							item.tooltip += ` (Unavailable)`;
						}
					} break;
				}
				return item;
			});
		} else if (element.isTenant || element.isFolder) {
			const tenant = this.tenants.get(element.tenantName);
			if (tenant == null) return [];
			
			// List tenant root
			const tree: any = (await tenant.request({
				method: 'GET',
				url: element.isTenant ? '/sap/hana/xs/dt/base/file?depth=1' : `/sap/hana/xs/dt/base/file${element.path}?depth=1`
			})).data;
			const children: any[] = tree['Children'] ?? [];
			children.sort((a, b) => {
				return Number(b['Directory']) - Number(a['Directory']) || a['Name'].localeCompare(b['Name']);
			});

			return children.map(c => {
				const item = new SapFileItem(c['Name'], c['ContentLocation'] ?? c['RunLocation'], false, c['Directory'], element.tenantName);

				if (item.isFolder) {
					item.contextValue = 'folder';
				} else {
					const active = c['Attributes']?.['SapBackPack']?.['Activated'] ?? false;
					if (!active) {
						item.tooltip += ' (inactive)';
						item.contextValue = 'fileInactive';
					} else {
						item.contextValue = 'file';
					}
				}

				return item;
			});
		}
		return [];
	}

	refresh(item: SapFileItem = null): void {
		this._onDidChangeTreeData.fire(item);
	}
}