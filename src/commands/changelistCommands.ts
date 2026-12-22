import { askList, askText, showFileList, withProgress } from '../ui/prompts';
import { ChangelistNode, TenantNode } from '../views/nodes';
import { expectNode, requireLogin, type CommandHandlers, type Services } from './command';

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

		'sapHanaStudio.changelists.editDescription': async node => {
			const { tenant, changelist: { changeId, description: current } } = expectNode(node, ChangelistNode);
			await requireLogin(tenant);
			const description = await askText(
				'Edit Description', `Description of ${changeId}`,
				value => value.trim() === '' ? 'Enter a description' : undefined,
				current
			);
			if (description == null || description === current.trim()) return;

			await withProgress('Saving the description...', () => tenant.changes.editDescription(changeId, description));
			changelistTree.refreshTenant(tenant);
		}
	};
}
