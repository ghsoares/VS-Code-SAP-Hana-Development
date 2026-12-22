import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import * as net from 'node:net';
import * as vscode from 'vscode';
import { fetchServerCertificate } from '../../src/core/httpClient';
import { RepositoryFileSystem } from '../../src/fileSystem/repositoryFileSystem';
import { TenantRegistry } from '../../src/tenants/tenantRegistry';
import type { TenantConfig } from '../../src/tenants/tenant';
import { FakeHana } from '../fakeHana';

const PASSWORD = 'p&ss=wörd';

class MemoryState implements vscode.Memento {
	readonly values = new Map<string, unknown>();
	keys = () => [...this.values.keys()];
	get<T>(key: string, fallback?: T): T { return (this.values.get(key) ?? fallback) as T; }
	update(key: string, value: unknown): Promise<void> { this.values.set(key, value); return Promise.resolve(); }
}

class MemorySecrets implements vscode.SecretStorage {
	readonly values = new Map<string, string>();
	onDidChange = new vscode.EventEmitter<vscode.SecretStorageChangeEvent>().event;
	keys = () => Promise.resolve([...this.values.keys()]);
	get = (key: string) => Promise.resolve(this.values.get(key));
	store = (key: string, value: string) => { this.values.set(key, value); return Promise.resolve(); };
	delete = (key: string) => { this.values.delete(key); return Promise.resolve(); };
}

function createRegistry(state = new MemoryState(), secrets = new MemorySecrets()) {
	return { state, secrets, registry: new TenantRegistry(state, secrets, { debug: () => { }, warn: () => { } }) };
}

suite('Extension', () => {
	test('registers every contributed command', async () => {
		const extension = vscode.extensions.all.find(e => (e.packageJSON as { name: string }).name === 'sap-hana-studio');
		assert.ok(extension);
		await extension.activate();
		const registered = new Set(await vscode.commands.getCommands());
		const { contributes } = extension.packageJSON as { contributes: { commands: { command: string }[] } };
		assert.deepEqual(contributes.commands.map(c => c.command).filter(c => !registered.has(c)), []);
	});
});

suite('Tenants', () => {
	test('imports the tenants of the previous version', async () => {
		const { state, secrets, registry } = createRegistry();
		await state.update('sapHanaStudio.tenants', [['DEV', 'http://hana:8000/']]);
		await secrets.store('sapHanaStudio.tenant_DEV', '["x=1"]');
		await registry.load();
		assert.deepEqual(registry.get('dev')?.config, { name: 'DEV', baseUrl: 'http://hana:8000' } satisfies TenantConfig);
		assert.equal(secrets.values.size, 0);

		const reloaded = createRegistry(state, secrets).registry;
		await reloaded.load();
		assert.equal(reloaded.all.length, 1);
	});

	test('does not keep anything of the old server when the URL changes', async () => {
		const [server, other] = await Promise.all([FakeHana.start(), FakeHana.start()]);
		try {
			const { secrets, registry } = createRegistry();
			await registry.add({ name: 'FIRST', baseUrl: 'https://first' });
			const certificate = { fingerprint256: 'x', subject: '', validTo: '' };
			const tenant = await registry.add({ name: 'DEV', baseUrl: server.url.origin, allowHttp: true, certificate });
			await registry.add({ name: 'LAST', baseUrl: 'https://last' });
			await tenant.connection.login('developer', PASSWORD);
			assert.equal(secrets.values.size, 1);

			const moved = await registry.changeUrl(tenant, { baseUrl: other.url.origin });
			assert.equal(registry.get('dev'), moved);
			assert.deepEqual(registry.all.map(({ name }) => name), ['FIRST', 'DEV', 'LAST']);
			assert.deepEqual(moved.config, { name: 'DEV', baseUrl: other.url.origin });
			assert.equal(secrets.values.size, 0);
			assert.equal(await moved.connection.ensureChecked(), 'loggedOut');
			assert.equal(other.requests.at(-1)?.headers.cookie, undefined);
		} finally {
			await Promise.all([server.stop(), other.stop()]);
		}
	});
});

