import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { sqlCommands } from '../../src/commands/sqlCommands';
import type { Tenant } from '../../src/tenants/tenant';
import { TenantRegistry } from '../../src/tenants/tenantRegistry';
import { SqlEditors } from '../../src/views/sqlEditors';
import type { SqlRun } from '../../src/views/sqlResultsHtml';
import { SqlResultsPanel } from '../../src/views/sqlResultsPanel';
import { FakeHana } from '../fakeHana';

suite('SQL', () => {
	let server: FakeHana;
	let tenant: Tenant;
	let sqlEditors: SqlEditors;
	let runSql: (uri?: unknown) => unknown;
	const runs: SqlRun[] = [];
	const warnings: string[] = [];
	let answer: string | undefined;
	const sqlResults = new SqlResultsPanel();
	const { showWarningMessage } = vscode.window;

	suiteSetup(async () => {
		server = await FakeHana.start();
		const state = new Map<string, unknown>();
		const secrets = new Map<string, string>();
		const registry = new TenantRegistry(
			{
				keys: () => [...state.keys()],
				get: <T>(key: string) => state.get(key) as T,
				update: (key: string, value: unknown) => { state.set(key, value); return Promise.resolve(); }
			},
			{
				onDidChange: new vscode.EventEmitter<vscode.SecretStorageChangeEvent>().event,
				keys: () => Promise.resolve([...secrets.keys()]),
				get: key => Promise.resolve(secrets.get(key)),
				store: (key, value) => { secrets.set(key, value); return Promise.resolve(); },
				delete: key => { secrets.delete(key); return Promise.resolve(); }
			},
			{ debug: () => { }, warn: () => { } }
		);
		tenant = await registry.add({ name: 'DEV', baseUrl: server.url.origin });
		await tenant.connection.login('developer', 'p&ss=wörd');

		sqlEditors = new SqlEditors(registry);
		const show = sqlResults.show.bind(sqlResults);
		sqlResults.show = run => { runs.push(run); show(run); };
		runSql = sqlCommands({ registry, sqlEditors, sqlResults })['sapHanaStudio.sql.run'] ?? assert.fail();
		Object.assign(vscode.window, {
			showWarningMessage: (message: string) => { warnings.push(message); return Promise.resolve(answer); }
		});
	});
	setup(() => {
		runs.length = 0;
		warnings.length = 0;
		server.statements.length = 0;
		answer = undefined;
	});
	suiteTeardown(async () => {
		Object.assign(vscode.window, { showWarningMessage });
		sqlEditors.dispose();
		sqlResults.dispose();
		await server.stop();
	});

	async function open(content: string): Promise<vscode.TextEditor> {
		const document = await vscode.workspace.openTextDocument({ language: 'sql', content });
		const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
		sqlEditors.setTenant(document, tenant);
		return editor;
	}

	const errorsOf = ({ document }: vscode.TextEditor) => vscode.languages.getDiagnostics(document.uri)
		.map(({ range }) => [range.start.line, document.getText(range)]);

	test('runs the script and marks the errors', async () => {
		const editor = await open('SELECT 1 FROM DUMMY;\n\nSELECT *\nFROM NOPE;  SELECT * FROM NOPE;');
		await runSql(editor.document.uri);
		assert.deepEqual(warnings, []);
		assert.equal(runs[0]?.tenantName, 'DEV');
		assert.equal(runs[0].statements.length, 3);
		assert.deepEqual(errorsOf(editor), [[3, 'NOPE'], [3, 'NOPE']]);
		const starts = vscode.languages.getDiagnostics(editor.document.uri).map(({ range }) => range.start.character);
		assert.deepEqual(starts.sort((a, b) => a - b), [5, 26]);

		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), ' '));
		assert.deepEqual(errorsOf(editor), []);
	});

	test('runs only the selection', async () => {
		const editor = await open('DELETE FROM T;\nSELECT 1 FROM DUMMY;');
		editor.selection = new vscode.Selection(1, 0, 1, 20);
		await runSql();
		assert.deepEqual(server.statements, ['SELECT 1 FROM DUMMY']);
	});

	test('only changes data after a confirmation', async () => {
		await open('DELETE FROM T');
		await runSql();
		assert.deepEqual(warnings, [`Run a statement which can change 'DEV'?`]);
		assert.deepEqual(server.statements, []);
		assert.equal(runs.length, 0);

		answer = 'Run';
		await runSql();
		assert.deepEqual(server.statements, ['DELETE FROM T']);
		assert.equal(runs[0]?.statements[0]?.result.rowsAffected, 1);
	});
});
