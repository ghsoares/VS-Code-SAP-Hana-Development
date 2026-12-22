import * as assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { CSV_DELIMITERS, toCsv, toCsvOptions } from '../../src/core/csv';
import { splitSqlScript } from '../../src/core/sqlScript';
import { HanaConnection } from '../../src/hana/hanaConnection';
import { isProbablyCut, SqlApi } from '../../src/hana/sqlApi';
import { renderSqlRun } from '../../src/views/sqlResultsHtml';
import { FakeHana } from '../fakeHana';

const split = (script: string) => splitSqlScript(script).map(({ text }) => text);

describe('SQL script', () => {
	it('splits on semicolons and keeps the positions', () => {
		const script = '-- first; one\nSELECT 1 FROM DUMMY;\n\n  SELECT 2 /* ; */ FROM DUMMY ;; -- end';
		const statements = splitSqlScript(script);
		assert.deepEqual(statements.map(({ text }) => text), ['SELECT 1 FROM DUMMY', 'SELECT 2 /* ; */ FROM DUMMY']);
		statements.forEach(({ text, offset }) => assert.ok(script.startsWith(text, offset)));
	});

	it('ignores semicolons in strings and quoted names', () => {
		assert.deepEqual(split(`SELECT 'it''s; ok', "a;""b" FROM T; SELECT 'open; `), [`SELECT 'it''s; ok', "a;""b" FROM T`, `SELECT 'open; `]);
	});

	it('keeps routines whole', () => {
		const procedure = `CREATE OR REPLACE PROCEDURE P (IN A INT) AS
BEGIN
	DECLARE B INT = CASE WHEN :A = 1 THEN 2 ELSE 3 END;
	IF :A = 1 THEN SELECT 'END;' AS X FROM DUMMY; END IF;
	FOR I IN 1..2 DO BEGIN B = 1; END; END FOR;
	WHILE :B < 3 DO B = :B + 1; END WHILE;
	DELETE FROM T; -- END
END`;
		const block = 'DO BEGIN DELETE FROM T; END';
		assert.deepEqual(split(`${procedure};\n${block};\nALTER PROCEDURE P RECOMPILE;\nDROP PROCEDURE P;SELECT 1 FROM DUMMY`),
			[procedure, block, 'ALTER PROCEDURE P RECOMPILE', 'DROP PROCEDURE P', 'SELECT 1 FROM DUMMY']);
	});

	it('does not confuse other statements with routines', () => {
		assert.deepEqual(split('CREATE TABLE T ("BEGIN" INT); DROP TABLE T'), ['CREATE TABLE T ("BEGIN" INT)', 'DROP TABLE T']);
	});

	it('knows what can change data', () => {
		const kinds = (script: string) => splitSqlScript(script).map(({ type, canChangeData }) => [type, canChangeData]);
		assert.deepEqual(kinds('select 1 from t; (SELECT 1 FROM T) UNION (SELECT 2 FROM T); WITH A AS (SELECT 1 FROM T) SELECT * FROM A'),
			[['SELECT', false], ['SELECT', false], ['SELECT', false]]);
		assert.deepEqual(kinds('SET SCHEMA A; INSERT INTO T VALUES (1); /* SELECT */ DROP TABLE T; call P(?); DO BEGIN END'),
			[['UPDATE', false], ['UPDATE', true], ['UPDATE', true], ['CALL', true], ['UPDATE', true]]);
	});
});

describe('CSV', () => {
	const columns = ['ID', 'A,B'];
	const rows = [['1', 'x;y'], ['2', null], ['3', ''], ['4', 'say "hi"\nbye']];

	it('quotes only what needs it', () => {
		assert.equal(toCsv(columns, rows, { delimiter: ',', rowNumbers: false }),
			'ID,"A,B"\r\n1,x;y\r\n2,\r\n3,""\r\n4,"say ""hi""\nbye"\r\n');
	});

	it('uses another delimiter and row numbers', () => {
		assert.equal(toCsv(columns, rows.slice(0, 2), { delimiter: ';', rowNumbers: true }),
			'ROW_NUMBER;ID;A,B\r\n1;1;"x;y"\r\n2;2;\r\n');
	});

	it('has the same delimiters of the setting, and ignores others', async () => {
		const manifest = JSON.parse(await readFile('package.json', 'utf8')) as {
			contributes: { configuration: { properties: Record<string, { enum?: string[], enumItemLabels?: string[] }> } }
		};
		const setting = manifest.contributes.configuration.properties['sapHanaStudio.sql.csvDelimiter'];
		assert.deepEqual(CSV_DELIMITERS.map(({ value }) => value), setting?.enum);
		assert.deepEqual(CSV_DELIMITERS.map(({ label }) => label), setting?.enumItemLabels);
		assert.deepEqual(toCsvOptions('\t', true), { delimiter: '\t', rowNumbers: true });
		assert.deepEqual(toCsvOptions('abc', 'yes'), { delimiter: ',', rowNumbers: false });
	});
});

