import * as vscode from 'vscode';
import * as path from 'path';
import { LoggedOutError, SapTenant } from '../tenant/sapTenant';
import * as axios from 'axios';
import { getHeaderParameter } from '../util';

export class SapFile implements vscode.FileStat {
	type: vscode.FileType;
	ctime: number;
	mtime: number;
	size: number;

	name: string;
	data: Uint8Array;

	constructor(name: string) {
		this.type = vscode.FileType.File;
		this.ctime = Date.now();
		this.mtime = Date.now();
		this.size = 0;
		this.name = name;
	}
}

export class SapDirectory implements vscode.FileStat {
	type: vscode.FileType;
	ctime: number;
	mtime: number;
	size: number;

	name: string;
	entries: Map<string, SapFile | SapDirectory>;

	constructor(name: string) {
		this.type = vscode.FileType.Directory;
		this.ctime = Date.now();
		this.mtime = Date.now();
		this.size = 0;
		this.name = name;
		this.entries = new Map();
	}
}

export type SapEntry = SapFile | SapDirectory;

export class SapFileSystemProvider implements vscode.FileSystemProvider {
	constructor(public readonly tenants: Map<string, SapTenant>) { }

	async stat(uri: vscode.Uri): Promise<SapEntry> {
		const entry = await this.lookup(uri, true);
		return entry;
	}

	readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
		return this.lookup(uri).then((entry: SapDirectory) => {
			if (entry.type != vscode.FileType.Directory) throw 'Not a directory';

			return Array.from(entry.entries.entries()).map(e => ([e[0], e[1].type]));
		});
	}

	createDirectory(uri: vscode.Uri): void | Promise<void> {
		throw new Error('Method not implemented.');
	}

	async readFile(uri: vscode.Uri): Promise<Uint8Array> {
		const entry = await this.lookup(uri) as SapFile;
		if (entry.type != vscode.FileType.File) throw 'Not a file';

		return entry.data;
	}

	async writeFile(uri: vscode.Uri, content: Uint8Array, options: {
		readonly create?: boolean;
		readonly overwrite?: boolean;
	} = {}): Promise<void> {
		const tenant = this.tenants.get(uri.authority);

		if (tenant == null) {
			throw vscode.FileSystemError.Unavailable(uri);
		}

		const stat = await this.stat(uri);
		if (stat.type != vscode.FileType.File) {
			throw vscode.FileSystemError.FileIsADirectory(uri);
		}

		if (content == null) {
			content = await this.readFile(uri);
		}
		const contentString = new TextDecoder('utf8').decode(content);

		let url = `/sap/hana/xs/dt/base/file${uri.path}`;

		const headers = {
			'Content-Type': 'text/plain; charset=utf-8',
			'Sapbackpack': JSON.stringify({ "Activate": false })
		};

		const response = await tenant.request({
			headers: headers,
			method: 'PUT',
			url,
			data: contentString
		}).catch((err: axios.AxiosError) => {
			if (err instanceof LoggedOutError) {
				throw vscode.FileSystemError.Unavailable(uri);
			}
			if (err.response) {
				if (err.response.status == 404) throw vscode.FileSystemError.FileNotFound(uri);
			}
			throw vscode.FileSystemError.Unavailable(uri);
		});
		return;
	}

	delete(uri: vscode.Uri, options: { readonly recursive: boolean; }): void | Thenable<void> {
		throw new Error('Method not implemented.');
	}

	rename(oldUri: vscode.Uri, newUri: vscode.Uri, options: { readonly overwrite: boolean; }): void | Thenable<void> {
		throw new Error('Method not implemented.');
	}

	copy?(source: vscode.Uri, destination: vscode.Uri, options: { readonly overwrite: boolean; }): void | Thenable<void> {
		throw new Error('Method not implemented.');
	}

	emitChanged(uri: vscode.Uri): void {
		this._fireSoon({
			type: vscode.FileChangeType.Changed,
			uri
		});
	}

	// Called to get file or folder info
	private async lookup(uri: vscode.Uri, statOnly: boolean = false): Promise<SapEntry> {
		const tenant = this.tenants.get(uri.authority);

		if (tenant == null) {
			throw vscode.FileSystemError.Unavailable(uri);
		}

		const filename = path.basename(uri.path);

		let url = `/sap/hana/xs/dt/base/file${uri.path}`;
		if (statOnly) {
			url += '?parts=meta';
		} else {
			url += '?depth=1';
		}

		const sapBackPack: {[key: string]: any} = {};
		const version = uri.query.match(/version=([^&]+)/)?.[1] ?? null;
		if (version != null) {
			sapBackPack['Version'] = Number(version) || undefined;
		}

		const response = await tenant.request({
			method: 'GET',
			url,
			headers: {
				'SapBackPack': JSON.stringify(sapBackPack)
			}
		}).catch((err) => {
			if (err instanceof LoggedOutError) {
				throw vscode.FileSystemError.Unavailable(uri);
			}
			if (err instanceof axios.AxiosError && err.response) {
				if (err.response.status == 404) throw vscode.FileSystemError.FileNotFound(uri);
			}
			throw vscode.FileSystemError.Unavailable(uri);
		});
		if (response.status != 200) {
			throw vscode.FileSystemError.Unavailable(url);
		}

		const contentType: string = getHeaderParameter(response.headers, 'content-type');
		if (contentType.startsWith('application/json')) {
			return this.getEntryFromResponse(response.data);
		} else {
			const file = new SapFile(filename);

			const charset = (contentType.match(/charset=(\S+)/g)?.[1] ?? 'utf-8') as BufferEncoding;

			file.data = Buffer.from(response.data as string, charset);
			file.size = file.data.byteLength;

			return file;
		}
	}

	private getEntryFromResponse(data: any): SapEntry {
		if (data['Directory']) {
			const dir = new SapDirectory(data['Name']);
			const children: any[] = data['Children'] ?? [];
			for (const c in children) {
				const entry = this.getEntryFromResponse(c);
				dir.entries.set(entry.name, entry);
			}
			return dir;
		} else {
			const file = new SapFile(data['Name']);
			return file;
		}
	}

	// Event management

	private _onDidChangeFileEmitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
	private _bufferedEvents: vscode.FileChangeEvent[] = [];
	private _fireSoonHandle?: NodeJS.Timeout;

	readonly onDidChangeFile = this._onDidChangeFileEmitter.event;

	watch(_resource: vscode.Uri): vscode.Disposable {
		// ignore, fires for all changes...
		return new vscode.Disposable(() => { });
	}

	private _fireSoon(...events: vscode.FileChangeEvent[]): void {
		this._bufferedEvents.push(...events);

		if (this._fireSoonHandle) {
			clearTimeout(this._fireSoonHandle);
		}

		this._fireSoonHandle = setTimeout(() => {
			this._onDidChangeFileEmitter.fire(this._bufferedEvents);
			this._bufferedEvents.length = 0;
		}, 5);
	}
}