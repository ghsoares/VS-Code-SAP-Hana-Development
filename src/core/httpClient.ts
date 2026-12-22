// VS Code adds proxy and system certificate support by intercepting `require('http')` and
// `require('https')`. It does NOT intercept the `node:` prefixed names, so keep them unprefixed.
import * as http from 'http';
import * as https from 'https';
import type { Socket } from 'net';
import type { PeerCertificate, TLSSocket } from 'tls';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { CertificateError, ConnectionError, errorMessage } from './errors';

/**
 * How the identity of a server is verified:
 * - without a pin, by the regular certificate validation;
 * - with a pin, by requiring that exact certificate (SHA-256 fingerprint).
 */
export type PinnedFingerprint = string | undefined;

export interface HttpRequest {
	method: string;
	url: URL;
	headers?: Record<string, string>;
	body?: Uint8Array;
	pinnedFingerprint?: PinnedFingerprint;
}

export interface HttpResponse {
	status: number;
	statusText: string;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
}

export interface ServerCertificate {
	fingerprint256: string;
	subject: string;
	issuer: string;
	validFrom: string;
	validTo: string;
	/** Why the regular validation refuses the certificate, or undefined when it accepts it. */
	validationError?: string;
}

const CONNECT_TIMEOUT_MS = 30_000;
/** Activating a large package keeps the connection silent for a long time. */
const IDLE_TIMEOUT_MS = 10 * 60_000;

/** OpenSSL verification failures, as reported by Node.js in `error.code`. */
const CERTIFICATE_ERROR_CODES = new Set([
	'CERT_CHAIN_TOO_LONG',
	'CERT_HAS_EXPIRED',
	'CERT_NOT_YET_VALID',
	'CERT_REJECTED',
	'CERT_REVOKED',
	'CERT_SIGNATURE_FAILURE',
	'CERT_UNTRUSTED',
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'HOSTNAME_MISMATCH',
	'INVALID_CA',
	'INVALID_PURPOSE',
	'PATH_LENGTH_EXCEEDED',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
]);

/** Sends one request. Redirects are not followed and any HTTP status resolves. */
export async function sendRequest(request: HttpRequest): Promise<HttpResponse> {
	try {
		return await sendOnce(request);
	} catch (error) {
		if (error instanceof StaleSocketError && request.method === 'GET') {
			return sendOnce(request);
		}
		throw error;
	}
}

/** Reads the certificate of a server without sending any request to it. */
export function fetchServerCertificate(url: URL): Promise<ServerCertificate> {
	return new Promise((resolve, reject) => {
		const request = openRequest({ method: 'HEAD', url }, false);
		onConnected(request, url, socket => {
			resolve(describeCertificate(socket as TLSSocket));
			request.destroy();
		});
		request.on('error', error => reject(toClientError(error, url)));
	});
}

/** A kept-alive connection was closed by the server just as it was being reused. */
class StaleSocketError extends ConnectionError { }

function sendOnce(request: HttpRequest): Promise<HttpResponse> {
	return new Promise((resolve, reject) => {
		const { url, pinnedFingerprint, body } = request;
		const clientRequest = openRequest(request, pinnedFingerprint == null);

		// Nothing is written to the socket until end() is called, therefore neither the
		// cookies nor the credentials can reach a server which was not verified.
		onConnected(clientRequest, url, socket => {
			const failure = url.protocol === 'https:' ? verifyServer(socket as TLSSocket, pinnedFingerprint) : undefined;
			if (failure != null) {
				clientRequest.destroy(new CertificateError(url.host, failure));
				return;
			}
			clientRequest.setTimeout(IDLE_TIMEOUT_MS, () => {
				clientRequest.destroy(new ConnectionError(`${url.host} took too long to answer`));
			});
			clientRequest.end(body);
		});

		clientRequest.on('error', (error: NodeJS.ErrnoException) => {
			reject(clientRequest.reusedSocket && error.code === 'ECONNRESET'
				? new StaleSocketError(error.message)
				: toClientError(error, url));
		});
		clientRequest.on('response', response => {
			readBody(response).then(responseBody => resolve({
				status: response.statusCode ?? 0,
				statusText: response.statusMessage ?? '',
				headers: response.headers,
				body: responseBody
			}), (error: unknown) => reject(toClientError(error, url)));
		});
	});
}

