import * as vscode from 'vscode';
import { splitSqlScript, type SqlStatement } from '../core/sqlScript';
import type { SqlError } from '../hana/sqlApi';
import type { Tenant } from '../tenants/tenant';
import { confirm, pickTenant, withProgress } from '../ui/prompts';
import { summarizeSql } from '../views/sqlResultsHtml';
import { requireLogin, type CommandHandlers, type Services } from './command';

const DEFAULT_MAX_ROWS = 1000;
const MAX_LISTED_STATEMENTS = 10;

export function sqlCommands({ registry, sqlEditors, sqlResults }: Pick<Services, 'registry' | 'sqlEditors' | 'sqlResults'>): CommandHandlers {
	async function selectTenant(document: vscode.TextDocument): Promise<Tenant | undefined> {
		if (registry.all.length === 0) throw new Error('Add a tenant first');
		const tenant = await pickTenant('Tenant where the SQL of this editor runs', registry.all);
		if (tenant != null) sqlEditors.setTenant(document, tenant);
		return tenant;
	}

	return {
		'sapHanaStudio.sql.selectTenant': async uri => {
			await selectTenant(expectEditor(uri).document);
		},

		'sapHanaStudio.sql.run': async uri => {
			const { document, selections } = expectEditor(uri);
			// Read before the prompts, as the editor can change while they are open
			const { version } = document;
			const statements = readStatements(document, selections);
			if (statements.length === 0) throw new Error('There is no SQL to run');

			const tenant = sqlEditors.getTenant(document) ?? await selectTenant(document);
			if (tenant == null) return;
			await requireLogin(tenant);
			if (!await confirmChanges(tenant, statements)) return;

			sqlEditors.setErrors(document, []);
			const maxRows = vscode.workspace.getConfiguration('sapHanaStudio').get('sql.maxRows', DEFAULT_MAX_ROWS);
			const results = await withProgress(`Running SQL on '${tenant.name}'...`, () => tenant.sql.execute(
				statements.map(({ text, type, start }) => ({ text, type, line: start.line })),
				maxRows
			));

			if (document.version === version && !document.isClosed) {
				sqlEditors.setErrors(document, results.flatMap(({ error }, index) => {
					const statement = statements[index];
					return error == null || statement == null ? [] : [toDiagnostic(document, statement, error)];
				}));
			}
			sqlResults.show({
				tenantName: tenant.name,
				finishedAt: new Date(),
				statements: results.map((result, index) => ({ text: statements[index]?.text ?? '', result }))
			});
		}
	};
}

type LocatedStatement = SqlStatement & { start: vscode.Position };

/** The buttons of an editor give its URI, which may not be the one of the active editor. */
function expectEditor(uri: unknown): vscode.TextEditor {
	const active = vscode.window.activeTextEditor;
	const editor = uri instanceof vscode.Uri && active?.document.uri.toString() !== uri.toString()
		? vscode.window.visibleTextEditors.find(({ document }) => document.uri.toString() === uri.toString())
		: active;
	if (editor == null) throw new Error('Open an editor with SQL first');
	return editor;
}

/** Reads the selected statements, or all of them if nothing is selected. */
function readStatements(document: vscode.TextDocument, selections: readonly vscode.Selection[]): LocatedStatement[] {
	const selected = selections.filter(selection => !selection.isEmpty).sort((a, b) => a.start.compareTo(b.start));
	const ranges = selected.length > 0 ? selected : [undefined];
	return ranges.flatMap(range => {
		const base = range == null ? 0 : document.offsetAt(range.start);
		return splitSqlScript(document.getText(range)).map(statement => ({
			...statement,
			start: document.positionAt(base + statement.offset)
		}));
	});
}

async function confirmChanges(tenant: Tenant, statements: readonly SqlStatement[]): Promise<boolean> {
	const changes = statements.filter(statement => statement.canChangeData);
	if (changes.length === 0) return true;

	const listed = changes.slice(0, MAX_LISTED_STATEMENTS).map(({ text }) => `• ${summarizeSql(text)}`);
	if (changes.length > listed.length) listed.push(`...and ${changes.length - listed.length} more`);
	if (statements.length > 1) {
		listed.push('', 'If a statement fails, the next ones are still executed.');
	}
	return confirm(
		`Run ${changes.length === 1 ? 'a statement' : `${changes.length} statements`} which can change '${tenant.name}'?`,
		'Run',
		listed.join('\n')
	);
}

function toDiagnostic(document: vscode.TextDocument, { text, start }: LocatedStatement, { message, position }: SqlError): vscode.Diagnostic {
	const offset = document.offsetAt(start);
	let range = new vscode.Range(start, document.positionAt(offset + text.length));
	if (position != null) {
		const column = position.column + (position.line === start.line ? start.character : 0);
		const errorStart = new vscode.Position(Math.max(0, position.line), Math.max(0, column));
		const word = range.contains(errorStart) ? document.getWordRangeAtPosition(errorStart) : undefined;
		// Without a word there, the whole statement is marked
		range = word ?? range;
	}
	const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
	diagnostic.source = 'SAP HANA';
	return diagnostic;
}
