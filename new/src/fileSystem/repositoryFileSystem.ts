import * as vscode from 'vscode';
import { HttpError, SessionExpiredError, errorMessage } from '../core/errors';
import type { Tenant } from '../tenants/tenant';
import type { TenantRegistry } from '../tenants/tenantRegistry';
import { versionOf } from './uris';

/**
 * Exposes the repository of the tenants to VS Code. Any editor, including custom ones, can work
 * with repository files through `vscode.workspace` without knowing about HANA.
 */
export class RepositoryFileSystem implements vscode.FileSystemProvider, vscode.Disposable {
	private readonly changeEmitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
	readonly onDidChangeFile = this.changeEmitter.event;

	constructor(private readonly registry: TenantRegistry) { }

	async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
		const version = versionOf(uri);
		const entry = await this.run(uri, tenant => tenant.repository.getEntry(uri.path, version));
		return {
			type: entry.isDirectory ? vscode.FileType.Directory : vscode.FileType.File,
			ctime: 0,
			// The current time makes VS Code read the file again whenever it is opened, as
			// someone else may have changed it. The content of a version never changes.
			mtime: version == null ? Date.now() : 0,
			size: 0,
			permissions: version == null ? undefined : vscode.FilePermission.Readonly
		};
	}

	async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
		const entries = await this.run(uri, tenant => tenant.repository.listPackage(uri.path));
		return entries.map(entry => [entry.name, entry.isDirectory ? vscode.FileType.Directory : vscode.FileType.File]);
	}

	async readFile(uri: vscode.Uri): Promise<Uint8Array> {
		return this.run(uri, tenant => tenant.repository.readFile(uri.path, versionOf(uri)));
	}

	async writeFile(uri: vscode.Uri, content: Uint8Array, options: { create: boolean, overwrite: boolean }): Promise<void> {
		if (versionOf(uri) != null) {
			throw vscode.FileSystemError.NoPermissions('Activated versions cannot be changed');
		}

		const type = await this.typeOf(uri);
		if (type === vscode.FileType.Directory) throw vscode.FileSystemError.FileIsADirectory(uri);
		if (type == null && !options.create) throw vscode.FileSystemError.FileNotFound(uri);
		if (type != null && options.create && !options.overwrite) throw vscode.FileSystemError.FileExists(uri);

		await this.run(uri, async tenant => {
			if (type == null) await tenant.repository.createFile(uri.path);
			await tenant.repository.writeFile(uri.path, content);
		});
	}

	async createDirectory(uri: vscode.Uri): Promise<void> {
		await this.run(uri, tenant => tenant.repository.createPackage(uri.path));
	}

	delete(): never {
		throw vscode.FileSystemError.NoPermissions('Deleting repository files is not supported');
	}

	rename(): never {
		throw vscode.FileSystemError.NoPermissions('Renaming repository files is not supported');
	}

	/** The server does not notify changes. */
	watch(): vscode.Disposable {
		return new vscode.Disposable(() => { });
	}

	/** Makes the open editors read the file again. */
	notifyChanged(uri: vscode.Uri): void {
		this.changeEmitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
	}

	dispose(): void {
		this.changeEmitter.dispose();
	}

	private async typeOf(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
		try {
			return (await this.stat(uri)).type;
		} catch (error) {
			if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return undefined;
			throw error;
		}
	}

	private async run<T>(uri: vscode.Uri, action: (tenant: Tenant) => Promise<T>): Promise<T> {
		const tenant = this.registry.get(uri.authority);
		if (tenant == null) {
			throw vscode.FileSystemError.Unavailable(`Tenant '${uri.authority}' is not configured`);
		}
		try {
			return await action(tenant);
		} catch (error) {
			if (error instanceof HttpError && error.status === 404) throw vscode.FileSystemError.FileNotFound(uri);
			if (error instanceof HttpError && error.status === 403) throw vscode.FileSystemError.NoPermissions(error.message);
			if (error instanceof SessionExpiredError) {
				throw vscode.FileSystemError.Unavailable(`Log in to tenant '${tenant.name}' to access its files`);
			}
			throw vscode.FileSystemError.Unavailable(errorMessage(error));
		}
	}
}
