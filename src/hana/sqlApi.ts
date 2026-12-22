import { ConnectionError } from '../core/errors';
import { asArray, asObject, asString, type JsonObject } from '../core/json';
import type { SqlStatementType } from '../core/sqlScript';
import type { HanaConnection } from './hanaConnection';

const NET_API = '/sap/hana/ide/common/remote/server/net.xsjs';
const EXECUTE_FUNCTION = 'sap.hana.ide.common.plugin.catalogsystem.server.common.sqlMultiExecute';
/** The server cuts longer LOB values to this number of characters, without telling it. Same limit as the Web IDE. */
export const MAX_LOB_SIZE = 99_999;
const LOB_TYPES = ['CLOB', 'NCLOB', 'BLOB', 'TEXT', 'BINTEXT'];
/** Type of the column with the row number, which the server adds to every result. */
const POSITION_TYPE = 999;

export interface SqlRequest {
	text: string;
	type: SqlStatementType;
	/** Line of the script in which the statement starts, from zero. */
	line: number;
}

export interface SqlColumn {
	name: string;
	type: string;
}

export interface SqlTable {
	columns: SqlColumn[];
	/** Null is the NULL of the database. */
	rows: (string | null)[][];
	/** How many rows the query has, when the server tells it. */
	totalRows?: number;
	/** There are, or there can be, more rows than the returned ones. */
	isLimited: boolean;
}

export interface SqlError {
	message: string;
	/** In the script and not in the statement. Both from zero, but the column does not count what is before the statement in its line. */
	position?: { line: number, column: number };
}

export interface SqlResult {
	error?: SqlError;
	tables: SqlTable[];
	/** Values of the output parameters of a procedure. */
	outputs?: SqlTable;
	rowsAffected?: number;
	/** The procedure returned something which is not supported. */
	hasUnknownOutput: boolean;
	milliseconds?: number;
}

/** Execution of SQL, as done by the SQL console of the Web IDE. */
export class SqlApi {
	constructor(private readonly connection: HanaConnection) { }

	/**
	 * Executes the statements in order, returning one result for each. The server does NOT stop at
	 * the ones which fail. The current schema and temporary tables only last for one call.
	 */
	async execute(statements: readonly SqlRequest[], maxRows: number): Promise<SqlResult[]> {
		const response = asObject(await this.connection.requestJson({
			method: 'POST',
			path: NET_API,
			headers: { 'Content-Type': 'text/json' },
			body: encodeCall({
				absoluteFunctionName: EXECUTE_FUNCTION,
				inputObject: {
					statements: statements.map(({ text, type, line }) => ({
						statement: encodeURI(text),
						type,
						pos: { row: line, col: 0 }
					})),
					maxResultSize: maxRows,
					limitLOBColumnSize: MAX_LOB_SIZE,
					includePosColumn: true,
					measurePerformance: false
				}
			})
		}));
		const responses = asArray(response['responses']);
		if (responses.length !== statements.length) {
			throw new ConnectionError('The server did not return the result of every statement. Some of them may have been executed.');
		}
		return responses.map(({ result }, index) => toResult(asObject(result), statements[index]?.type, maxRows));
	}
}

/** Whether the server has probably cut a value. It can only be guessed by its length. */
export function isProbablyCut(column: SqlColumn | undefined, value: string | null | undefined): boolean {
	return column != null && value != null && value.length >= MAX_LOB_SIZE && LOB_TYPES.includes(column.type);
}

/** The body is encoded like a URL, and the statements inside of it are encoded twice. */
function encodeCall(call: JsonObject): Uint8Array {
	return Buffer.from(encodeURI(JSON.stringify(call)));
}

function toResult(data: JsonObject, type: SqlStatementType | undefined, maxRows: number): SqlResult {
	const result: SqlResult = {
		tables: [],
		hasUnknownOutput: data['tableTypeOutputList'] != null,
		milliseconds: asNumber(data['executeTime'])
	};
	if (data['errorCode'] != null || data['message'] != null) {
		result.error = toError(data);
	} else if (type === 'SELECT' && Array.isArray(data['entries'])) {
		result.tables = [toTable(data, maxRows)];
	} else if (type === 'CALL' && Array.isArray(data['resultSets'])) {
		// "isSuccess" is not checked because it is false even for procedures which worked.
		// A procedure without results returns a table without columns.
		result.tables = asArray(data['resultSets']).map(table => toTable(table, maxRows)).filter(table => table.columns.length > 0);
		const outputs = toTable(asObject(data['scalarOutputs']), maxRows);
		if (outputs.columns.length > 0) result.outputs = { ...outputs, isLimited: false };
	} else if (type === 'UPDATE' && asNumber(data['rowAffected']) != null) {
		result.rowsAffected = asNumber(data['rowAffected']);
	} else {
		// Never let an unknown answer look like a success
		result.error = { message: 'The server answered in an unknown format. The statement may have been executed.' };
	}
	return result;
}

function toError(data: JsonObject): SqlError {
	const position = asObject(data['errorPos']);
	const row = asNumber(position['row']);
	const column = asNumber(position['col']);
	return {
		message: asString(data['message']).trim() || `Database error ${asString(data['errorCode'])}`,
		// The server counts the rows from one, but the columns from zero
		position: row == null || column == null ? undefined : { line: row - 1, column }
	};
}

function toTable(data: JsonObject, maxRows: number): SqlTable {
	const columns = asArray(data['metadata'])
		.map((column, index) => ({ key: String(index), column }))
		.filter(({ column }) => column['type'] !== POSITION_TYPE);
	const rows = asArray(data['entries']).map(entry => columns.map(({ key }) => toText(entry[key])));
	const totalRows = asNumber(data['rows']);
	return {
		columns: columns.map(({ column }) => ({
			name: asString(column['label']) || asString(column['name']),
			type: asString(column['typeName'])
		})),
		rows,
		totalRows,
		// Procedures do not tell how many rows they have
		isLimited: data['exceedLimit'] === true || (totalRows == null ? rows.length >= maxRows : totalRows > rows.length)
	};
}

function toText(value: unknown): string | null {
	if (value == null) return null;
	return typeof value === 'string' ? value : JSON.stringify(value);
}

function asNumber(value: unknown): number | undefined {
	return typeof value === 'number' ? value : undefined;
}
