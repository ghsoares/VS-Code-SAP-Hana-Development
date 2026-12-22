import * as vscode from 'vscode';
import type { Tenant } from '../tenants/tenant';
import { pickChangelist, showFileList } from '../ui/prompts';

export type ActivationTarget = { files: string[] } | { package: string };

/**
 * Activates files, asking for a changelist for the ones which are not in any.
 * Returns whether something was activated.
 */
export async function activate(tenant: Tenant, target: ActivationTarget): Promise<boolean> {
	const { repository, changes } = tenant;

	if (!await changes.isTrackingEnabled()) {
		const paths = 'package' in target ? [target.package] : target.files;
		await repository.activate(paths.map(path => ({ path })));
		return true;
	}

	const inactive = 'package' in target
		? await changes.findInactiveFilesInPackage(target.package)
		: await changes.findInactiveFiles(target.files);
	const files = [...inactive.assigned];

	if (inactive.unassigned.length > 0) {
		if (inactive.unassigned.length > 1) {
			await showFileList('Choose a changelist for the following files:', inactive.unassigned);
		}
		const changeId = await chooseChangelist(tenant, inactive.unassigned.length);
		if (changeId == null) return false;
		files.push(...inactive.unassigned.map(path => ({ path, changeId })));
	}

	await repository.activate(files);

	if (inactive.assignedToOthers.length > 0) {
		await showFileList(
			'The following files were not activated, as you are not a contributor of their changelists:',
			inactive.assignedToOthers.map(file => `${file.path} (changelist ${file.changeId})`)
		);
	} else if (files.length === 0) {
		void vscode.window.showInformationMessage('There is nothing to activate');
	}
	return files.length > 0;
}

async function chooseChangelist(tenant: Tenant, fileCount: number): Promise<string | undefined> {
	const choice = await pickChangelist(
		`Changelist for ${fileCount === 1 ? '1 file' : `${fileCount} files`}`,
		await tenant.changes.list()
	);
	if (choice == null || 'changeId' in choice) return choice?.changeId;

	const changeId = await tenant.changes.create(choice.newDescription);
	void vscode.window.showInformationMessage(`Changelist ${changeId} created`);
	return changeId;
}
