import * as vscode from 'vscode';
import type { Tenant } from '../tenants/tenant';
import type { TenantRegistry } from '../tenants/tenantRegistry';

/**
 * What is known about the editors used to run SQL: the tenant of each one, shown in the status bar,
 * and the errors of the last execution. It is not persisted, so that nobody runs a statement on a
 * tenant chosen long ago.
 */
export class SqlEditors implements vscode.Disposable {
	private readonly tenants = new Map<vscode.TextDocument, Tenant>();
	private readonly diagnostics = vscode.languages.createDiagnosticCollection('SAP HANA SQL');
	private readonly statusBar = vscode.window.createStatusBarItem('sapHanaStudio.sqlTenant', vscode.StatusBarAlignment.Right, 100);
	private readonly subscriptions: vscode.Disposable[];

	constructor(private readonly registry: TenantRegistry) {
		this.statusBar.name = 'SAP HANA SQL Tenant';
		this.statusBar.command = 'sapHanaStudio.sql.selectTenant';
		this.subscriptions = [
			this.diagnostics,
			this.statusBar,
			registry.onDidChange(() => this.updateStatusBar()),
			vscode.window.onDidChangeActiveTextEditor(() => this.updateStatusBar()),
			vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
				if (contentChanges.length > 0) this.diagnostics.delete(document.uri);
			}),
			// Also fired when the language changes, followed by an open event
			vscode.workspace.onDidCloseTextDocument(document => {
				this.diagnostics.delete(document.uri);
				if (document.isClosed) this.tenants.delete(document);
			}),
			vscode.workspace.onDidOpenTextDocument(() => this.updateStatusBar())
		];
		this.updateStatusBar();
	}

	/** The tenant chosen for a document, unless it was deleted. */
	getTenant(document: vscode.TextDocument): Tenant | undefined {
		const tenant = this.tenants.get(document);
		return tenant != null && this.registry.get(tenant.name) === tenant ? tenant : undefined;
	}

	setTenant(document: vscode.TextDocument, tenant: Tenant): void {
		this.tenants.set(document, tenant);
		this.updateStatusBar();
	}

	setErrors(document: vscode.TextDocument, errors: vscode.Diagnostic[]): void {
		this.diagnostics.set(document.uri, errors);
	}

	dispose(): void {
		this.subscriptions.forEach(subscription => { subscription.dispose(); });
	}

	private updateStatusBar(): void {
		const document = vscode.window.activeTextEditor?.document;
		const tenant = document && this.getTenant(document);
		if (tenant == null && document?.languageId !== 'sql') {
			this.statusBar.hide();
			return;
		}
		this.statusBar.text = `$(database) ${tenant?.name ?? 'Select SQL Tenant'}`;
		this.statusBar.tooltip = tenant == null
			? 'Select the tenant where the SQL of this editor runs'
			: `The SQL of this editor runs on ${tenant.name} (${tenant.baseUrl.host})`;
		this.statusBar.show();
	}
}