function openRequest(request: HttpRequest, rejectUnauthorized: boolean): http.ClientRequest {
	const { url, method, body } = request;
	const headers: Record<string, string> = { 'Accept-Encoding': 'gzip, deflate', ...request.headers };
	if (method !== 'GET' && method !== 'HEAD') {
		headers['Content-Length'] = String(body?.byteLength ?? 0);
	}
	const options: http.RequestOptions = {
		method,
		headers,
		hostname: url.hostname.replace(/^\[|\]$/g, ''),
		port: url.port || undefined,
		path: url.pathname + url.search
	};

	// Pinning is not implemented with a custom https.Agent because VS Code replaces the agent of
	// every request to a remote host. The options of the request itself are preserved.
	// Being explicit here also makes the NODE_TLS_REJECT_UNAUTHORIZED variable irrelevant.
	return url.protocol === 'https:'
		? https.request({ ...options, rejectUnauthorized })
		: http.request(options);
}

/** Calls the listener once the connection is established and, for HTTPS, the TLS handshake is done. */
function onConnected(request: http.ClientRequest, url: URL, listener: (socket: Socket) => void): void {
	const timer = setTimeout(() => {
		request.destroy(new ConnectionError(`Timed out while connecting to ${url.host}`));
	}, CONNECT_TIMEOUT_MS);
	const connected = (socket: Socket) => {
		clearTimeout(timer);
		listener(socket);
	};

	request.on('close', () => clearTimeout(timer));
	request.on('socket', socket => {
		if (url.protocol === 'https:') {
			const tlsSocket = socket as TLSSocket & { secureConnecting?: boolean };
			if (typeof tlsSocket.getPeerCertificate !== 'function') {
				request.destroy(new ConnectionError(`The connection to ${url.host} is not encrypted`));
			} else if (tlsSocket.secureConnecting) {
				tlsSocket.once('secureConnect', () => connected(socket));
			} else {
				connected(socket);
			}
		} else if (socket.connecting) {
			socket.once('connect', () => connected(socket));
		} else {
			connected(socket);
		}
	});
}

/** Returns why the server must be refused, or undefined when it is trusted. */
function verifyServer(socket: TLSSocket, pinnedFingerprint: PinnedFingerprint): string | undefined {
	if (pinnedFingerprint == null) {
		return socket.authorized ? undefined : validationError(socket);
	}
	const { fingerprint256 } = socket.getPeerCertificate();
	return fingerprint256 && fingerprint256 === pinnedFingerprint
		? undefined
		: 'it is different from the certificate you trusted for this tenant';
}

function validationError(socket: TLSSocket): string {
	// Typed as an Error, but it is a string with the error code at runtime.
	const error = socket.authorizationError as Error | string | undefined;
	return error == null ? 'unknown reason' : errorMessage(error);
}

function describeCertificate(socket: TLSSocket): ServerCertificate {
	const certificate = socket.getPeerCertificate();
	return {
		fingerprint256: certificate.fingerprint256,
		subject: formatName(certificate.subject),
		issuer: formatName(certificate.issuer),
		validFrom: certificate.valid_from,
		validTo: certificate.valid_to,
		validationError: socket.authorized ? undefined : validationError(socket)
	};
}

/** The names are chosen by whoever issued the certificate, so they cannot be allowed to forge dialog lines. */
function formatName(name: PeerCertificate['subject'] | undefined): string {
	const text = Object.entries(name ?? {})
		.map(([key, value]) => `${key}=${String(value)}`)
		.join(', ')
		.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ');
	return text.length > 200 ? `${text.slice(0, 200)}…` : text || '(empty)';
}

async function readBody(response: http.IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of response) {
		chunks.push(chunk as Buffer);
	}
	const body = Buffer.concat(chunks);
	if (body.length === 0) return body;

	switch (response.headers['content-encoding']?.toLowerCase()) {
		case 'gzip': return promisify(zlib.gunzip)(body);
		case 'deflate': return promisify(zlib.inflate)(body);
		default: return body;
	}
}

function toClientError(error: unknown, url: URL): Error {
	if (error instanceof CertificateError || error instanceof ConnectionError) return error;

	const { code } = error as NodeJS.ErrnoException;
	if (code != null && CERTIFICATE_ERROR_CODES.has(code)) {
		return new CertificateError(url.host, code);
	}
	return new ConnectionError(`Could not communicate with ${url.host}: ${errorMessage(error) || code || 'unknown error'}`, { cause: error });
}
