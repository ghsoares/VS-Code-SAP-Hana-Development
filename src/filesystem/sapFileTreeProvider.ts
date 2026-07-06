import * as vscode from 'vscode';
import { LoginStatus } from '../tenant/sapTenant';
import { SapTenantTreeItem, SapTreeItem, SapTreeProvider } from '../tenant/sapTreeProvider';

export class SapFolderTreeItem extends SapTreeItem {
	constructor(
		public parent: SapTreeItem,
		public tenantItem: SapTenantTreeItem,
		public readonly name: string
	) {
		super(
			`${name}`,
			parent.path.with({
				path: (parent.path.path == '/' ? '' : parent.path.path) + '/' + name
			}),
			vscode.TreeItemCollapsibleState.Collapsed
		);
		this.updateContext();
	}

	updateContext(): void {
		this.tooltip = `${this.path.path}`;
		this.iconPath = vscode.ThemeIcon.Folder;
		this.contextValue = 'package';

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });
	}
}

export class SapFileTreeItem extends SapTreeItem {
	constructor(
		public parent: SapTreeItem,
		public tenantItem: SapTenantTreeItem,
		public readonly name: string,
		public active: boolean
	) {
		super(
			`${name}`,
			parent.path.with({
				path: parent.path.path + '/' + name
			})
		);
		this.updateContext();
	}

	updateContext(): void {
		this.iconPath = vscode.ThemeIcon.File;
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

export class SapFileTreeProvider extends SapTreeProvider<SapFileTreeEntry> {
	async getChildren(element?: SapFileTreeEntry): Promise<SapFileTreeEntry[]> {
		let children = await super.getChildren(element);
		if (children.length) return children;

		if (element instanceof SapTenantTreeItem || element instanceof SapFolderTreeItem) {
			const tenant = this.tenants.get(element.path.authority);
			if (tenant == null) return [];

			if (tenant.loginStatus === LoginStatus.Unchecked) {
				await tenant.checkLogin().catch(err => {
					vscode.window.showErrorMessage(`Error when checking '${tenant.name}': ${err}`);
					console.error(err);
				});
			}

			const tenantTreeItem = element instanceof SapTenantTreeItem ? element : element.tenantItem;

			if (tenant.loginStatus === LoginStatus.NotLogged) {
				return [];
			}

			const isTenant = element instanceof SapTenantTreeItem;
			
			// List folder children
			const tree: any = (await tenant.request({
				method: 'GET',
				url: isTenant ? '/sap/hana/xs/dt/base/file?depth=1' : `/sap/hana/xs/dt/base/file${element.path.path}?depth=1`
			}).catch(_ => {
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
}