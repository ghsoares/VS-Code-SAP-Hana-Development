import * as vscode from 'vscode';
import { HttpError } from '../core/errors';
import { findChange } from '../core/findChange';
import { baseName, normalizePath } from '../core/repositoryPath';
import { repositoryUri } from '../fileSystem/uris';
import type { FileVersion } from '../hana/repositoryApi';
import type { Tenant } from '../tenants/tenant';
import { askList, askText, forEachWithProgress, pickTenant, pickVersion, showFileList, withProgress } from '../ui/prompts';
import { FileNode, TenantNode } from '../views/nodes';
import { expectNode, requireLogin, type CommandHandlers, type Services } from './command';

export function compareCommands({ registry }: Services): CommandHandlers {
	async function pickOtherTenant(tenant: Tenant): Promise<Tenant | undefined> {
		const other = await pickTenant('Tenant to compare from', registry.all.filter(candidate => candidate !== tenant));
		if (other != null) await requireLogin(other);
		return other;
	}

	async function openDiff(file: FileNode, from: Tenant, version?: number): Promise<void> {
		const left = `${from === file.tenant ? '' : `${from.name} `}${version == null ? '' : `v${version}`}`.trim();
		await vscode.commands.executeCommand(
			'vscode.diff',
			repositoryUri(from.name, file.path, version),
			file.uri,
			`${file.name} (${left} ↔ ${file.tenant.name})`
		);
	}

	async function openVersionDiff({ tenant, path, name }: FileNode, left: FileVersion, right: FileVersion): Promise<void> {
		await vscode.commands.executeCommand(
			'vscode.diff',
			repositoryUri(tenant.name, path, left.version),
			repositoryUri(tenant.name, path, right.version),
			`${name} (v${left.version} ↔ v${right.version})`
		);
	}

	return {
		'sapHanaStudio.explorer.compareWithActive': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			await openDiff(file, file.tenant, await latestVersion(file.tenant, file.path));
		},

		'sapHanaStudio.explorer.compareVersions': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			const versions = await getVersions(file.tenant, file.path);
			const left = await pickVersion('Version to compare from', versions);
			if (left == null) return;
			const right = await pickVersion('Version to compare to', versions.filter(version => version !== left));
			if (right == null) return;

			await openVersionDiff(file, left, right);
		},

		'sapHanaStudio.explorer.blameVersion': async node => {
			const file = expectNode(node, FileNode);
			const { tenant, path } = file;
			await requireLogin(tenant);
			const versions = await getVersions(tenant, path);
			if (versions.length < 2) throw new Error(`'${file.name}' does not have versions to compare`);
			const from = await pickVersion('Search from version', versions);
			if (from == null) return;
			const to = await pickVersion('Search to version', versions.filter(version => version !== from));
			if (to == null) return;
			const text = await askText('Blame Version', 'Text which was added or removed between these versions');
			if (text == null) return;

			// Oldest first
			const range = versions
				.slice(Math.min(versions.indexOf(from), versions.indexOf(to)), Math.max(versions.indexOf(from), versions.indexOf(to)) + 1)
				.reverse();
			const change = await withProgress(`Searching the versions of '${path}'...`, () => findChange(range, async ({ version }) =>
				Buffer.from(await tenant.repository.readFile(path, version)).includes(text)));
			const before = change && range[change.index - 1];
			const after = change && range[change.index];
			if (before == null || after == null) {
				void vscode.window.showInformationMessage('The text is either in both of the selected versions or in none of them. Select others.');
				return;
			}

			const compare = 'Compare Versions';
			const answer = await vscode.window.showInformationMessage(
				`The text was ${change?.result ? 'added' : 'removed'} in version ${after.version}, activated by ${after.activatedBy} on ${after.activatedAt.toLocaleString()}`,
				compare
			);
			if (answer === compare) await openVersionDiff(file, before, after);
		},

		'sapHanaStudio.explorer.compareWithTenant': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			const other = await pickOtherTenant(file.tenant);
			if (other != null) await openDiff(file, other);
		},

		'sapHanaStudio.explorer.compareWithTenantActive': async node => {
			const file = expectNode(node, FileNode);
			await requireLogin(file.tenant);
			const other = await pickOtherTenant(file.tenant);
			if (other != null) await openDiff(file, other, await latestVersion(other, file.path));
		},

		'sapHanaStudio.explorer.compareBulkFiles': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await requireLogin(tenant);
			const other = await pickOtherTenant(tenant);
			if (other == null) return;
			const paths = await askList('Compare Files', 'Paths of the files');
			if (paths == null) return;

			const differences: string[] = [];
			await forEachWithProgress('Comparing files', paths.map(normalizePath), async path => {
				const [left, right] = await Promise.all([readIfExists(other, path), readIfExists(tenant, path)]);
				if (left == null && right == null) {
					differences.push(`${path} (not found)`);
				} else if (left == null || right == null) {
					differences.push(`${path} (only in ${left == null ? tenant.name : other.name})`);
				} else if (!Buffer.from(left).equals(right)) {
					differences.push(path);
				}
			});

			if (differences.length === 0) {
				void vscode.window.showInformationMessage('All the files are equal');
			} else {
				await showFileList(`Different files between ${other.name} and ${tenant.name}:`, differences.sort());
			}
		}
	};
}

function getVersions(tenant: Tenant, path: string): Thenable<FileVersion[]> {
	return withProgress(`Getting the versions of '${path}'...`, () => tenant.repository.listVersions(path));
}

async function latestVersion(tenant: Tenant, path: string): Promise<number> {
	const [latest] = await getVersions(tenant, path);
	if (latest == null) throw new Error(`'${baseName(path)}' was never activated on '${tenant.name}'`);
	return latest.version;
}

async function readIfExists(tenant: Tenant, path: string): Promise<Uint8Array | undefined> {
	try {
		return await tenant.repository.readFile(path);
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return undefined;
		throw error;
	}
}
