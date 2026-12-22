import { CookieJar } from '../core/cookieJar';
import { CertificateError, ConnectionError, HttpError, SessionExpiredError, errorMessage } from '../core/errors';
import { sendRequest, type HttpResponse, type PinnedFingerprint } from '../core/httpClient';
import { asObject, asString, toHeaderJson, type JsonObject } from '../core/json';

export type LoginStatus =
	| 'unchecked'
	| 'loggedOut'
	| 'loggedIn'
	| 'passwordChangeRequired'
	| 'certificateUntrusted'
	| 'unavailable';

/** Where the session cookies are kept between requests. */
export interface SessionStore {
	load(): Promise<Record<string, string>>;
	save(cookies: Record<string, string>): Promise<void>;
	clear(): Promise<void>;
}

export interface Logger {
	debug(message: string): void;
	warn(message: string): void;
}

export interface HanaConnectionOptions {
	baseUrl: URL;
	session: SessionStore;
	/** Read for every request, so that trusting another certificate applies immediately. */
	getPinnedFingerprint(): PinnedFingerprint;
	onStatusChange(): void;
	log: Logger;
}

export interface HanaRequest {
	method: 'GET' | 'POST' | 'PUT' | 'DELETE';
	/** Absolute path on the server, already encoded. */
	path: string;
	query?: Record<string, string>;
	headers?: Record<string, string>;
	/** Parameters of the repository API, sent in the SapBackPack header. */
	backPack?: JsonObject;
	/** Sent as JSON. */
	json?: unknown;
	/** Sent as is; the Content-Type header must be provided. */
	body?: Uint8Array;
}

const MAX_REDIRECTS = 5;
const UNAVAILABLE_STATUSES = [404, 503];

/**
 * Authenticated HTTP access to one tenant: session, CSRF tokens and login state.
 * The APIs of each area (repository, changelists...) are built on top of request().
 */
export class HanaConnection {
	private currentStatus: LoginStatus = 'unchecked';
	private currentUser = '';
	private pendingCheck?: Promise<LoginStatus>;

	constructor(private readonly options: HanaConnectionOptions) { }

	get status(): LoginStatus {
		return this.currentStatus;
	}

	get user(): string {
		return this.currentUser;
	}

	/** Forces the status to be checked again when it is next needed. */
	resetStatus(): void {
		this.setStatus('unchecked');
	}

	/** Checks the status once; concurrent callers share the same check. */
	async ensureChecked(): Promise<LoginStatus> {
		return this.currentStatus === 'unchecked' ? this.recheck() : this.currentStatus;
	}

	/** Checks the status again, keeping the current one until the server answers. */
	recheck(): Promise<LoginStatus> {
		this.pendingCheck ??= this.checkSession().finally(() => { this.pendingCheck = undefined; });
		return this.pendingCheck;
	}

	/** Asks the server about the session. Connection problems are reported in the status, not thrown. */
	async checkSession(): Promise<LoginStatus> {
		let session: JsonObject;
		try {
			const response = await this.send({ method: 'GET', path: '/sap/hana/xs/formLogin/checkSession.xsjs' });
			session = asObject(parseJson(response));
		} catch (error) {
			this.options.log.warn(`Could not check the session on ${this.options.baseUrl.host}: ${errorMessage(error)}`);
			return this.setStatus(error instanceof CertificateError ? 'certificateUntrusted' : 'unavailable');
		}

		if (session['login'] === true) {
			return this.setStatus('loggedIn', asString(session['username']));
		}
		await this.options.session.clear();
		return this.setStatus(session['pwdChange'] === true ? 'passwordChangeRequired' : 'loggedOut');
	}

