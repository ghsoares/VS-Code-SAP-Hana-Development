import type * as vscode from 'vscode';
import { joinPath } from '../core/repositoryPath';
import { repositoryUri } from '../fileSystem/uris';
import type { Changelist } from '../hana/changeApi';
import type { Tenant } from '../tenants/tenant';

/** Elements of the tree views, which are also the arguments of the commands in their menus. */

export class TenantNode {
	readonly path = '';
	readonly uri: vscode.Uri;

	constructor(readonly tenant: Tenant) {
		this.uri = repositoryUri(tenant.name);
	}
}

export class PackageNode {
	private static lastId = 0;
	/** Different for each instance: VS Code only keeps a package open while its ID is the same. */
	readonly id = `package-${++PackageNode.lastId}`;
	readonly tenant: Tenant;
	readonly path: string;
	readonly uri: vscode.Uri;

	constructor(readonly parent: TenantNode | PackageNode, readonly name: string) {
		this.tenant = parent.tenant;
		this.path = joinPath(parent.path, name);
		this.uri = repositoryUri(this.tenant.name, this.path);
	}
}

export class FileNode {
	readonly tenant: Tenant;
	readonly path: string;
	readonly uri: vscode.Uri;

	constructor(readonly parent: TenantNode | PackageNode, readonly name: string, readonly isActive: boolean) {
		this.tenant = parent.tenant;
		this.path = joinPath(parent.path, name);
		this.uri = repositoryUri(this.tenant.name, this.path);
	}
}

export class ChangelistNode {
	readonly tenant: Tenant;

	constructor(readonly parent: TenantNode, readonly changelist: Changelist) {
		this.tenant = parent.tenant;
	}
}

export type RepositoryNode = TenantNode | PackageNode | FileNode;
export type ChangesNode = TenantNode | ChangelistNode;
