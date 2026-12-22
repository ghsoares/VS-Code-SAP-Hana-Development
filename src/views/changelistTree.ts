import * as vscode from 'vscode';
import { ChangelistNode, TenantNode, type ChangesNode } from './nodes';
import { TenantTreeProvider } from './tenantTreeProvider';

export class ChangelistTreeProvider extends TenantTreeProvider<ChangelistNode> {
	protected getItem(node: ChangelistNode): vscode.TreeItem {
		const { changeId, description, createdBy } = node.changelist;
		const item = new vscode.TreeItem(changeId);
		item.id = `${node.tenant.name}/${changeId}`;
		item.description = description;
		item.tooltip = `${changeId} - ${description}\nCreated by ${createdBy}`;
		item.iconPath = new vscode.ThemeIcon('pencil');
		item.contextValue = 'changelist';
		return item;
	}

	protected async loadChildren(node: ChangesNode): Promise<ChangelistNode[]> {
		if (!(node instanceof TenantNode)) return [];

		const changelists = await node.tenant.changes.list();
		return changelists.map(changelist => new ChangelistNode(node, changelist));
	}
}
