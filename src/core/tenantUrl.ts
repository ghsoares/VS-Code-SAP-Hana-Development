/** Parses what the user typed as the address of a tenant. HTTPS is assumed when there is no scheme. */
export function parseTenantUrl(input: string): URL {
	const text = input.trim();
	const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
	if (!URL.canParse(candidate)) {
		throw new Error('The URL is not valid');
	}

	const url = new URL(candidate);
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new Error('The URL must use HTTPS or HTTP');
	}
	if (url.username !== '' || url.password !== '') {
		throw new Error('The URL cannot contain credentials');
	}
	return new URL(url.origin);
}
