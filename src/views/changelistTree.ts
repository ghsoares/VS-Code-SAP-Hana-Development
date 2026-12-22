import * as vscode from 'vscode';
import type { Changelist } from '../hana/changeApi';
import { ChangelistNode, TenantNode, type ChangesNode } from './nodes';
import { TenantTreeProvider } from './tenantTreeProvider';

export class ChangelistTreeProvider extends TenantTreeProvider<ChangelistNode> {
	protected getItem(node: ChangelistNode): vscode.TreeItem {
		const { changeId, description, createdBy, contributors } = node.changelist;
		const state = approvalState(node.changelist);
		const item = new vscode.TreeItem(changeId);
		item.id = `${node.tenant.name}/${changeId}`;
		item.description = description;
		item.tooltip = [
			`${changeId} - ${description}`,
			`Created by ${createdBy}`,
			contributors == null
				? 'The contributors could not be read'
				: `Contributors: ${contributors.map(({ user, status }) => `${user} (${status})`).join(', ') || 'none'}`
		].join('\n');
		item.iconPath = state === 'approved'
			? new vscode.ThemeIcon('check', new vscode.ThemeColor('gitDecoration.addedResourceForeground'))
			: new vscode.ThemeIcon('pencil');
		item.contextValue = `changelist${state == null ? '' : `.${state}`}`;
		return item;
	}

	protected async loadChildren(node: ChangesNode): Promise<ChangelistNode[]> {
		if (!(node instanceof TenantNode)) return [];

		const changelists = await node.tenant.changes.listWithContributors();
		return changelists.map(changelist => new ChangelistNode(node, changelist));
	}
}

/** Undefined when the contributors are not known, as the changelist may not be ready to be released. */
function approvalState({ contributors = [] }: Changelist): 'pending' | 'approved' | undefined {
	if (contributors.some(({ status }) => status === 'pending')) return 'pending';
	return contributors.length > 0 && contributors.every(({ status }) => status === 'approved') ? 'approved' : undefined;
}