	async login(username: string, password: string): Promise<LoginStatus> {
		await this.options.session.clear();
		try {
			const token = await this.fetchCsrfToken('/sap/hana/xs/formLogin/token.xsjs');
			await this.send({
				method: 'POST',
				path: '/sap/hana/xs/formLogin/login.xscfunc',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-CSRF-Token': token
				},
				body: Buffer.from(new URLSearchParams({ 'xs-username': username, 'xs-password': password }).toString())
			});
		} catch (error) {
			if (error instanceof CertificateError) return this.setStatus('certificateUntrusted');
			if (error instanceof HttpError && UNAVAILABLE_STATUSES.includes(error.status)) return this.setStatus('unavailable');
			// Wrong credentials are not an error here; the check below reports them.
			if (!(error instanceof HttpError && error.status === 401)) throw error;
		}
		// The server is the one to tell if the login worked or if a password change is pending.
		return this.checkSession();
	}

	/** Ends the session. The local cookies are removed even if the server cannot be told about it. */
	async logout(): Promise<void> {
		try {
			await this.request({ method: 'POST', path: '/sap/hana/ide/common/plugin/init/server/logout.xscfunc' });
		} catch (error) {
			if (!(error instanceof SessionExpiredError)) throw error;
		} finally {
			await this.options.session.clear();
			this.setStatus('loggedOut');
		}
	}

	/** Sends a request on behalf of the logged user. */
	async request(request: HanaRequest): Promise<HttpResponse> {
		try {
			const headers = { ...request.headers };
			if (request.method !== 'GET') {
				headers['X-CSRF-Token'] = await this.fetchCsrfToken('/sap/hana/ide/common/remote/server/csrf.xsjs');
			}
			const response = await this.send({ ...request, headers });
			assertSession(response);
			return response;
		} catch (error) {
			if (error instanceof CertificateError) {
				this.setStatus('certificateUntrusted');
			} else if (error instanceof SessionExpiredError || (error instanceof HttpError && error.status === 401)) {
				this.setStatus('loggedOut');
				throw new SessionExpiredError();
			}
			throw error;
		}
	}

	async requestJson(request: HanaRequest): Promise<unknown> {
		return parseJson(await this.request(request));
	}

	private async fetchCsrfToken(path: string): Promise<string> {
		const response = await this.send({ method: 'GET', path, headers: { 'X-CSRF-Token': 'Fetch' } });
		const token = response.headers['x-csrf-token'];
		if (typeof token === 'string' && token !== '') return token;

		assertSession(response);
		throw new ConnectionError('The server did not provide a CSRF token');
	}

	/** Sends a request with the session cookies, following redirects only inside of the tenant. */
	private async send(request: HanaRequest): Promise<HttpResponse> {
		const { baseUrl, session, log } = this.options;
		const headers = { ...request.headers };
		if (request.backPack != null) {
			headers['SapBackPack'] = toHeaderJson(request.backPack);
		}
		let { method, body } = request;
		if (request.json !== undefined) {
			headers['Content-Type'] = 'application/json; charset=utf-8';
			body = Buffer.from(JSON.stringify(request.json));
		}
		let url = new URL(request.path, baseUrl);
		if (url.origin !== baseUrl.origin) {
			throw new Error(`Invalid request path: ${request.path}`);
		}
		for (const [name, value] of Object.entries(request.query ?? {})) {
			url.searchParams.set(name, value);
		}
		// Spaces as the Web IDE sends them. A plus sign of a value is already encoded.
		url.search = url.search.replaceAll('+', '%20');

		for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
			const jar = new CookieJar(await session.load());
			const response = await sendRequest({
				method,
				url,
				headers: jar.header == null ? headers : { ...headers, 'Cookie': jar.header },
				body,
				pinnedFingerprint: this.options.getPinnedFingerprint()
			});
			// Never log headers or bodies: they contain credentials and session cookies.
			log.debug(`${method} ${url.origin}${url.pathname} -> ${response.status}`);

			if (jar.update(response.headers['set-cookie'])) {
				await session.save(jar.toJSON());
			}

			const { location } = response.headers;
			if (response.status >= 300 && response.status < 400 && location != null) {
				url = new URL(location, url);
				if (url.origin !== baseUrl.origin) {
					throw new ConnectionError(`${baseUrl.origin} redirects to ${url.origin}. Check the URL of the tenant.`);
				}
				if (response.status !== 307 && response.status !== 308) {
					method = 'GET';
					body = undefined;
					delete headers['Content-Type'];
				}
				continue;
			}
			if (response.status < 200 || response.status >= 300) {
				throw new HttpError(response.status, response.statusText, errorDetail(response));
			}
			return response;
		}
		throw new ConnectionError(`Too many redirects from ${baseUrl.host}`);
	}

	private setStatus(status: LoginStatus, user = ''): LoginStatus {
		const changed = this.currentStatus !== status || this.currentUser !== user;
		this.currentStatus = status;
		this.currentUser = user;
		if (changed) this.options.onStatusChange();
		return status;
	}
}

/** An expired session is answered with the login page and a success status. */
function assertSession(response: HttpResponse): void {
	if (response.headers['x-sap-login-page'] != null) {
		throw new SessionExpiredError();
	}
}

function parseJson(response: HttpResponse): unknown {
	try {
		return JSON.parse(response.body.toString('utf8'));
	} catch {
		throw new ConnectionError('The server answered with something that is not JSON');
	}
}

/** Repository errors are JSON objects with a message. */
function errorDetail(response: HttpResponse): string | undefined {
	try {
		const data = asObject(JSON.parse(response.body.toString('utf8')));
		return asString(data['DetailedMessage'] ?? data['Message'] ?? data['message']).slice(0, 500) || undefined;
	} catch {
		return undefined;
	}
}
