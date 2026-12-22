import * as vscode from 'vscode';
import { OPEN_CHANGELIST, RELEASED_CHANGELIST, SEARCH_LIMIT, type Changelist, type ChangelistFilter } from '../hana/changeApi';
import type { Tenant } from '../tenants/tenant';
import { ChangelistNode, TenantNode, type ChangesNode } from './nodes';
import { TenantTreeProvider } from './tenantTreeProvider';

export class ChangelistTreeProvider extends TenantTreeProvider<ChangelistNode> {
	private readonly filters = new WeakMap<Tenant, ChangelistFilter>();

	/** Undefined when the default one is in use. */
	getFilter(tenant: Tenant): ChangelistFilter | undefined {
		return this.filters.get(tenant);
	}

	setFilter(tenant: Tenant, filter: ChangelistFilter | undefined): void {
		if (filter == null) this.filters.delete(tenant);
		else this.filters.set(tenant, filter);
		this.refreshTenant(tenant);
	}

	override getTreeItem(node: ChangesNode): vscode.TreeItem {
		const item = super.getTreeItem(node);
		const filter = node instanceof TenantNode ? this.getFilter(node.tenant) : undefined;
		if (filter != null && node.tenant.connection.status === 'loggedIn') {
			item.description = `filter: ${describeFilter(filter)}`;
			item.contextValue += '.filtered';
		}
		return item;
	}

	protected getItem(node: ChangelistNode): vscode.TreeItem {
		const { changeId, description, createdBy, contributors } = node.changelist;
		const state = approvalState(node.changelist);
		const item = new vscode.TreeItem(changeId);
		item.id = `${node.tenant.name}/${changeId}`;
		item.description = description;
		item.tooltip = [
			`${changeId} - ${description}`,
			`Created by ${createdBy}`,
			`Status: ${describeStatus(node.changelist.status)}`,
			contributors == null
				? 'The contributors could not be read'
				: `Contributors: ${contributors.map(({ user, status }) => `${user} (${status})`).join(', ') || 'none'}`
		].join('\n');
		item.iconPath = state === 'approved'
			? new vscode.ThemeIcon('check', new vscode.ThemeColor('gitDecoration.addedResourceForeground'))
			: new vscode.ThemeIcon(state === 'released' ? 'lock' : 'pencil');
		// Without the contributors, only the changelists to which the user contributes are listed
		const isEditable = node.changelist.status === OPEN_CHANGELIST
			&& (contributors == null || contributors.some(({ user }) => user === node.tenant.connection.user));
		item.contextValue = ['changelist', state, isEditable ? 'editable' : undefined].filter(Boolean).join('.');
		return item;
	}

	protected async loadChildren(node: ChangesNode): Promise<ChangelistNode[]> {
		if (!(node instanceof TenantNode)) return [];

		const { changes } = node.tenant;
		const filter = this.getFilter(node.tenant);
		const changelists = await (filter == null ? changes.listWithContributors() : changes.search(filter));
		if (changelists.length >= SEARCH_LIMIT) {
			void vscode.window.showWarningMessage(
				`Only ${SEARCH_LIMIT} changelists of '${node.tenant.name}' are shown, and there may be others. Use a more specific filter.`
			);
		}
		return changelists.map(changelist => new ChangelistNode(node, changelist));
	}
}

export function describeStatus(status: number | undefined): string {
	switch (status) {
		case undefined: return 'any';
		case OPEN_CHANGELIST: return 'open';
		case RELEASED_CHANGELIST: return 'released';
		default: return `unknown (${status})`;
	}
}

function describeFilter({ user, status, changeId, releasedFrom, releasedTo }: ChangelistFilter): string {
	return [
		changeId,
		user ?? (changeId == null ? 'any user' : undefined),
		status == null ? undefined : describeStatus(status),
		releasedFrom && `from ${releasedFrom}`,
		releasedTo && `until ${releasedTo}`
	].filter(Boolean).join(', ');
}

/** Undefined when the contributors are not known, as the changelist may not be ready to be released. */
function approvalState({ status: changelistStatus, contributors = [] }: Changelist): 'pending' | 'approved' | 'released' | undefined {
	if (changelistStatus === RELEASED_CHANGELIST) return 'released';
	if (changelistStatus !== OPEN_CHANGELIST) return undefined;
	if (contributors.some(({ status }) => status === 'pending')) return 'pending';
	return contributors.length > 0 && contributors.every(({ status }) => status === 'approved') ? 'approved' : undefined;
}
