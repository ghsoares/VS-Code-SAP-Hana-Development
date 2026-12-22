import * as assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { CertificateError, ConnectionError, SessionExpiredError } from '../../src/core/errors';
import { fetchServerCertificate, sendRequest } from '../../src/core/httpClient';
import { ChangeApi } from '../../src/hana/changeApi';
import { HanaConnection } from '../../src/hana/hanaConnection';
import { RepositoryApi } from '../../src/hana/repositoryApi';
import { FakeHana } from '../fakeHana';

const PASSWORD = 'p&ss=wörd';
const servers: FakeHana[] = [];

async function startServer(options?: Parameters<typeof FakeHana.start>[0]): Promise<FakeHana> {
	const server = await FakeHana.start(options);
	servers.push(server);
	return server;
}

function connect(server: FakeHana, pin?: string) {
	let cookies: Record<string, string> = {};
	const logs: string[] = [];
	const connection = new HanaConnection({
		baseUrl: server.url,
		session: {
			load: () => Promise.resolve(cookies),
			save: saved => { cookies = saved; return Promise.resolve(); },
			clear: () => { cookies = {}; return Promise.resolve(); }
		},
		getPinnedFingerprint: () => pin,
		onStatusChange: () => { },
		log: { debug: message => logs.push(message), warn: message => logs.push(message) }
	});
	return { connection, logs, cookies: () => cookies, repository: new RepositoryApi(connection), changes: new ChangeApi(connection) };
}

afterEach(async () => {
	await Promise.all(servers.splice(0).map(server => server.stop()));
});

describe('session', () => {
	it('logs in, keeps the cookies and logs out', async () => {
		const server = await startServer();
		const { connection, cookies, logs } = connect(server);
		assert.equal(await connection.ensureChecked(), 'loggedOut');
		assert.equal(await connection.login('developer', PASSWORD), 'loggedIn');
		assert.equal(connection.user, 'DEVELOPER');
		assert.deepEqual(cookies(), { xsSession: 'valid' });
		assert.ok(!logs.join().includes(PASSWORD));

		await connection.logout();
		assert.equal(connection.status, 'loggedOut');
		assert.deepEqual(cookies(), {});
	});

	it('reports wrong credentials', async () => {
		const { connection } = connect(await startServer());
		assert.equal(await connection.login('developer', 'wrong'), 'loggedOut');
	});

	it('detects an expired session', async () => {
		const server = await startServer();
		const { connection, repository } = connect(server);
		await connection.login('developer', PASSWORD);
		server.expireSession();
		await assert.rejects(repository.listPackage(''), SessionExpiredError);
		assert.equal(connection.status, 'loggedOut');
		await assert.rejects(repository.createFile('/a/b'), SessionExpiredError);
	});

	it('reports an unreachable server', async () => {
		const server = await startServer();
		const { connection } = connect(server);
		await server.stop();
		assert.equal(await connection.ensureChecked(), 'unavailable');
	});

	it('does not follow redirects to other servers', async () => {
		const server = await startServer();
		const other = await startServer();
		const { connection, repository } = connect(server);
		await connection.login('developer', PASSWORD);
		server.redirectTo = other.url.href;
		await assert.rejects(repository.listPackage(''), ConnectionError);
		assert.equal(other.requests.length, 0);
	});
});

