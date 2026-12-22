import * as vscode from 'vscode';
import { isDay } from '../core/date';
import { OPEN_CHANGELIST, RELEASED_CHANGELIST, type ChangelistFilter } from '../hana/changeApi';
import { askList, askOptionalText, askText, confirm, pickOption, pickUser, showFileList, withProgress } from '../ui/prompts';
import { describeStatus } from '../views/changelistTree';
import { ChangelistNode, TenantNode } from '../views/nodes';
import { expectNode, requireLogin, type CommandHandlers, type Services } from './command';

const validateDescription = (value: string) => value.trim() === '' ? 'Enter a description' : undefined;

export function changelistCommands({ changelistTree }: Pick<Services, 'changelistTree'>): CommandHandlers {
	return {
		'sapHanaStudio.getFilesInChangelists': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await requireLogin(tenant);
			const changeIds = await askList('Changelists', 'IDs of the changelists');
			if (changeIds == null) return;

			const changelists = await withProgress('Reading changelists...', () =>
				Promise.all(changeIds.map(changeId => tenant.changes.getDetails(changeId))));
			const files = new Set(changelists.flatMap(changelist => changelist.entries.map(entry => entry.path)));
			await showFileList(`Files in the changelists ${changeIds.join(', ')}:`, [...files].sort());
		},

		'sapHanaStudio.changelists.create': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await requireLogin(tenant);
			if (!await tenant.changes.isTrackingEnabled()) {
				throw new Error(`Change tracking is not enabled on '${tenant.name}'`);
			}
			const description = await askText(`New Changelist on ${tenant.name}`, 'Description', validateDescription);
			if (description == null) return;

			const changeId = await withProgress('Creating the changelist...', () => tenant.changes.create(description));
			changelistTree.refreshTenant(tenant);
			void vscode.window.showInformationMessage(`Changelist ${changeId} created`);
		},

		'sapHanaStudio.changelists.editDescription': async node => {
			const { tenant, changelist: { changeId } } = expectNode(node, ChangelistNode);
			await requireLogin(tenant);
			const { description: current, status, contributors } = await withProgress(`Reading ${changeId}...`, () => tenant.changes.get(changeId));
			const problem = status !== OPEN_CHANGELIST ? `${changeId} is not open (status: ${describeStatus(status)})`
				: !contributors.some(({ user }) => user === tenant.connection.user) ? `You are not a contributor of ${changeId}`
					: undefined;
			if (problem != null) {
				changelistTree.refreshTenant(tenant);
				throw new Error(problem);
			}

			const description = await askText('Edit Description', `Description of ${changeId}`, validateDescription, current);
			if (description == null || description === current.trim()) return;

			await withProgress('Saving the description...', () => tenant.changes.editDescription(changeId, description));
			changelistTree.refreshTenant(tenant);
		},

		'sapHanaStudio.changelists.filter': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await requireLogin(tenant);
			const { defaultFilter } = tenant.changes;
			const filter = await editFilter(`Filter the changelists of ${tenant.name}`, changelistTree.getFilter(tenant) ?? defaultFilter);
			if (filter == null) return;

			const { user, status, ...others } = filter;
			const isDefault = user === defaultFilter.user && status === defaultFilter.status
				&& Object.values(others).every(value => value == null);
			changelistTree.setFilter(tenant, isDefault ? undefined : filter);
		},

		'sapHanaStudio.changelists.clearFilter': node => {
			changelistTree.setFilter(expectNode(node, TenantNode).tenant, undefined);
		},

		'sapHanaStudio.changelists.refresh': async node => {
			const { tenant } = expectNode(node, TenantNode);
			if (tenant.connection.status === 'loggedIn') {
				changelistTree.refreshTenant(tenant);
			} else {
				tenant.connection.resetStatus();
				await tenant.connection.ensureChecked();
			}
		},

		'sapHanaStudio.changelists.copyText': async node => {
			const { changelist: { changeId, description } } = expectNode(node, ChangelistNode);
			await vscode.env.clipboard.writeText(`${changeId} ${description}`.trim());
		},

		'sapHanaStudio.changelists.approve': async node => {
			const { tenant, changelist: { changeId, description } } = expectNode(node, ChangelistNode);
			await requireLogin(tenant);
			try {
				const { contributors } = await withProgress(`Reading ${changeId}...`, () => tenant.changes.get(changeId));
				const pending = contributors.filter(({ status }) => status === 'pending').map(({ user }) => user);
				if (pending.length === 0) throw new Error(`There is nothing to approve in ${changeId}`);

				const user = await pickUser(`Approve ${changeId}: contributor`, pending);
				if (user == null) return;
				const comment = await askOptionalText(`Approve ${changeId}`, 'Comment (optional)');
				if (comment == null) return;
				if (!await confirm(`Approve the contribution of ${user} to ${changeId}?`, 'Approve', description)) return;

				await withProgress(`Approving ${changeId}...`, () => tenant.changes.approve(changeId, user, comment));
				void vscode.window.showInformationMessage(`The contribution of ${user} to ${changeId} was approved`);
			} finally {
				changelistTree.refreshTenant(tenant);
			}
		},

		'sapHanaStudio.changelists.release': async node => {
			const { tenant, changelist: { changeId, description } } = expectNode(node, ChangelistNode);
			await requireLogin(tenant);
			try {
				const { contributors, status } = await withProgress(`Reading ${changeId}...`, () => tenant.changes.get(changeId));
				if (status === RELEASED_CHANGELIST) throw new Error(`${changeId} is already released`);
				const missing = contributors.filter(contributor => contributor.status !== 'approved').map(({ user }) => user);
				if (missing.length > 0) throw new Error(`${changeId} needs the approval of the contribution of ${missing.join(', ')}`);
				if (!await confirm(`Release ${changeId}?`, 'Release', description)) return;

				await withProgress(`Releasing ${changeId}...`, () => tenant.changes.release(changeId));
				void vscode.window.showInformationMessage(`${changeId} was released`);
			} finally {
				changelistTree.refreshTenant(tenant);
			}
		}
	};
}

