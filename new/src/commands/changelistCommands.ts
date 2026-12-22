import { askList, showFileList, withProgress } from '../ui/prompts';
import { TenantNode } from '../views/nodes';
import { expectNode, requireLogin, type CommandHandlers } from './command';

export function changelistCommands(): CommandHandlers {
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
		}
	};
}