suite('File system', () => {
	let server: FakeHana;
	let fileSystem: RepositoryFileSystem;
	const uri = (path: string, query = '') => vscode.Uri.from({ scheme: 'sapHanaStudio', authority: 'dev', path, query });

	setup(async () => {
		server = await FakeHana.start();
		server.packages.add('/pkg');
		server.files.set('/pkg/a.js', { active: Buffer.from('old'), inactive: Buffer.from('new') });
		const { registry } = createRegistry();
		const tenant = await registry.add({ name: 'DEV', baseUrl: server.url.origin });
		await tenant.connection.login('developer', PASSWORD);
		fileSystem = new RepositoryFileSystem(registry);
	});
	teardown(() => server.stop());

	test('reads and writes', async () => {
		assert.deepEqual(await fileSystem.readDirectory(uri('/pkg')), [['a.js', vscode.FileType.File]]);
		await fileSystem.writeFile(uri('/pkg/b.js'), Buffer.from('b'), { create: true, overwrite: true });
		assert.equal(server.files.get('/pkg/b.js')?.inactive?.toString(), 'b');
		await assert.rejects(async () => fileSystem.stat(uri('/pkg/missing')), { code: 'FileNotFound' });
	});

	test('does not write to versions', async () => {
		const version = uri('/pkg/a.js', 'version=7');
		assert.equal((await fileSystem.stat(version)).permissions, vscode.FilePermission.Readonly);
		await assert.rejects(fileSystem.writeFile(version, Buffer.from('x'), { create: true, overwrite: true }), { code: 'NoPermissions' });
		assert.equal(server.files.get('/pkg/a.js')?.inactive?.toString(), 'new');
	});
});

// VS Code replaces the agent of the requests, except for "localhost" and "127.0.0.1".
// Therefore another loopback address is needed to test what happens with real tenants.
suite('Certificate pinning with the network stack of VS Code', () => {
	const host = '127.0.0.2';
	const servers: FakeHana[] = [];
	const start = async (certificate: 'a' | 'b') => {
		const server = await FakeHana.start({ certificate, host });
		servers.push(server);
		return server;
	};

	suiteSetup(function () {
		if (process.platform === 'darwin') this.skip(); // Only 127.0.0.1 is available by default
	});
	teardown(async () => {
		await Promise.all(servers.splice(0).map(server => server.stop()));
	});

	async function checkPinning(): Promise<void> {
		const server = await start('a');
		const impostor = await start('b');
		const { registry } = createRegistry();
		const untrusted = await registry.add({ name: 'untrusted', baseUrl: server.url.origin });
		assert.equal(await untrusted.connection.ensureChecked(), 'certificateUntrusted');
		assert.equal(server.requests.length, 0);

		const certificate = await fetchServerCertificate(server.url);
		assert.equal(server.requests.length, 0);

		const trusted = await registry.add({ name: 'trusted', baseUrl: server.url.origin, certificate });
		assert.equal(await trusted.connection.login('developer', PASSWORD), 'loggedIn');

		const intercepted = await registry.add({ name: 'intercepted', baseUrl: impostor.url.origin, certificate });
		assert.equal(await intercepted.connection.login('developer', PASSWORD), 'certificateUntrusted');
		assert.equal(impostor.requests.length, 0);
	}

	test('direct connection', checkPinning);

	test('through a proxy', async () => {
		let tunnels = 0;
		const proxy = http.createServer().on('connect', (request: http.IncomingMessage, client: net.Socket) => {
			tunnels++;
			const [target, port] = (request.url ?? '').split(':');
			const upstream = net.connect(Number(port), target, () => {
				client.write('HTTP/1.1 200 OK\r\n\r\n');
				upstream.pipe(client).pipe(upstream);
			});
			upstream.on('error', () => client.destroy());
			client.on('error', () => upstream.destroy());
		});
		await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
		const settings = vscode.workspace.getConfiguration('http');
		try {
			const { port } = proxy.address() as net.AddressInfo;
			await settings.update('proxy', `http://127.0.0.1:${port}`, vscode.ConfigurationTarget.Global);
			await checkPinning();
			assert.ok(tunnels > 0, 'the proxy was not used');
		} finally {
			await settings.update('proxy', undefined, vscode.ConfigurationTarget.Global);
			proxy.closeAllConnections();
			proxy.close();
		}
	});
});
