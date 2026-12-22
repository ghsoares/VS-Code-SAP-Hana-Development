/** Whether a text is an existing day, as YYYY-MM-DD. */
export function isDay(text: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
	const date = new Date(`${text}T00:00:00Z`);
	// Some engines accept days such as February 30, and move them to the next month
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}
