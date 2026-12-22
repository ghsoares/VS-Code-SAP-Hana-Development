import * as assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { CommandHandlers } from '../../src/commands/command';
import { sqlCommands } from '../../src/commands/sqlCommands';
import type { Tenant } from '../../src/tenants/tenant';
import { TenantRegistry } from '../../src/tenants/tenantRegistry';
import { SqlEditors } from '../../src/views/sqlEditors';
import type { SqlRun } from '../../src/views/sqlResultsHtml';
import { SqlResultsPanel } from '../../src/views/sqlResultsPanel';
import { SqlValues } from '../../src/views/sqlValues';
import { FakeHana } from '../fakeHana';

suite('SQL', () => {
	let server: FakeHana;
	let tenant: Tenant;
	let sqlEditors: SqlEditors;
	let commands: CommandHandlers;
	let sqlValues: SqlValues;
	const run = (name: string, argument?: unknown) => (commands[`sapHanaStudio.sql.${name}`] ?? assert.fail())(argument);
	const runSql = (uri?: unknown) => run('run', uri);
	const runs: SqlRun[] = [];
	const warnings: string[] = [];
	let answer: string | undefined;
	const sqlResults = new SqlResultsPanel();
	const { showWarningMessage, showSaveDialog } = vscode.window;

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
		sqlValues = new SqlValues();
		commands = sqlCommands({ registry, sqlEditors, sqlResults, sqlValues });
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
		Object.assign(vscode.window, { showWarningMessage, showSaveDialog });
		sqlValues.dispose();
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

	test('opens a whole value as a read-only document', async () => {
		await open('SELECT 1 FROM DUMMY');
		await runSql();
		await run('showValue', { statement: 0, table: 0, row: 0, column: 1 });
		const document = vscode.window.activeTextEditor?.document;
		assert.equal(document?.getText(), '<b>&');
		assert.equal(document.isUntitled, false);
		assert.equal(document.uri.path, '/NAME (row 1)');
		await assert.rejects(Promise.resolve(run('showValue', { statement: 0, table: 5, row: 0, column: 1 })));
	});

	test('exports as CSV with the options of each result', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'hana-csv-'));
		const file = join(folder, 'out.csv');
		const configuration = () => vscode.workspace.getConfiguration('sapHanaStudio');
		const set = async (delimiter?: string, rowNumbers?: boolean, maxRows?: number) => {
			await configuration().update('sql.csvDelimiter', delimiter, vscode.ConfigurationTarget.Global);
			await configuration().update('sql.csvRowNumbers', rowNumbers, vscode.ConfigurationTarget.Global);
			await configuration().update('sql.maxRows', maxRows, vscode.ConfigurationTarget.Global);
		};
		let target: vscode.Uri | undefined;
		Object.assign(vscode.window, { showSaveDialog: () => Promise.resolve(target) });
		try {
			await open('SELECT 1 FROM DUMMY');
			await runSql();
			assert.deepEqual(runs[0]?.csv, { delimiter: ',', rowNumbers: false });
			const position = { statement: 0, table: 0 };
			await run('exportCsv', { ...position, ...runs[0].csv });
			await assert.rejects(readFile(file), { code: 'ENOENT' });

			target = vscode.Uri.file(file);
			await run('exportCsv', { ...position, ...runs[0].csv });
			assert.equal(await readFile(file, 'utf8'), 'ID,NAME\r\n1,<b>&\r\n2,\r\n3,c\r\n');
			assert.deepEqual(warnings, []);

			await set(';', true, 2);
			await runSql(vscode.window.activeTextEditor?.document.uri);
			assert.deepEqual(runs[1]?.csv, { delimiter: ';', rowNumbers: true });
			// What was selected in the results is used instead of the settings
			await run('exportCsv', { ...position, delimiter: '|', rowNumbers: true });
			assert.equal(await readFile(file, 'utf8'), 'ROW_NUMBER|ID|NAME\r\n1|1|<b>&\r\n2|2|\r\n');
			await assert.rejects(Promise.resolve(run('exportCsv', { statement: 0, table: 5 })));
			assert.deepEqual(warnings, ['Exported 2 rows. The query has 3 rows, but only these were read.']);
		} finally {
			await set();
			await rm(folder, { recursive: true });
		}
	});
});
