/**
 * Finds where the result of a test changes in a list, assuming it changes only once, with as few
 * tests as possible. Returns the index of the first item with the new result and that result, or
 * undefined if the first and the last items have the same one.
 */
export async function findChange<T>(
	items: readonly T[], test: (item: T) => Promise<boolean>
): Promise<{ index: number, result: boolean } | undefined> {
	const [first] = items;
	const last = items.at(-1);
	if (first === undefined || last === undefined) return undefined;
	const [before, after] = await Promise.all([test(first), test(last)]);
	if (before === after) return undefined;

	let low = 0;
	let high = items.length - 1;
	while (high - low > 1) {
		const middle = Math.floor((low + high) / 2);
		if (await test(items[middle] as T) === before) low = middle;
		else high = middle;
	}
	return { index: high, result: after };
}
