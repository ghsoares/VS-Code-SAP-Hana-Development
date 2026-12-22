export interface CsvOptions {
	delimiter: string;
	/** Adds a first column with the number of each row, from one. */
	rowNumbers: boolean;
}

const LINE_END = '\r\n';
const DEFAULT_DELIMITER = ',';

/** The same ones of the setting in package.json. */
export const CSV_DELIMITERS: readonly { value: string, label: string }[] = [
	{ value: DEFAULT_DELIMITER, label: 'Comma (,)' },
	{ value: ';', label: 'Semicolon (;)' },
	{ value: '\t', label: 'Tab' },
	{ value: '|', label: 'Pipe (|)' }
];

/** Settings and arguments of commands can have anything, so what is not valid is replaced by the default. */
export function toCsvOptions(delimiter: unknown, rowNumbers: unknown): CsvOptions {
	return {
		delimiter: CSV_DELIMITERS.find(({ value }) => value === delimiter)?.value ?? DEFAULT_DELIMITER,
		rowNumbers: rowNumbers === true
	};
}

/** Null is written as an empty field, and an empty text as "", so that they can be told apart. */
export function toCsv(columns: readonly string[], rows: readonly (readonly (string | null)[])[], { delimiter, rowNumbers }: CsvOptions): string {
	const toField = (value: string | null) => {
		if (value == null) return '';
		const needsQuotes = value === '' || value.includes(delimiter) || /["\r\n]|^\s|\s$/.test(value);
		return needsQuotes ? `"${value.replaceAll('"', '""')}"` : value;
	};
	const lines = [
		rowNumbers ? ['ROW_NUMBER', ...columns] : columns,
		...rows.map((row, index) => rowNumbers ? [String(index + 1), ...row] : row)
	];
	return lines.map(line => line.map(toField).join(delimiter) + LINE_END).join('');
}
