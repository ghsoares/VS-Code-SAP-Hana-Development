import * as vscode from 'vscode';
import { joinPath, validateName } from '../core/repositoryPath';
import { repositoryUri } from '../fileSystem/uris';
import { askText, confirm, forEachWithProgress, pickVersion, showFileList, withProgress } from '../ui/prompts';
import { FileNode, PackageNode, TenantNode } from '../views/nodes';
import { activate } from './activation';
import { expectNode, requireLogin, type CommandHandlers, type Services } from './command';

const HAS_FILES_TO_PASTE = 'sapHanaStudio.explorer.hasFilesToPaste';

export function fileCommands({ registry, fileSystem, repositoryTree, changelistTree }: Services): CommandHandlers {
	let copiedFiles: FileNode[] = [];

	async function setCopiedFiles(files: FileNode[]): Promise<void> {
		copiedFiles = files;
		await vscode.commands.executeCommand('setContext', HAS_FILES_TO_PASTE, files.length > 0);
	}

	return {
		'sapHanaStudio.explorer.newFile': async node => {
			const parent = expectNode(node, PackageNode);
			await requireLogin(parent.tenant);
			const name = await askText('New File', `Name of the file in ${parent.path}`, validateName);
			if (name == null) return;

			const path = joinPath(parent.path, name);
			await withProgress(`Creating '${path}'...`, () => parent.tenant.repository.createFile(path));
			repositoryTree.refresh(parent);
			await vscode.commands.executeCommand('vscode.open', repositoryUri(parent.tenant.name, path));
		},

		'sapHanaStudio.explorer.newPackage': async node => {
			const parent = expectNode(node, PackageNode);
			await requireLogin(parent.tenant);
			const name = await askText('New Package', `Name of the package in ${parent.path}`, validateName);
			if (name == null) return;

			const path = joinPath(parent.path, name);
			await withProgress(`Creating '${path}'...`, () => parent.tenant.repository.createPackage(path));
			repositoryTree.refresh(parent);
		},

		'sapHanaStudio.explorer.copyFilePath': async node => {
			await vscode.env.clipboard.writeText(expectNode(node, FileNode).path);
		},

		'sapHanaStudio.explorer.copyFiles': async (node, selection) => {
			const nodes = Array.isArray(selection) && selection.length > 0 ? selection : [node];
			const files = nodes.map(item => expectNode(item, FileNode));
			if (new Set(files.map(file => file.tenant)).size > 1) {
				throw new Error('All the files must be from the same tenant');
			}
			await setCopiedFiles(files);
		},

		'sapHanaStudio.explorer.pasteFiles': async node => {
			const target = expectNode(node, PackageNode);
			await requireLogin(target.tenant);
			try {
				await forEachWithProgress('Pasting files', copiedFiles, async file => {
					// Read it first, to not leave an empty file behind if that is not possible
					const content = await file.tenant.repository.readFile(file.path);
					const path = joinPath(target.path, file.name);
					await target.tenant.repository.createFile(path);
					await target.tenant.repository.writeFile(path, content);
				});
				await setCopiedFiles([]);
			} finally {
				repositoryTree.refresh(target);
			}
		},

		'sapHanaStudio.explorer.activateFile': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			if (!await confirm(`Activate '${file.path}'?`, 'Activate')) return;

			const activated = await withProgress(`Activating '${file.path}'...`, () => activate(file.tenant, { files: [file.path] }));
			if (activated) void vscode.window.showInformationMessage(`'${file.path}' was activated`);
			repositoryTree.refresh(file.parent);
			changelistTree.refresh();
		},

		'sapHanaStudio.explorer.activateAll': async node => {
			const target = expectNode(node, PackageNode);
			await requireLogin(target.tenant);
			if (!await confirm(`Activate everything in '${target.path}'?`, 'Activate')) return;

			const activated = await withProgress(`Activating files in '${target.path}'...`, () => activate(target.tenant, { package: target.path }));
			if (activated) void vscode.window.showInformationMessage(`The files in '${target.path}' were activated`);
			repositoryTree.refresh(target);
			changelistTree.refresh();
		},

		'sapHanaStudio.explorer.revertFile': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			if (!await confirm(`Revert '${file.path}'?`, 'Revert', 'The changes which were not activated will be lost.')) return;

			await withProgress(`Reverting '${file.path}'...`, () => file.tenant.repository.revert(file.path));
			repositoryTree.refresh(file.parent);
			fileSystem.notifyChanged(file.uri);
		},

		'sapHanaStudio.explorer.checkoutVersion': async node => {
			const file = expectNode(node, FileNode);
			const { repository } = file.tenant;
			await requireLogin(file.tenant);
			const versions = await withProgress(`Getting the versions of '${file.path}'...`, () => repository.listVersions(file.path));
			const version = await pickVersion('Version to check out', versions);
			if (version == null) return;

			await vscode.commands.executeCommand('vscode.open', repositoryUri(file.tenant.name, file.path, version.version));

			const restore = 'Restore This Version';
			const answer = await vscode.window.showInformationMessage(
				`Version ${version.version} of '${file.name}' is open as read-only. Restoring it replaces the inactive content of the file.`,
				restore
			);
			if (answer !== restore) return;
			await repository.writeFile(file.path, await repository.readFile(file.path, version.version));
			repositoryTree.refresh(file.parent);
			fileSystem.notifyChanged(file.uri);
		},

		'sapHanaStudio.explorer.checkInactive': async node => {
			const { tenant, path } = expectNode(node, PackageNode);
			await requireLogin(tenant);
			const inactive = await withProgress(`Searching inactive files in '${path}'...`, () => tenant.changes.findInactiveFilesInPackage(path));
			const files = [
				...inactive.unassigned,
				...[...inactive.assigned, ...inactive.assignedToOthers].map(file => file.path)
			];
			if (files.length === 0) {
				void vscode.window.showInformationMessage(`There are no inactive files in '${path}'`);
			} else {
				await showFileList(`Inactive files in '${path}':`, files.sort());
			}
		},

		'sapHanaStudio.explorer.refresh': async node => {
			if (node instanceof PackageNode) {
				repositoryTree.refresh(node);
				return;
			}
			const tenants = node instanceof TenantNode ? [node.tenant] : registry.all;
			await Promise.all(tenants.map(async tenant => {
				const { connection } = tenant;
				if (connection.status !== 'loggedIn') {
					connection.resetStatus();
					await connection.ensureChecked();
				} else if (await connection.recheck() === 'loggedIn') {
					// The status is not reset, as that would collapse the packages of the tenant
					repositoryTree.refreshTenant(tenant);
					changelistTree.refreshTenant(tenant);
				}
			}));
		}
	};
}
