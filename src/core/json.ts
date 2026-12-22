/** Defensive readers for the untyped JSON returned by the server. */

export type JsonObject = Record<string, unknown>;

export function asObject(value: unknown): JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {};
}

export function asArray(value: unknown): JsonObject[] {
	return Array.isArray(value) ? value.map(asObject) : [];
}

export function asString(value: unknown): string {
	return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

export function asDate(value: unknown): Date {
	return new Date(typeof value === 'string' || typeof value === 'number' ? value : NaN);
}

/** JSON for use in an HTTP header, which cannot carry characters outside of ASCII. */
export function toHeaderJson(value: unknown): string {
	return JSON.stringify(value).replace(/[\u007f-\uffff]/g, char =>
		`\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