describe('SQL execution', () => {
	const csv = { delimiter: ',', rowNumbers: false };
	let server: FakeHana;
	let sql: SqlApi;

	before(async () => {
		server = await FakeHana.start();
		let cookies: Record<string, string> = {};
		const connection = new HanaConnection({
			baseUrl: server.url,
			session: {
				load: () => Promise.resolve(cookies),
				save: saved => { cookies = saved; return Promise.resolve(); },
				clear: () => { cookies = {}; return Promise.resolve(); }
			},
			getPinnedFingerprint: () => undefined,
			onStatusChange: () => { },
			log: { debug: () => { }, warn: () => { } }
		});
		await connection.login('developer', 'p&ss=wörd');
		sql = new SqlApi(connection);
	});
	after(() => server.stop());

	it('sends the same format as the Web IDE', async () => {
		await sql.execute([{ text: `SELECT 1 AS A, 'x' FROM "D"`, type: 'SELECT', line: 2 }], 9999);
		const request = server.requests.at(-1);
		assert.equal(request?.headers['content-type'], 'text/json');
		assert.equal(request?.body, '%7B%22absoluteFunctionName%22:%22sap.hana.ide.common.plugin.catalogsystem.server.common.sqlMultiExecute%22,'
			+ '%22inputObject%22:%7B%22statements%22:%5B%7B%22statement%22:%22SELECT%25201%2520AS%2520A,%2520\'x\'%2520FROM%2520%2522D%2522%22,'
			+ '%22type%22:%22SELECT%22,%22pos%22:%7B%22row%22:2,%22col%22:0%7D%7D%5D,%22maxResultSize%22:9999,%22limitLOBColumnSize%22:99999,'
			+ '%22includePosColumn%22:true,%22measurePerformance%22:false%7D%7D');
	});

	it('keeps special characters', async () => {
		const text = `SELECT '100%', '%20', 'ação\\', '😀+&#' FROM\r\n\tT`;
		await sql.execute([{ text, type: 'SELECT', line: 0 }], 10);
		assert.equal(server.statements.at(-1), text);
	});

	it('reads tables, changes, procedures and errors', async () => {
		const [query, change, call, error] = await sql.execute([
			{ text: 'SELECT', type: 'SELECT', line: 0 },
			{ text: 'INSERT', type: 'UPDATE', line: 1 },
			{ text: 'CALL', type: 'CALL', line: 2 },
			{ text: 'SELECT *\nFROM NOPE', type: 'SELECT', line: 3 }
		], 2);
		const columns = [{ name: 'ID', type: 'INTEGER' }, { name: 'NAME', type: 'NVARCHAR' }];
		const rows = [['1', '<b>&'], ['2', null]];
		assert.deepEqual(query?.tables, [{ columns, rows, totalRows: 3, isLimited: true }]);
		assert.equal(change?.rowsAffected, 1);
		assert.deepEqual(call?.tables, [{ columns, rows, totalRows: undefined, isLimited: true }]);
		assert.deepEqual(call?.outputs?.rows, [['5']]);
		assert.equal(call?.error, undefined);
		assert.deepEqual(error?.error, { message: '(dberror)  259 - invalid table name', position: { line: 4, column: 5 } });
	});

	it('does not take an unknown answer as a success', async () => {
		const [result] = await sql.execute([{ text: 'INSERT', type: 'UPDATE', line: 0 }], 1);
		assert.equal(result?.error, undefined);
		const broken = new SqlApi({ requestJson: () => Promise.resolve({ responses: [{ result: {} }] }) } as unknown as HanaConnection);
		assert.ok((await broken.execute([{ text: 'INSERT', type: 'UPDATE', line: 0 }], 1))[0]?.error);
		await assert.rejects(broken.execute([], 1));
	});

	it('detects values cut by the server', () => {
		const lob = { name: 'A', type: 'NCLOB' };
		assert.ok(isProbablyCut(lob, 'a'.repeat(99_999)));
		assert.ok(!isProbablyCut(lob, 'a'.repeat(99_998)));
		assert.ok(!isProbablyCut({ name: 'A', type: 'NVARCHAR' }, 'a'.repeat(200_000)));
	});

	it('links long values to the command which opens them', () => {
		const table = { columns: [{ name: 'A', type: 'NCLOB' }], rows: [['short'], ['x'.repeat(5000)]], isLimited: false };
		const html = renderSqlRun({ tenantName: 'DEV', finishedAt: new Date(), statements: [{ text: 'SELECT', result: { tables: [table], hasUnknownOutput: false } }], csv }, 'n');
		const links = [...html.matchAll(/command:sapHanaStudio\.sql\.showValue\?([^"]+)"/g)].map(([, query = '']) => JSON.parse(decodeURIComponent(query)) as unknown);
		assert.deepEqual(links, [[{ statement: 0, table: 0, row: 1, column: 0 }]]);
		assert.ok(!html.includes('x'.repeat(1001)));
	});

	it('selects the default CSV options, and the link has them too', () => {
		const table = { columns: [{ name: 'A', type: 'INTEGER' }], rows: [['1']], isLimited: false };
		const html = renderSqlRun({
			tenantName: 'DEV', finishedAt: new Date(), csv: { delimiter: '\t', rowNumbers: true },
			statements: [{ text: 'SELECT', result: { tables: [table], hasUnknownOutput: false } }]
		}, 'n');
		const [, query = ''] = /command:sapHanaStudio\.sql\.exportCsv\?([^"]+)"/.exec(html) ?? [];
		assert.deepEqual(JSON.parse(decodeURIComponent(query)), [{ statement: 0, table: 0, delimiter: '\t', rowNumbers: true }]);
		assert.deepEqual(html.match(/<option [^>]* selected>[^<]*/g), ['<option value="\t" selected>Tab']);
		assert.ok(html.includes('<input type="checkbox" checked>'));
	});

	it('escapes what comes from the database', async () => {
		const [result] = await sql.execute([{ text: 'SELECT', type: 'SELECT', line: 0 }], 10);
		assert.ok(result);
		const html = renderSqlRun({ tenantName: '<i>', finishedAt: new Date(), statements: [{ text: 'SELECT "<u>"', result }], csv }, 'n');
		assert.ok(html.includes('<td>&#60;b&#62;&#38;</td>'));
		assert.ok(html.includes('<td class="null">NULL</td>'));
		assert.ok(!/<[biu]>/.test(html));
	});
});
