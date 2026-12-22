import type { SqlResult, SqlTable } from '../hana/sqlApi';

export interface SqlRun {
	tenantName: string;
	finishedAt: Date;
	statements: { text: string, result: SqlResult }[];
}

/** Very long values would make the page slow. */
const MAX_CELL_LENGTH = 1000;
const MAX_STATEMENT_LENGTH = 200;

const STYLE = `
	body { padding: 0 16px 16px; }
	h2 { font: var(--vscode-editor-font-size) var(--vscode-editor-font-family); font-weight: bold; margin: 24px 0 4px; }
	p { margin: 4px 0; }
	.info { color: var(--vscode-descriptionForeground); }
	.warning { color: var(--vscode-editorWarning-foreground); }
	.error { color: var(--vscode-errorForeground); white-space: pre-wrap; }
	.table { overflow: auto; max-height: 70vh; margin-top: 8px; }
	table { border-collapse: collapse; font: var(--vscode-editor-font-size) var(--vscode-editor-font-family); }
	th, td { border: 1px solid var(--vscode-panel-border); padding: 2px 8px; text-align: left; white-space: pre; }
	th { position: sticky; top: 0; background: var(--vscode-editorWidget-background); }
	td { max-width: 600px; overflow: hidden; text-overflow: ellipsis; }
	.null { color: var(--vscode-descriptionForeground); font-style: italic; }
`;

/** Static page with the results: scripts are not allowed, and every value of the database is escaped. */
export function renderSqlRun(run: SqlRun, nonce: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'">
	<title>SQL results</title>
	<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
	<p>Tenant <strong>${escapeHtml(run.tenantName)}</strong> <span class="info">at ${escapeHtml(run.finishedAt.toLocaleTimeString())}</span></p>
	${run.statements.map(({ text, result }) => `<section><h2>${escapeHtml(summarizeSql(text))}</h2>${renderResult(result)}</section>`).join('\n')}
</body>
</html>`;
}

/** The beginning of a statement, in a single line. */
export function summarizeSql(text: string): string {
	return truncate(text.replace(/\s+/g, ' '), MAX_STATEMENT_LENGTH);
}

function renderResult(result: SqlResult): string {
	if (result.error != null) return `<p class="error">${escapeHtml(result.error.message)}</p>`;

	const time = result.milliseconds == null ? '' : ` (${result.milliseconds} ms)`;
	const parts = [
		...result.tables.map(table => renderTable(table, true)),
		...(result.outputs == null ? [] : ['<p>Output parameters</p>', renderTable(result.outputs, false)])
	];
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

function renderTable(table: SqlTable, showCount: boolean): string {
	const header = table.columns.map(({ name, type }) => `<th title="${escapeHtml(type)}">${escapeHtml(name)}</th>`).join('');
	const rows = table.rows.map(row => `<tr>${row.map(renderCell).join('')}</tr>`).join('');
	const count = showCount ? renderCount(table) : '';
	return `${count}<div class="table"><table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderCount({ rows, totalRows, isLimited }: SqlTable): string {
	if (!isLimited) return `<p class="info">${rows.length} rows</p>`;
	const total = totalRows == null ? 'there may be more' : `of ${totalRows}`;
	return `<p class="warning">First ${rows.length} rows, ${total}. The limit is in the setting sapHanaStudio.sql.maxRows.</p>`;
}

function renderCell(value: string | null): string {
	return value == null ? '<td class="null">NULL</td>' : `<td>${escapeHtml(truncate(value, MAX_CELL_LENGTH))}</td>`;
}

function truncate(text: string, length: number): string {
	return text.length > length ? `${text.slice(0, length)}…` : text;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}
