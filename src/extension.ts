import * as vscode from 'vscode';
import { changelistCommands } from './commands/changelistCommands';
import { registerCommands, type Services } from './commands/command';
import { compareCommands } from './commands/compareCommands';
import { fileCommands } from './commands/fileCommands';
import { sqlCommands } from './commands/sqlCommands';
import { tenantCommands } from './commands/tenantCommands';
import { RepositoryFileSystem } from './fileSystem/repositoryFileSystem';
import { SCHEME } from './fileSystem/uris';
import { TenantRegistry } from './tenants/tenantRegistry';
import { ChangelistTreeProvider } from './views/changelistTree';
import { InactiveDecorationProvider, RepositoryTreeProvider } from './views/repositoryTree';
import { SqlEditors } from './views/sqlEditors';
import { SqlResultsPanel } from './views/sqlResultsPanel';
import { SqlValues } from './views/sqlValues';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const log = vscode.window.createOutputChannel('SAP HANA Studio', { log: true });
	const registry = new TenantRegistry(context.globalState, context.secrets, log);
	await registry.load();

	const fileSystem = new RepositoryFileSystem(registry);
	const repositoryTree = new RepositoryTreeProvider(registry);
	const changelistTree = new ChangelistTreeProvider(registry);
	const sqlEditors = new SqlEditors(registry);
	const sqlResults = new SqlResultsPanel();
	const sqlValues = new SqlValues();
	const services: Services = { registry, fileSystem, repositoryTree, changelistTree, sqlEditors, sqlResults, sqlValues, log };

	context.subscriptions.push(
		log,
		registry,
		fileSystem,
		repositoryTree,
		changelistTree,
		sqlEditors,
		sqlResults,
		sqlValues,
		vscode.workspace.registerFileSystemProvider(SCHEME, fileSystem, { isCaseSensitive: true }),
		vscode.window.registerFileDecorationProvider(new InactiveDecorationProvider(SCHEME)),
		vscode.window.createTreeView('sapHanaStudioExplorer', { treeDataProvider: repositoryTree, canSelectMany: true }),
		vscode.window.createTreeView('sapHanaStudioChangelists', { treeDataProvider: changelistTree }),
		vscode.workspace.onDidSaveTextDocument(document => repositoryTree.refreshFile(document.uri)),
		...registerCommands(services, {
			...tenantCommands(services),
			...fileCommands(services),
			...compareCommands(services),
			...changelistCommands(services),
			...sqlCommands(services)
		})
	);
}
