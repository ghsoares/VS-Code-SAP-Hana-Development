/** Helpers for absolute repository paths, such as `/package/subpackage/file.xsjs`. */

function segments(path: string): string[] {
	return path.split('/').filter(segment => segment !== '');
}

/** Normalizes to a path with a single leading slash and no trailing one. The root is an empty string. */
export function normalizePath(path: string): string {
	return segments(path.trim()).map(segment => `/${segment}`).join('');
}

/** Encodes a path to be used in a URL. */
export function encodePath(path: string): string {
	return segments(path).map(segment => {
		if (segment === '.' || segment === '..') {
			throw new Error(`Invalid repository path: ${path}`);
		}
		return `/${encodeURIComponent(segment)}`;
	}).join('');
}

export function parentPath(path: string): string {
	return normalizePath(path).split('/').slice(0, -1).join('/');
}

export function baseName(path: string): string {
	return segments(path).at(-1) ?? '';
}

export function joinPath(parent: string, name: string): string {
	return `${normalizePath(parent)}/${name}`;
}

/** Deepest package which contains all the given paths. */
export function commonParent(paths: readonly string[]): string {
	const [first = [], ...others] = paths.map(path => segments(path).slice(0, -1));
	let length = first.length;
	for (const other of others) {
		let i = 0;
		while (i < length && first[i] === other[i]) i++;
		length = i;
	}
	return first.slice(0, length).map(segment => `/${segment}`).join('');
}

/** Returns why a file or package name is not valid, or undefined when it is. */
export function validateName(name: string): string | undefined {
	const trimmed = name.trim();
	if (trimmed === '') return 'The name is required';
	if (trimmed === '.' || trimmed === '..') return 'The name is not valid';
	if (!/^[\x20-\x7e]+$/.test(trimmed) || /[\\/]/.test(trimmed)) return 'The name has invalid characters';
	return undefined;
}
