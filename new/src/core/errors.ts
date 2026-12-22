/** Errors raised by the protocol layers. Each one maps to a distinct reaction in the UI. */

/** The server could not be reached, or the connection broke. */
export class ConnectionError extends Error {
	override readonly name = 'ConnectionError';
}

/** The server certificate is neither trusted by the system nor the one the user trusted for the tenant. */
export class CertificateError extends Error {
	override readonly name = 'CertificateError';

	constructor(public readonly host: string, public readonly reason: string) {
		super(`The certificate of ${host} is not trusted: ${reason}`);
	}
}

/** The server answered with an unexpected HTTP status. */
export class HttpError extends Error {
	override readonly name = 'HttpError';

	constructor(public readonly status: number, statusText: string, detail?: string) {
		super(`The server answered ${status} ${statusText}`.trimEnd() + (detail ? `: ${detail}` : ''));
	}
}

/** There is no valid session on the tenant. */
export class SessionExpiredError extends Error {
	override readonly name = 'SessionExpiredError';

	constructor() {
		super('The session has expired, please log in again');
	}
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
