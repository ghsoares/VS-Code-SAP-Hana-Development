/** How the server has to execute a statement. */
export type SqlStatementType = 'SELECT' | 'CALL' | 'UPDATE';

export interface SqlStatement {
	text: string;
	/** Position of the text in the script. */
	offset: number;
	type: SqlStatementType;
	/** False only when it surely does not change anything on the server. */
	canChangeData: boolean;
}

/** Comments, strings, quoted names, words and any other single character. */
const TOKENS = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'[^']*(?:'|$)|"[^"]*(?:"|$)|[\p{L}\p{N}_$#]+|\S/gu;
const ROUTINES = ['PROCEDURE', 'FUNCTION', 'TRIGGER'];
/** They are closed with END and their own name, as in END IF. */
const CONTROL_BLOCKS = ['IF', 'FOR', 'WHILE', 'LOOP'];

/** Splits a script on its semicolons, except the ones inside of strings, comments and the body of routines. */
export function splitSqlScript(script: string): SqlStatement[] {
	const statements: SqlStatement[] = [];
	let tokens: string[] = [];
	let start = 0;
	let end = 0;
	let hasBody = false;
	let depth = 0;

	const finish = () => {
		if (tokens.length > 0) {
			statements.push({ text: script.slice(start, end), offset: start, ...classify(tokens) });
		}
		tokens = [];
		hasBody = false;
		depth = 0;
	};

	for (const match of script.matchAll(TOKENS)) {
		const token = match[0].toUpperCase();
		if (token.startsWith('--') || token.startsWith('/*')) continue;
		if (token === ';' && depth === 0) {
			finish();
			continue;
		}

		if (tokens.length === 0) start = match.index;
		end = match.index + match[0].length;

		const previous = tokens.at(-1);
		tokens.push(token);
		if (tokens.length <= 4) hasBody ||= startsRoutine(tokens);
		if (!hasBody) continue;
		if (token === 'BEGIN' || token === 'CASE') {
			depth++;
		} else if (token === 'END') {
			depth = Math.max(0, depth - 1);
		} else if (previous === 'END' && CONTROL_BLOCKS.includes(token)) {
			// That END was not of a BEGIN
			depth++;
		}
	}
	finish();
	return statements;
}

function startsRoutine(tokens: readonly string[]): boolean {
	const [first = ''] = tokens;
	return first === 'DO' || first === 'BEGIN'
		|| (['CREATE', 'ALTER'].includes(first) && ROUTINES.includes(tokens.at(-1) ?? ''));
}

function classify(tokens: readonly string[]): Pick<SqlStatement, 'type' | 'canChangeData'> {
	const first = tokens.find(token => token !== '(') ?? '';
	if (first === 'SELECT' || first === 'WITH') return { type: 'SELECT', canChangeData: false };
	if (first === 'CALL') return { type: 'CALL', canChangeData: true };
	// The schema only changes for the statements of the same request
	return { type: 'UPDATE', canChangeData: !(first === 'SET' && tokens[1] === 'SCHEMA') };
}
