import * as vscode from 'vscode';
import { SessionExpiredError, errorMessage } from '../core/errors';
import type { LoginStatus } from '../hana/hanaConnection';
import type { Tenant } from '../tenants/tenant';
import type { TenantRegistry } from '../tenants/tenantRegistry';
import { TenantNode } from './nodes';

const STATUS_DESCRIPTIONS: Record<LoginStatus, string> = {
	unchecked: 'connecting...',
	loggedOut: 'logged out',
	loggedIn: '',
	passwordChangeRequired: 'password change required',
	certificateUntrusted: 'certificate not trusted',
	unavailable: 'unavailable'
};

/** Base of the views which have the tenants as roots. */
export abstract class TenantTreeProvider<T extends object> implements vscode.TreeDataProvider<TenantNode | T>, vscode.Disposable {
	private readonly tenantNodes = new WeakMap<Tenant, TenantNode>();
	private readonly changeEmitter = new vscode.EventEmitter<TenantNode | T | undefined>();
	private readonly registryListener: vscode.Disposable;
	readonly onDidChangeTreeData = this.changeEmitter.event;

	constructor(private readonly registry: TenantRegistry) {
		this.registryListener = registry.onDidChange(tenant => this.refresh(tenant && this.tenantNode(tenant)));
	}

	protected abstract getItem(node: T): vscode.TreeItem;
	protected abstract loadChildren(node: TenantNode | T): Promise<T[]>;

	getTreeItem(node: TenantNode | T): vscode.TreeItem {
		return node instanceof TenantNode ? tenantItem(node) : this.getItem(node);
	}

	async getChildren(node?: TenantNode | T): Promise<(TenantNode | T)[]> {
		if (node == null) {
			return this.registry.all.map(tenant => {
				// Not awaited, so that a slow tenant does not hide the others.
				// The item is refreshed by the registry when the status is known.
				void tenant.connection.ensureChecked();
				return this.tenantNode(tenant);
			});
		}
		if (node instanceof TenantNode && node.tenant.connection.status !== 'loggedIn') return [];

		try {
			return await this.loadChildren(node);
		} catch (error) {
			// An expired session is already shown in the tenant item
			if (!(error instanceof SessionExpiredError)) {
				void vscode.window.showErrorMessage(`Could not load the view: ${errorMessage(error)}`);
			}
			return [];
		}
	}

	refresh(node?: TenantNode | T): void {
		this.changeEmitter.fire(node);
	}

	refreshTenant(tenant: Tenant): void {
		this.refresh(this.tenantNode(tenant));
	}

	dispose(): void {
		this.registryListener.dispose();
		this.changeEmitter.dispose();
	}

	private tenantNode(tenant: Tenant): TenantNode {
		let node = this.tenantNodes.get(tenant);
		if (node == null) {
			node = new TenantNode(tenant);
			this.tenantNodes.set(tenant, node);
		}
		return node;
	}
}

function tenantItem(node: TenantNode): vscode.TreeItem {
	const { name, config, baseUrl, connection: { status, user } } = node.tenant;
	const item = new vscode.TreeItem(name, status === 'loggedIn'
		? vscode.TreeItemCollapsibleState.Collapsed
		: vscode.TreeItemCollapsibleState.None);
	item.id = node.uri.toString();
	item.iconPath = new vscode.ThemeIcon(status === 'certificateUntrusted' ? 'warning' : 'database');
	item.description = STATUS_DESCRIPTIONS[status];
	item.contextValue = `tenant.${status}${config.certificate ? '.pinned' : ''}`;
	item.tooltip = [
		`${name} (${baseUrl.origin})`,
		user && `Logged in as ${user}`,
		baseUrl.protocol === 'http:' && 'The connection is not encrypted',
		config.certificate && `Trusted certificate: ${config.certificate.fingerprint256}`
	].filter(Boolean).join('\n');

	const [command, title] = clickCommand(status);
	if (command != null) {
		item.command = { command, title, arguments: [node] };
	}
	return item;
}

function clickCommand(status: LoginStatus): [command: string, title: string] | [undefined, ''] {
	switch (status) {
		case 'loggedOut': return ['sapHanaStudio.login', 'Login'];
		case 'certificateUntrusted': return ['sapHanaStudio.reviewCertificate', 'Review Certificate'];
		case 'passwordChangeRequired':
		case 'unavailable': return ['sapHanaStudio.explorer.refresh', 'Try Again'];
		default: return [undefined, ''];
	}
}
