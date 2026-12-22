import * as vscode from 'vscode';
import { RELEASED_CHANGELIST } from '../hana/changeApi';
import { askList, askOptionalText, askText, confirm, pickUser, showFileList, withProgress } from '../ui/prompts';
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
			const { tenant, changelist: { changeId, description: current } } = expectNode(node, ChangelistNode);
			await requireLogin(tenant);
			const description = await askText('Edit Description', `Description of ${changeId}`, validateDescription, current);
			if (description == null || description === current.trim()) return;

			await withProgress('Saving the description...', () => tenant.changes.editDescription(changeId, description));
			changelistTree.refreshTenant(tenant);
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
