import { readFileSync } from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

export interface RecordedRequest {
	method: string;
	url: string;
	headers: http.IncomingHttpHeaders;
	backPack: Record<string, unknown>;
	body: string;
}

const FILE_API = '/sap/hana/xs/dt/base/file';
const CHANGE_API = '/sap/hana/xs/dt/base/change';
const CHANGE_MANAGEMENT = '/sap/hana/xs/lm/core/ChangeMgmt.xsjs';
const NET_API = '/sap/hana/ide/common/remote/server/net.xsjs';

/**
 * In-memory imitation of the endpoints used by the extension, written from the behavior
 * the original implementation relied on. It is not a substitute for testing on a real tenant.
 */
export class FakeHana {
	readonly requests: RecordedRequest[] = [];
	readonly files = new Map<string, { active?: Buffer, inactive?: Buffer }>();
	readonly packages = new Set<string>();
	trackChanges = true;
	unassigned: string[] = [];
	assigned: { Path: string, ChangeId: string }[] = [];
	assignedToOthers: { Path: string, ChangeId: string }[] = [];
	readonly descriptions = new Map([['CH-1', 'Change 1'], ['CH-2', 'Change 2']]);
	/** Status of each contribution: 1 is pending and 2 is approved. */
	readonly contributors = new Map([['CH-1', { DEVELOPER: 2 }], ['CH-2', { DEVELOPER: 1, OTHER: 2 }]] as [string, Record<string, number>][]);
	readonly released = new Set<string>();
	/** When a released changelist was released, to be filtered. */
	releasedOn = '2023-04-15 12:00:00.000';
	hasLifecycleManagement = true;
	redirectTo?: string;
	/** SQL statements which were executed. */
	readonly statements: string[] = [];
	private loggedIn = false;

	private constructor(private readonly server: http.Server, private readonly scheme: string, private readonly host: string) { }

	static async start(options: { certificate?: 'a' | 'b', host?: string, port?: number } = {}): Promise<FakeHana> {
		const { certificate, host = '127.0.0.1', port = 0 } = options;
		const fixture = (name: string) => readFileSync(join(__dirname, '../../../test/fixtures', name));
		const server = certificate == null ? http.createServer() : https.createServer({
			cert: fixture(`${certificate}.cert.pem`),
			key: fixture(`${certificate}.key.pem`)
		});
		const fake = new FakeHana(server, certificate == null ? 'http' : 'https', host);
		server.on('request', (request: http.IncomingMessage, response: http.ServerResponse) => {
			const chunks: Buffer[] = [];
			request.on('data', (chunk: Buffer) => chunks.push(chunk));
			request.on('end', () => fake.handle(request, Buffer.concat(chunks), response));
		});
		await new Promise<void>(resolve => server.listen(port, host, resolve));
		return fake;
	}

	get port(): number {
		return (this.server.address() as AddressInfo).port;
	}

	get url(): URL {
		return new URL(`${this.scheme}://${this.host}:${this.port}`);
	}

	expireSession(): void {
		this.loggedIn = false;
	}

	async stop(): Promise<void> {
		this.server.closeAllConnections();
		await new Promise(resolve => this.server.close(resolve));
	}

