import { CSV_DELIMITERS, type CsvOptions } from '../core/csv';
import { isProbablyCut, MAX_LOB_SIZE, type SqlColumn, type SqlResult, type SqlTable } from '../hana/sqlApi';

export interface SqlRun {
	tenantName: string;
	finishedAt: Date;
	statements: { text: string, result: SqlResult }[];
	/** Options which are selected at first for every table. */
	csv: CsvOptions;
}

/** Position of a table, or of one of its values, in the results. */
export interface SqlTablePosition {
	statement: number;
	table: number;
}
/** What the export command receives. */
export interface CsvExport extends SqlTablePosition, CsvOptions { }
export interface SqlValuePosition extends SqlTablePosition {
	row: number;
	column: number;
}

export const SHOW_VALUE_COMMAND = 'sapHanaStudio.sql.showValue';
export const EXPORT_CSV_COMMAND = 'sapHanaStudio.sql.exportCsv';
export const CSV_SETTINGS_COMMAND = 'sapHanaStudio.sql.csvSettings';

/** Very long values would make the page slow. */
const MAX_CELL_LENGTH = 1000;
/** Longer values may not fit in the width of a cell, so they can be opened. */
const MAX_VISIBLE_LENGTH = 60;
const MAX_STATEMENT_LENGTH = 200;

const STYLE = `
	body { padding: 0 16px 16px; }
	h2 { font: var(--vscode-editor-font-size) var(--vscode-editor-font-family); font-weight: bold; margin: 24px 0 4px; }
	p { margin: 4px 0; }
	.info { color: var(--vscode-descriptionForeground); }
	.warning { color: var(--vscode-editorWarning-foreground); }
	.error { color: var(--vscode-errorForeground); white-space: pre-wrap; }
	.csv { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
	.csv label { display: inline-flex; align-items: center; gap: 4px; }
	select { color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border); padding: 2px; }
	input { accent-color: var(--vscode-button-background); margin: 0; }
	.table { overflow: auto; max-height: 70vh; margin-top: 8px; }
	table { border-collapse: collapse; font: var(--vscode-editor-font-size) var(--vscode-editor-font-family); }
	th, td { border: 1px solid var(--vscode-panel-border); padding: 2px 8px; text-align: left; white-space: pre; }
	th { position: sticky; top: 0; background: var(--vscode-editorWidget-background); }
	td { max-width: 600px; overflow: hidden; text-overflow: ellipsis; }
	a { color: var(--vscode-textLink-foreground); text-decoration: none; }
	.null { color: var(--vscode-descriptionForeground); font-style: italic; }
`;

/**
 * Puts the selected options in the link which exports each table.
 * They are kept by VS Code because the page is loaded again after its tab was hidden, but not for the next results.
 */
const SCRIPT = `
	const vscode = acquireVsCodeApi();
	const run = document.body.dataset.run;
	const state = vscode.getState();
	const choices = state?.run === run ? state.choices : {};
	document.querySelectorAll('.csv').forEach((csv, index) => {
		const delimiter = csv.querySelector('select');
		const rowNumbers = csv.querySelector('input');
		const link = csv.querySelector('a');
		const [command, query] = link.getAttribute('href').split('?');
		const [initial] = JSON.parse(decodeURIComponent(query));
		const apply = options => {
			link.href = command + '?' + encodeURIComponent(JSON.stringify([{ ...initial, ...options }]));
		};
		if (choices[index] != null) {
			delimiter.value = choices[index].delimiter;
			rowNumbers.checked = choices[index].rowNumbers;
			apply(choices[index]);
		}
		csv.addEventListener('change', () => {
			choices[index] = { delimiter: delimiter.value, rowNumbers: rowNumbers.checked };
			vscode.setState({ run, choices });
			apply(choices[index]);
		});
	});
`;

/**
 * Page with the results. Every value of the database is escaped, and the only script allowed is the one above.
 * The nonce must be another one for each run, and also identifies it.
 */
