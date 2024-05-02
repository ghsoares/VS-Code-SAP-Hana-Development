import * as vscode from 'vscode';
import { FileItem } from './fileItem';
import { LoginStatus, SapTenant } from './tenant';

export class FileTreeProvider implements vscode.TreeDataProvider<FileItem> {
	private _onDidChangeTreeData: vscode.EventEmitter<FileItem | undefined | null | void> = new vscode.EventEmitter<FileItem | undefined | null | void>();
  	readonly onDidChangeTreeData: vscode.Event<FileItem | undefined | null | void> = this._onDidChangeTreeData.event;

	constructor(public readonly tenants: SapTenant[]) { }

	getTreeItem(element: FileItem): vscode.TreeItem {
		return element;
	}

	async getChildren(element?: FileItem): Promise<FileItem[]> {
		if (element == null) {
			// Check all tenant status
			await Promise.all(this.tenants.map(async (tenant, idx) => {
				if (tenant.loginStatus === LoginStatus.Unchecked) {
					await tenant.checkLogin();
				}
			}));

			// List all tenants
			return this.tenants.map((tenant, idx) => {
				const item = new FileItem(tenant.name, '', true, false, idx);
				switch (tenant.loginStatus) {
					case LoginStatus.LoggedIn: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
						item.contextValue = 'tenant';
					} break;
					case LoginStatus.NotLogged: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
						item.contextValue = 'tenantOff';
					} break;
					case LoginStatus.NeedPasswordChange: {
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
						item.contextValue = 'tenantInvalid';
					} break;
				}
				return item;
			});
		} else if (element.isTenant) {
			const tenant = this.tenants[element.tenantIdx];
			
			// List tenant root
			const tree: any = await tenant.request('GET', '/sap/hana/xs/dt/base/file?depth=1');
			const children: any[] = tree['Children'] ?? [];

			return children.map(c => new FileItem(c['Name'], c['ContentLocation'], false, c['Directory'], element.tenantIdx));
		} else if (element.isFolder) {
			const tenant = this.tenants[element.tenantIdx];

			// List folder children
			const tree: any = await tenant.request('GET', `/sap/hana/xs/dt/base/file${element.path}?depth=1`);
			const children: any[] = tree['Children'] ?? [];

			return children.map(c => new FileItem(c['Name'], c['ContentLocation'], false, c['Directory'], element.tenantIdx));
		}
		return [];
	}

	refresh(item: FileItem = null): void {
		this._onDidChangeTreeData.fire(item);
	}
}