/** Shows the fields of the filter until it is applied. Returns undefined if the user gives up. */
async function editFilter(title: string, current: ChangelistFilter): Promise<ChangelistFilter | undefined> {
	let filter = current;
	for (;;) {
		const choice = await pickOption(title, [
			{ label: '$(check) Apply', value: 'apply' as const },
			{ label: '$(person) Contributor', description: filter.user ?? 'any', value: 'user' as const },
			{ label: '$(info) Status', description: describeStatus(filter.status), value: 'status' as const },
			{ label: '$(tag) Changelist ID', description: filter.changeId ?? 'any', value: 'changeId' as const },
			{ label: '$(calendar) Released From', description: filter.releasedFrom ?? 'any', value: 'releasedFrom' as const },
			{ label: '$(calendar) Released Until', description: filter.releasedTo ?? 'any', value: 'releasedTo' as const }
		]);
		switch (choice?.value) {
			case undefined: return undefined;
			case 'apply': return filter;
			case 'user': {
				const user = await askOptionalText(title, 'User as written on the server, usually in upper case. Empty for any user.', filter.user);
				if (user != null) filter = { ...filter, user: user || undefined };
				break;
			}
			case 'status': {
				const status = await pickOption(title, [OPEN_CHANGELIST, RELEASED_CHANGELIST, undefined].map(value => ({
					label: describeStatus(value), value
				})));
				if (status != null) filter = { ...filter, status: status.value };
				break;
			}
			case 'changeId': {
				const changeId = await askOptionalText(title, 'Whole ID of the changelist. Replaces the other filters. Empty for any.', filter.changeId);
				// Otherwise, a changelist which is released or from someone else would not be found
				if (changeId) filter = { changeId };
				else if (changeId === '') filter = { ...filter, changeId: undefined };
				break;
			}
			case 'releasedFrom':
			case 'releasedTo': {
				const field = choice.value;
				const { releasedFrom, releasedTo } = filter;
				const day = await askOptionalText(title, 'Day as YYYY-MM-DD, included in the search. Empty for any.', filter[field], value => {
					const text = value.trim();
					if (text === '') return undefined;
					if (!isDay(text)) return 'Enter a valid day as YYYY-MM-DD';
					if (field === 'releasedFrom' && releasedTo != null && text > releasedTo) return `Must not be after ${releasedTo}`;
					if (field === 'releasedTo' && releasedFrom != null && text < releasedFrom) return `Must not be before ${releasedFrom}`;
					return undefined;
				});
				// Only released changelists have the date
				if (day) filter = { ...filter, [field]: day, status: RELEASED_CHANGELIST };
				else if (day === '') filter = { ...filter, [field]: undefined };
				break;
			}
		}
	}
}