export function renderSqlRun(run: SqlRun, nonce: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
	<title>SQL results</title>
	<style nonce="${nonce}">${STYLE}</style>
</head>
<body data-run="${nonce}">
	<p>Tenant <strong>${escapeHtml(run.tenantName)}</strong> <span class="info">at ${escapeHtml(run.finishedAt.toLocaleTimeString())}</span></p>
	${run.statements.map(({ text, result }, statement) => `<section><h2>${escapeHtml(summarizeSql(text))}</h2>${renderResult(result, statement, run.csv)}</section>`).join('\n')}
	<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

/** Every table of a result, as numbered by SqlTablePosition. */
export function tablesOf(result: SqlResult): SqlTable[] {
	return result.outputs == null ? result.tables : [...result.tables, result.outputs];
}

/** The beginning of a statement, in a single line. */
export function summarizeSql(text: string): string {
	return truncate(text.replace(/\s+/g, ' '), MAX_STATEMENT_LENGTH);
}

function renderResult(result: SqlResult, statement: number, csv: CsvOptions): string {
	if (result.error != null) return `<p class="error">${escapeHtml(result.error.message)}</p>`;

	const time = result.milliseconds == null ? '' : ` (${result.milliseconds} ms)`;
	const parts = tablesOf(result).map((table, index) =>
		(table === result.outputs ? '<p>Output parameters</p>' : renderCount(table)) + renderTable(table, { statement, table: index }, csv));
	if (result.rowsAffected != null) {
		parts.push(`<p>${result.rowsAffected} rows affected${time}</p>`);
	} else {
		parts.push(`<p class="info">Executed${time}</p>`);
	}
	if (result.hasUnknownOutput) {
		parts.push('<p class="warning">The procedure also returned output tables, which cannot be shown yet.</p>');
	}
	return parts.join('');
}

function renderTable(table: SqlTable, position: SqlTablePosition, csv: CsvOptions): string {
	const header = table.columns.map(({ name, type }) => `<th title="${escapeHtml(type)}">${escapeHtml(name)}</th>`).join('');
	const rows = table.rows.map((values, row) => {
		const cells = values.map((value, column) => renderCell(value, table.columns[column], { ...position, row, column }));
		return `<tr>${cells.join('')}</tr>`;
	}).join('');
	return `${renderCsvExport({ ...position, ...csv })}<div class="table"><table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderCsvExport(csv: CsvExport): string {
	const delimiters = CSV_DELIMITERS.map(({ value, label }) =>
		`<option value="${escapeHtml(value)}"${value === csv.delimiter ? ' selected' : ''}>${escapeHtml(label)}</option>`);
	return `<div class="csv">
		${commandLink(EXPORT_CSV_COMMAND, 'Export as CSV', csv)}
		<label>Delimiter <select>${delimiters.join('')}</select></label>
		<label><input type="checkbox"${csv.rowNumbers ? ' checked' : ''}> Row numbers</label>
		${commandLink(CSV_SETTINGS_COMMAND, 'Defaults', undefined, 'Change the options which are selected at first')}
	</div>`;
}

function renderCount({ rows, totalRows, isLimited }: SqlTable): string {
	if (!isLimited) return `<p class="info">${rows.length} rows</p>`;
	const total = totalRows == null ? 'there may be more' : `of ${totalRows}`;
	return `<p class="warning">First ${rows.length} rows, ${total}. The limit is in the setting sapHanaStudio.sql.maxRows.</p>`;
}

function renderCell(value: string | null, column: SqlColumn | undefined, position: SqlValuePosition): string {
	if (value == null) return '<td class="null">NULL</td>';
	const warning = isProbablyCut(column, value)
		? `<span class="warning" title="Probably cut by the server, which returns up to ${MAX_LOB_SIZE} characters">⚠</span> `
		: '';
	// Before the value, because the end of a long one is not visible
	const link = value.length > MAX_VISIBLE_LENGTH || /[\r\n]/.test(value) ? `${commandLink(SHOW_VALUE_COMMAND, '⤢', position, 'Open the whole value')} ` : '';
	return `<td>${warning}${link}${escapeHtml(truncate(value, MAX_CELL_LENGTH))}</td>`;
}

/** Links to commands work without scripts. The panel only allows the ones used here. */
function commandLink(command: string, label: string, argument?: object, title = label): string {
	const query = argument == null ? '' : `?${encodeURIComponent(JSON.stringify([argument]))}`;
	return `<a href="command:${command}${query}" title="${escapeHtml(title)}">${escapeHtml(label)}</a>`;
}

function truncate(text: string, length: number): string {
	return text.length > length ? `${text.slice(0, length)}…` : text;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}
