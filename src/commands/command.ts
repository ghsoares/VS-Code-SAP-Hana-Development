import * as vscode from 'vscode';
import { CertificateError, errorMessage } from '../core/errors';
import type { RepositoryFileSystem } from '../fileSystem/repositoryFileSystem';
import type { Tenant } from '../tenants/tenant';
import type { TenantRegistry } from '../tenants/tenantRegistry';
import type { ChangelistTreeProvider } from '../views/changelistTree';
import type { RepositoryTreeProvider } from '../views/repositoryTree';
import type { SqlEditors } from '../views/sqlEditors';
import type { SqlResultsPanel } from '../views/sqlResultsPanel';
import type { SqlValues } from '../views/sqlValues';

/** What the commands work with. */
export interface Services {
	registry: TenantRegistry;
	fileSystem: RepositoryFileSystem;
	repositoryTree: RepositoryTreeProvider;
	changelistTree: ChangelistTreeProvider;
	sqlEditors: SqlEditors;
	sqlResults: SqlResultsPanel;
	sqlValues: SqlValues;
	log: vscode.LogOutputChannel;
}

/** Each area (tenants, files...) provides its commands as a map from ID to handler. */
export type CommandHandlers = Record<string, (node?: unknown, selection?: unknown) => unknown>;

export function registerCommands(services: Services, handlers: CommandHandlers): vscode.Disposable[] {
	return Object.entries(handlers).map(([id, handler]) =>
		vscode.commands.registerCommand(id, async (node?: unknown, selection?: unknown) => {
			try {
				await handler(node, selection);
			} catch (error) {
				services.log.error(`${id}: ${errorMessage(error)}`);
				const hint = error instanceof CertificateError ? ' Select the tenant in the explorer to review its certificate.' : '';
				void vscode.window.showErrorMessage(errorMessage(error) + hint);
			}
		})
	);
}

/** Checks the argument of a command, as any extension can execute it with anything. */
export function expectNode<T>(node: unknown, type: new (...args: never[]) => T): T {
	if (!(node instanceof type)) {
		throw new Error('This command must be used from the SAP HANA Studio view');
	}
	return node;
}

export async function requireLogin(tenant: Tenant): Promise<void> {
	if (await tenant.connection.ensureChecked() !== 'loggedIn') {
		throw new Error(`Log in to tenant '${tenant.name}' first`);
	}
}
