/** Cookies of a single server. Path and domain are ignored because a jar is never shared between servers. */
export class CookieJar {
	private readonly cookies: Map<string, string>;

	constructor(cookies: Record<string, string> = {}) {
		this.cookies = new Map(Object.entries(cookies));
	}

	/** Applies the Set-Cookie headers of a response. Returns whether anything changed. */
	update(setCookieHeaders: readonly string[] = []): boolean {
		let changed = false;
		for (const header of setCookieHeaders) {
			const [pair = '', ...attributes] = header.split(';');
			const separator = pair.indexOf('=');
			if (separator <= 0) continue;

			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			if (isExpired(attributes)) {
				changed = this.cookies.delete(name) || changed;
			} else if (this.cookies.get(name) !== value) {
				this.cookies.set(name, value);
				changed = true;
			}
		}
		return changed;
	}

	/** Value for the Cookie header, or undefined when there are no cookies. */
	get header(): string | undefined {
		return this.cookies.size === 0
			? undefined
			: Array.from(this.cookies, ([name, value]) => `${name}=${value}`).join('; ');
	}

	toJSON(): Record<string, string> {
		return Object.fromEntries(this.cookies);
	}
}

function isExpired(attributes: string[]): boolean {
	let expires: number | undefined;
	for (const attribute of attributes) {
		const [key = '', value = ''] = attribute.split('=', 2).map(part => part.trim());
		// Max-Age takes precedence over Expires
		if (key.toLowerCase() === 'max-age') return Number(value) <= 0;
		if (key.toLowerCase() === 'expires') expires = Date.parse(value);
	}
	return expires != null && expires <= Date.now();
}
