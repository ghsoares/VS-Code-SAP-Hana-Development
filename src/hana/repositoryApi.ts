import { isUtf8 } from 'node:buffer';
import { asArray, asDate, asObject, asString, type JsonObject } from '../core/json';
import { baseName, commonParent, encodePath, normalizePath, parentPath } from '../core/repositoryPath';
import type { HanaConnection } from './hanaConnection';

const FILE_API = '/sap/hana/xs/dt/base/file';

export interface RepositoryEntry {
	name: string;
	isDirectory: boolean;
	/** False when the file has changes which were saved but not activated. */
	isActive: boolean;
}

export interface FileVersion {
	version: number;
	activatedAt: Date;
	activatedBy: string;
}

export interface FileActivation {
	path: string;
	/** Undefined when the tenant does not track changes. */
	changeId?: string;
}

/** Files and packages of the repository. */
export class RepositoryApi {
	constructor(private readonly connection: HanaConnection) { }

	async getEntry(path: string, version?: number): Promise<RepositoryEntry> {
		return toEntry(asObject(await this.connection.requestJson({
			method: 'GET',
			path: fileUrl(path),
			query: { parts: 'meta' },
			backPack: { Version: version }
		})));
	}

	/** Lists a package, with subpackages first. An empty path lists the root. */
	async listPackage(path: string): Promise<RepositoryEntry[]> {
		const data = asObject(await this.connection.requestJson({
			method: 'GET',
			path: fileUrl(path),
			query: { depth: '1' }
		}));
		return asArray(data['Children']).map(toEntry).sort((a, b) =>
			Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
	}

	/** Reads the latest content of a file, or the one of an activated version. */
	async readFile(path: string, version?: number): Promise<Uint8Array> {
		const response = await this.connection.request({
			method: 'GET',
			path: fileUrl(path),
			query: { depth: '1' },
			backPack: { Version: version }
		});
		return response.body;
	}

	/** Saves a file without activating it. */
	async writeFile(path: string, content: Uint8Array): Promise<void> {
		await this.connection.request({
			method: 'PUT',
			path: fileUrl(path),
			headers: { 'Content-Type': isUtf8(content) ? 'text/plain; charset=utf-8' : 'application/octet-stream' },
			backPack: { Activate: false },
			body: content
		});
	}

	/** Creates an empty file. Fails if it already exists. */
	async createFile(path: string): Promise<void> {
		await this.connection.request({
			method: 'POST',
			path: fileUrl(parentPath(path)),
			headers: { 'Slug': baseName(path), 'X-Create-Options': 'no-overwrite' },
			backPack: { Activate: false }
		});
	}

	async createPackage(path: string): Promise<void> {
		await this.connection.request({
			method: 'POST',
			path: fileUrl(parentPath(path)),
			headers: { 'Slug': baseName(path) },
			json: { Name: baseName(path), Directory: true }
		});
	}

	/** Activated versions of a file, newest first. */
	async listVersions(path: string): Promise<FileVersion[]> {
		const data = asObject(await this.connection.requestJson({
			method: 'GET',
			path: fileUrl(path),
			query: { parts: 'meta' },
			backPack: { History: true, Versions: true }
		}));
		return asArray(asObject(data['SapBackPack'])['Versions']).map(version => ({
			version: Number(version['Version']),
			activatedAt: asDate(version['ActivatedAt']),
			activatedBy: asString(version['ActivatedBy'])
		})).sort((a, b) => b.version - a.version);
	}

	async activate(files: readonly FileActivation[]): Promise<void> {
		const [first] = files;
		if (first == null) return;

		if (files.length === 1) {
			await this.connection.request({
				method: 'PUT',
				path: fileUrl(first.path),
				query: { parts: 'meta' },
				backPack: { Name: baseName(first.path), Activate: true, ChangeId: first.changeId }
			});
		} else {
			await this.connection.request({
				method: 'PUT',
				path: fileUrl(commonParent(files.map(file => file.path))),
				query: { parts: 'meta' },
				backPack: {
					MassTransfer: true,
					Activate: true,
					ChangeIdList: files.map(file => ({ Path: file.path, ChangeId: file.changeId }))
				}
			});
		}
	}

	/** Discards the inactive changes of a file. */
	async revert(path: string): Promise<void> {
		await this.connection.request({
			method: 'DELETE',
			path: fileUrl(path),
			backPack: { Revert: true, Workspace: '' }
		});
	}
}

function fileUrl(path: string): string {
	return FILE_API + encodePath(normalizePath(path));
}

function toEntry(data: JsonObject): RepositoryEntry {
	const backPack = asObject(asObject(data['Attributes'])['SapBackPack']);
	return {
		name: asString(data['Name']),
		isDirectory: Boolean(data['Directory']),
		isActive: Boolean(backPack['Activated'])
	};
}
