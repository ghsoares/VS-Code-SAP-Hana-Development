import * as vscode from 'vscode';
import { SapTenantTreeItem, SapTreeItem, SapTreeProvider } from '../tenant/sapTreeProvider';
import { Changelist, LoginStatus } from '../tenant/sapTenant';

export class SapChangelistTreeItem extends SapTreeItem {
	constructor(
		public tenantItem: SapTenantTreeItem,
		public changeId: string,
		public description: string,
		public approved: boolean,
		public released: boolean
	) {
		super(`${changeId} ${description}`, tenantItem.path.with({'path': '/' + changeId}));
		this.updateContext();
	}

	updateContext(): void {
		this.tooltip = this.changeId;
		this.iconPath = new vscode.ThemeIcon('pencil');
		this.resourceUri = this.path;

		if (this.released) {
			this.contextValue = 'changelist';
		} else if (this.approved) {
			this.contextValue = 'changelistApproved';
		} else {
			this.contextValue = 'changelistNotApproved';
		}

		this.resourceUri = this.path.with({ query: 'contextValue=' + this.contextValue });
	}
}

export type SapChangelistTreeEntry = SapTenantTreeItem | SapChangelistTreeItem;

export class SapChangelistTreeProvider extends SapTreeProvider<SapChangelistTreeEntry> {
	async getChildren(element?: SapChangelistTreeEntry): Promise<SapChangelistTreeEntry[]> {
		let children = await super.getChildren(element);
		if (children.length) return children;
		if (element instanceof SapTenantTreeItem) {
			const tenant = this.tenants.get(element.path.authority);
			if (tenant == null) return [];

			if (tenant.loginStatus === LoginStatus.Unchecked) {
				await tenant.checkLogin().catch(err => {
					vscode.window.showErrorMessage(`Error when checking '${tenant.name}': ${err}`);
					console.error(err);
				});
			}

			// Changelists
			let changelists: Changelist[];
			try {
				changelists = await tenant.getChangelists();
			} catch (e) {
				changelists = await tenant.getChangelists2();
			}

			return changelists.map(changelist => {
				const approvedCount = changelist.contributors.filter(c => c.status == 2).length;
				const released = changelist.status == 2 || changelist.contributors.length == 0;
				return new SapChangelistTreeItem(
					element,
					changelist.changeId,
					changelist.description,
					approvedCount == changelist.contributors.length,
					released
				);
			});
		}
		return [];
	}
}