	private handle(request: http.IncomingMessage, body: Buffer, response: http.ServerResponse): void {
		const url = new URL(request.url ?? '', this.url);
		const method = request.method ?? '';
		const backPackHeader = request.headers['sapbackpack'];
		const backPack = typeof backPackHeader === 'string' ? JSON.parse(backPackHeader) as Record<string, unknown> : {};
		this.requests.push({ method, url: request.url ?? '', headers: request.headers, backPack, body: body.toString() });

		const json = (data: unknown, status = 200) => {
			response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
		};
		if (this.redirectTo != null) {
			response.writeHead(302, { Location: this.redirectTo }).end();
			return;
		}

		const hasSession = this.loggedIn && (request.headers.cookie ?? '').includes('xsSession=valid');
		switch (url.pathname) {
			case '/sap/hana/xs/formLogin/checkSession.xsjs':
				return json({ login: hasSession, pwdChange: false, username: hasSession ? 'DEVELOPER' : '' });
			case '/sap/hana/xs/formLogin/token.xsjs':
				response.setHeader('Set-Cookie', 'xsPreLogin=1; path=/; HttpOnly');
				response.writeHead(200, { 'X-CSRF-Token': 'login-token' }).end();
				return;
			case '/sap/hana/xs/formLogin/login.xscfunc': {
				const form = new URLSearchParams(body.toString());
				if (request.headers['x-csrf-token'] !== 'login-token') return json({}, 403);
				if (form.get('xs-password') !== 'p&ss=wörd') return json({}, 401);
				this.loggedIn = true;
				response.setHeader('Set-Cookie', ['xsSession=valid; path=/; secure; HttpOnly', 'xsPreLogin=; Max-Age=0']);
				return json({ login: true });
			}
		}

		if (!hasSession) {
			response.writeHead(200, { 'X-Sap-Login-Page': '/login.html', 'Content-Type': 'text/html' }).end('<html>');
			return;
		}
		if (url.pathname === '/sap/hana/ide/common/remote/server/csrf.xsjs') {
			response.writeHead(200, { 'X-CSRF-Token': 'token' }).end();
			return;
		}
		if (method !== 'GET' && request.headers['x-csrf-token'] !== 'token') return json({}, 403);

		if (url.pathname.endsWith('/logout.xscfunc')) {
			this.loggedIn = false;
			return json({});
		}
		if (url.pathname === NET_API) return json(this.handleSql(body.toString()));
		if (url.pathname === CHANGE_API) return json(...this.handleChange(method, backPack, body.toString()));
		if (url.pathname === CHANGE_MANAGEMENT) {
			if (!this.hasLifecycleManagement) return json({}, 403);
			if (method === 'GET') return json(this.searchChanges(JSON.parse(url.searchParams.get('filter') ?? '{}') as Record<string, unknown>));
			response.writeHead(200, { 'Content-Type': 'text/plain' }).end(this.manageChange(JSON.parse(body.toString()) as Record<string, string>));
			return;
		}
		if (url.pathname.startsWith(FILE_API)) {
			this.handleFile(method, decodeURIComponent(url.pathname.slice(FILE_API.length)), url, request, backPack, body, response, json);
			return;
		}
		json({}, 404);
	}

	/** Results by the content of the statement: NOPE fails, and any other query has three rows. */
	private handleSql(body: string): unknown {
		const { inputObject } = JSON.parse(decodeURI(body)) as {
			inputObject: { statements: { statement: string, type: string, pos: { row: number } }[], maxResultSize: number }
		};
		const metadata = [
			{ label: 'ID', name: 'ID', type: 3, typeName: 'INTEGER' },
			{ label: 'NAME', name: 'NAME', type: 11, typeName: 'NVARCHAR' },
			{ label: 'POSITION', type: 999, typeName: 'INTEGER' }
		];
		const entries = [[1, '<b>&'], [2, null], [3, 'c']].slice(0, inputObject.maxResultSize)
			.map(([id, name], index) => ({ 0: id, 1: name, 2: index + 1 }));

		return {
			responses: inputObject.statements.map(({ statement, type, pos }) => {
				const sql = decodeURI(statement);
				this.statements.push(sql);
				const before = sql.split('NOPE')[0]?.split('\n') ?? [];
				const errorPos = { row: pos.row + before.length, col: before.at(-1)?.length };
				const result = sql.includes('NOPE') ? { errorCode: 259, errorPos, message: '(dberror)  259 - invalid table name' }
					: type === 'UPDATE' ? { executeTime: 0, rowAffected: 1, resultSets: [] }
						: type === 'SELECT' ? { entries, metadata, exceedLimit: entries.length < 3 || undefined, rows: 3, executeTime: 0 }
							: {
								resultSets: [{ entries, metadata }, { entries: [], metadata: [] }],
								scalarOutputs: { entries: [{ 0: 5, 1: 1 }], metadata: [{ label: 'P_TOTAL', type: 3, typeName: 'INTEGER' }, metadata[2]] },
								tableTypeOutputList: null,
								executeTime: 6,
								isSuccess: false
							};
				return { type, schemaName: 'DEVELOPER', result };
			})
		};
	}

	private changes() {
		return [...this.descriptions].map(([changeID, description]) => ({
			changeID, description, status: this.released.has(changeID) ? 2 : 1, createdOn: '2026-01-01', createdBy: 'DEVELOPER'
		}));
	}