describe('certificates', () => {
	it('refuses a self-signed certificate, even with NODE_TLS_REJECT_UNAUTHORIZED=0', async () => {
		const server = await startServer({ certificate: 'a' });
		process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
		try {
			await assert.rejects(sendRequest({ method: 'GET', url: server.url }), CertificateError);
		} finally {
			delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
		}
		const { connection } = connect(server);
		assert.equal(await connection.ensureChecked(), 'certificateUntrusted');
		assert.equal(server.requests.length, 0);
	});

	it('reads the certificate without sending a request', async () => {
		const server = await startServer({ certificate: 'a' });
		const certificate = await fetchServerCertificate(server.url);
		assert.match(certificate.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
		assert.match(certificate.subject, /CN=hana-test-a/);
		assert.equal(certificate.validationError, 'DEPTH_ZERO_SELF_SIGNED_CERT');
		assert.equal(server.requests.length, 0);
	});

	it('accepts only the pinned certificate', async () => {
		const server = await startServer({ certificate: 'a' });
		const { fingerprint256 } = await fetchServerCertificate(server.url);
		const { connection } = connect(server, fingerprint256);
		assert.equal(await connection.login('developer', PASSWORD), 'loggedIn');

		const impostor = await startServer({ certificate: 'b' });
		const other = connect(impostor, fingerprint256);
		assert.equal(await other.connection.login('developer', PASSWORD), 'certificateUntrusted');
		assert.equal(impostor.requests.length, 0, 'nothing may reach an unverified server');
	});

	it('stops trusting a server which starts to use another certificate', async () => {
		const server = await startServer({ certificate: 'a' });
		const { port } = server;
		const { fingerprint256 } = await fetchServerCertificate(server.url);
		const { connection, repository } = connect(server, fingerprint256);
		await connection.login('developer', PASSWORD);
		await server.stop();
		const impostor = await startServer({ certificate: 'b', port });
		await assert.rejects(repository.listPackage(''), CertificateError);
		assert.equal(connection.status, 'certificateUntrusted');
		assert.equal(impostor.requests.length, 0);
	});
});

describe('repository and changes', () => {
	async function loggedIn() {
		const server = await startServer();
		server.packages.add('/pkg').add('/pkg/sub');
		server.files.set('/pkg/a.json', { active: Buffer.from('{"Directory":true}') });
		server.files.set('/pkg/b #1.xsjs', { active: Buffer.from('old'), inactive: Buffer.from('new') });
		const client = connect(server);
		await client.connection.login('developer', PASSWORD);
		return { server, ...client };
	}

	it('lists packages first, with the state of the files', async () => {
		const { repository } = await loggedIn();
		assert.deepEqual((await repository.listPackage('/pkg')).map(e => [e.name, e.isDirectory, e.isActive]), [
			['sub', true, true], ['a.json', false, true], ['b #1.xsjs', false, false]
		]);
	});

	it('reads JSON and special names as plain content', async () => {
		const { repository } = await loggedIn();
		assert.equal(Buffer.from(await repository.readFile('/pkg/a.json')).toString(), '{"Directory":true}');
		assert.equal(Buffer.from(await repository.readFile('/pkg/b #1.xsjs')).toString(), 'new');
		assert.equal(Buffer.from(await repository.readFile('/pkg/b #1.xsjs', 7)).toString(), 'old');
	});

	it('preserves binary content', async () => {
		const { repository } = await loggedIn();
		const content = Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]);
		await repository.createFile('/pkg/image.png');
		await repository.writeFile('/pkg/image.png', content);
		assert.deepEqual(Buffer.from(await repository.readFile('/pkg/image.png')), content);
	});

	it('saves without activating', async () => {
		const { repository, server } = await loggedIn();
		await repository.writeFile('/pkg/a.json', Buffer.from('é'));
		const request = server.requests.at(-1);
		assert.equal(request?.method, 'PUT');
		assert.deepEqual(request?.backPack, { Activate: false });
		assert.equal(request?.headers['content-type'], 'text/plain; charset=utf-8');
		assert.equal(request?.body, 'é');
	});

	it('returns the versions newest first', async () => {
		const { repository } = await loggedIn();
		assert.deepEqual((await repository.listVersions('/pkg/a.json')).map(v => v.version), [7, 3]);
	});

	it('activates one or many files', async () => {
		const { repository, server } = await loggedIn();
		await repository.activate([{ path: '/pkg/a.json', changeId: 'CH-1' }]);
		assert.deepEqual(server.requests.at(-1)?.backPack, { Name: 'a.json', Activate: true, ChangeId: 'CH-1' });

		await repository.activate([{ path: '/pkg/a.json', changeId: 'CH-1' }, { path: '/pkg/sub/c', changeId: 'CH-2' }]);
		assert.equal(server.requests.at(-1)?.url, '/sap/hana/xs/dt/base/file/pkg?parts=meta');
		assert.deepEqual(server.requests.at(-1)?.backPack['ChangeIdList'], [
			{ Path: '/pkg/a.json', ChangeId: 'CH-1' }, { Path: '/pkg/sub/c', ChangeId: 'CH-2' }
		]);
	});

	it('lists and creates changelists', async () => {
		const { changes, server } = await loggedIn();
		assert.deepEqual((await changes.list()).map(c => c.changeId), ['CH-2', 'CH-1']);
		assert.deepEqual(server.requests.at(-1)?.backPack, { User: 'DEVELOPER', Status: 1 });
		assert.equal(await changes.create('Test'), 'NEW-1');
		await changes.findInactiveFiles(['/pkg/sub/x.js']);
		assert.deepEqual(server.requests.at(-1)?.backPack['MassTransferData'], [{ Pkg: 'pkg/sub', Name: 'x.js', Dir: false }]);
	});

	it('edits the description of a changelist', async () => {
		const { changes, server } = await loggedIn();
		await changes.editDescription('CH-1', 'Preço & "ação"');
		const request = server.requests.at(-1);
		assert.equal(request?.url, '/sap/hana/xs/lm/core/ChangeMgmt.xsjs');
		assert.equal(request.headers['content-type'], 'application/x-www-form-urlencoded; charset=UTF-8');
		assert.deepEqual(JSON.parse(request.body), { action: 'editDescription', changeID: 'CH-1', description: 'Preço & "ação"' });
		assert.equal((await changes.list()).at(-1)?.description, 'Preço & "ação"');
		await assert.rejects(changes.editDescription('CH-9', 'x'), /did not confirm.*CH-9: not allowed/);
	});

	it('approves and releases a changelist', async () => {
		const { changes, server } = await loggedIn();
		const states = async () => (await changes.listWithContributors()).map(c => [c.changeId, c.contributors?.map(({ status }) => status)]);
		assert.deepEqual(await states(), [['CH-2', ['pending', 'approved']], ['CH-1', ['approved']]]);
		const { searchParams } = new URL(server.requests.at(-1)?.url ?? '', server.url);
		assert.deepEqual(JSON.parse(searchParams.get('filter') ?? ''), { contributor: ['DEVELOPER'], changeStatus: '1' });

		await assert.rejects(changes.release('CH-2'), /did not confirm the release of CH-2: not allowed/);
		await assert.rejects(changes.approve('CH-2', 'NOBODY', ''), /did not confirm the approval/);
		await changes.approve('CH-2', 'DEVELOPER', 'Olá');
		assert.deepEqual(JSON.parse(server.requests.findLast(({ method }) => method === 'POST')?.body ?? ''), {
			action: 'approveContribution', changeID: 'CH-2', userName: 'DEVELOPER', comment: 'Olá'
		});
		await changes.release('CH-2');
		assert.deepEqual(await states(), [['CH-1', ['approved']]]);
		await assert.rejects(changes.get('CH-9'), /not found/);
	});

	it('lists the changelists without access to the lifecycle management', async () => {
		const { changes, server } = await loggedIn();
		server.hasLifecycleManagement = false;
		assert.deepEqual((await changes.listWithContributors()).map(c => [c.changeId, c.contributors]), [['CH-2', undefined], ['CH-1', undefined]]);
		server.expireSession();
		await assert.rejects(changes.listWithContributors(), SessionExpiredError);
	});

	it('sorts the changelists by number', async () => {
		const { changes, server } = await loggedIn();
		server.descriptions.set('CH-10', 'Change 10');
		assert.deepEqual((await changes.list()).map(c => c.changeId), ['CH-10', 'CH-2', 'CH-1']);
	});

	it('searches changelists', async () => {
		const { changes, server } = await loggedIn();
		server.released.add('CH-1');
		const search = async (filter: Parameters<typeof changes.search>[0]) => {
			const ids = (await changes.search(filter)).map(({ changeId }) => changeId);
			const { searchParams } = new URL(server.requests.at(-1)?.url ?? '', server.url);
			return [ids, JSON.parse(searchParams.get('filter') ?? '')] as const;
		};
		assert.deepEqual(await search({}), [['CH-2', 'CH-1'], {}]);
		assert.deepEqual(await search({ user: 'OTHER' }), [['CH-2'], { contributor: ['OTHER'] }]);
		assert.deepEqual(await search({ status: 2 }), [['CH-1'], { changeStatus: '2' }]);
		assert.deepEqual(await search({ changeId: 'CH-1' }), [['CH-1'], { changeID: 'CH-1' }]);
		assert.deepEqual(await search({ releasedFrom: '2023-03-01', releasedTo: '2023-04-15' }), [
			['CH-1'], { releasedFrom: '2023-03-01 00:00:00.000', releasedTo: '2023-04-15 23:59:59.999' }
		]);
		assert.match(server.requests.at(-1)?.url ?? '', /2023-03-01%2000/);
		assert.deepEqual((await search({ releasedFrom: '2023-04-16' }))[0], []);
		await search({ user: 'A+B C' });
		assert.deepEqual((await search({ user: 'A+B C' }))[1], { contributor: ['A+B C'] });

		// Another API would not apply the same filter
		server.hasLifecycleManagement = false;
		await assert.rejects(changes.search({ status: 2 }), /403/);
	});
});