	private searchChanges(filter: Record<string, unknown>): unknown {
		const { releasedFrom, releasedTo } = filter as Record<string, string | undefined>;
		return this.changes()
			.filter(({ changeID, status }) => changeID === (filter['changeID'] ?? changeID) && String(status) === (filter['changeStatus'] ?? String(status)))
			.filter(({ status }) => (releasedFrom == null && releasedTo == null) || (status === 2
				&& this.releasedOn >= (releasedFrom ?? '') && this.releasedOn <= (releasedTo ?? '9999')))
			.map(change => ({
				...change,
				contributors: Object.entries(this.contributors.get(change.changeID) ?? {}).map(([user, status]) => ({ user, status: String(status) }))
			}))
			.filter(({ contributors }) => !Array.isArray(filter['contributor'])
				|| contributors.some(({ user }) => (filter['contributor'] as string[]).includes(user)));
	}

	/** Only the message of an edited description is from a real server. How it refuses something is not known. */
	private manageChange({ action, changeID = '', description = '', userName = '' }: Record<string, string>): string {
		const contributors = this.contributors.get(changeID);
		if (contributors == null || !this.descriptions.has(changeID)) return 'not allowed';
		if (action === 'editDescription') {
			this.descriptions.set(changeID, description);
			return `description of ${changeID} has been updated`;
		}
		if (action === 'approveContribution' && userName in contributors) {
			contributors[userName] = 2;
			return 'ok';
		}
		if (action === 'releaseChange' && Object.values(contributors).every(status => status === 2)) {
			this.released.add(changeID);
			return 'ok';
		}
		return 'not allowed';
	}

	private handleChange(method: string, backPack: Record<string, unknown>, body: string): [unknown] {
		if (method === 'POST') {
			this.descriptions.set('NEW-1', (JSON.parse(body) as { Description: string }).Description);
			this.contributors.set('NEW-1', { DEVELOPER: 1 });
			return [{ ChangeId: 'NEW-1' }];
		}
		if (backPack['MassTransfer']) {
			return [{
				Unassigned: this.unassigned.map(Path => ({ Path })),
				AssignedContributor: this.assigned,
				AssignedNotContributor: this.assignedToOthers
			}];
		}
		if ('User' in backPack) {
			return [this.changes().filter(change => change.status === backPack['Status'])];
		}
		return [{ ChangeTrackingStatus: this.trackChanges }];
	}

	private handleFile(
		method: string, path: string, url: URL, request: http.IncomingMessage, backPack: Record<string, unknown>,
		body: Buffer, response: http.ServerResponse, json: (data: unknown, status?: number) => void
	): void {
		const file = this.files.get(path);
		const meta = (name: string) => ({
			Name: name.split('/').at(-1),
			Directory: !this.files.has(name),
			Attributes: { SapBackPack: { Activated: this.files.get(name)?.inactive == null } }
		});

		if (method === 'POST') {
			const target = `${path}/${String(request.headers['slug'])}`;
			if (body.length > 0) this.packages.add(target);
			else if (this.files.has(target)) return json({ Message: 'File already exists' }, 412);
			else this.files.set(target, { inactive: Buffer.alloc(0) });
			return json(meta(target), 201);
		}
		if (method === 'PUT' && backPack['Activate'] === true) {
			for (const target of this.files.values()) {
				target.active = target.inactive ?? target.active;
				target.inactive = undefined;
			}
			return json({});
		}
		const isPackage = path === '' || this.packages.has(path);
		if (file == null && !isPackage) return json({ Message: 'Not found' }, 404);
		if (file == null) {
			const children = [...this.files.keys(), ...this.packages].filter(name => name.slice(0, name.lastIndexOf('/')) === path);
			return json({ ...meta(path), Children: children.map(meta) });
		}
		if (method === 'PUT') {
			file.inactive = body;
			return json({});
		}
		if (method === 'DELETE') {
			file.inactive = undefined;
			return json({});
		}
		if (url.searchParams.get('parts') === 'meta') {
			return json(backPack['Versions']
				? { SapBackPack: { Versions: [3, 7].map(Version => ({ Version, ActivatedAt: '2026-01-01', ActivatedBy: 'DEVELOPER' })) } }
				: meta(path));
		}
		const content = backPack['Version'] == null ? file.inactive ?? file.active : file.active;
		response.writeHead(200, { 'Content-Type': path.endsWith('.json') ? 'application/json' : 'text/plain' }).end(content);
	}
}
