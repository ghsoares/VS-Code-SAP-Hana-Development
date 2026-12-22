import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { changelistCommands } from '../../src/commands/changelistCommands';
import type { Tenant } from '../../src/tenants/tenant';
import { TenantRegistry } from '../../src/tenants/tenantRegistry';
import { ChangelistTreeProvider } from '../../src/views/changelistTree';
import { ChangelistNode, TenantNode } from '../../src/views/nodes';
import { FakeHana } from '../fakeHana';

suite('Changelists', () => {
	let server: FakeHana;
	let tenant: Tenant;
	let changelistTree: ChangelistTreeProvider;
	let refreshes = 0;
	let answer: string | undefined;
	let options: vscode.InputBoxOptions | undefined;
	let confirmation: string | undefined;
	const { showInputBox, showQuickPick, showWarningMessage } = vscode.window;

	setup(async () => {
		server = await FakeHana.start();
		const secrets = new Map<string, string>();
		const registry = new TenantRegistry(
			{ keys: () => [], get: <T>() => undefined as T, update: () => Promise.resolve() },
			{
				onDidChange: new vscode.EventEmitter<vscode.SecretStorageChangeEvent>().event,
				keys: () => Promise.resolve([...secrets.keys()]),
				get: key => Promise.resolve(secrets.get(key)),
				store: (key, value) => { secrets.set(key, value); return Promise.resolve(); },
				delete: key => { secrets.delete(key); return Promise.resolve(); }
			},
			{ debug: () => { }, warn: () => { } }
		);
		tenant = await registry.add({ name: 'DEV', baseUrl: server.url.origin });
		await tenant.connection.login('developer', 'p&ss=wörd');
		changelistTree = new ChangelistTreeProvider(registry);
		refreshes = 0;
		changelistTree.onDidChangeTreeData(() => refreshes++);
		vscode.window.showInputBox = (inputOptions?: vscode.InputBoxOptions) => {
			options = inputOptions;
			return Promise.resolve(answer);
		};
		Object.assign(vscode.window, {
			showQuickPick: (items: unknown[]) => Promise.resolve(items[0]),
			showWarningMessage: () => Promise.resolve(confirmation)
		});
	});
	teardown(async () => {
		Object.assign(vscode.window, { showInputBox, showQuickPick, showWarningMessage });
		changelistTree.dispose();
		await server.stop();
	});

	const load = async () => (await changelistTree.getChildren(new TenantNode(tenant)))
		.filter(node => node instanceof ChangelistNode);
	const run = async (name: string, node: unknown) => {
		await (changelistCommands({ changelistTree })[`sapHanaStudio.changelists.${name}`] ?? assert.fail())(node);
	};
	const edit = (node: unknown) => run('editDescription', node);
	const contexts = async () => (await load()).map(node => changelistTree.getTreeItem(node).contextValue);

	test('creates an empty changelist', async () => {
		const node = new TenantNode(tenant);
		answer = undefined;
		await run('create', node);
		assert.ok(!server.requests.some(({ method, url }) => method === 'POST' && url.endsWith('/change')));
		assert.ok(options?.validateInput?.(' '));

		answer = 'Preço & ação';
		await run('create', node);
		assert.equal(refreshes, 1);
		assert.deepEqual((await load()).map(({ changelist }) => [changelist.changeId, changelist.description])[0], ['NEW-1', 'Preço & ação']);

		server.trackChanges = false;
		await assert.rejects(run('create', node), /Change tracking is not enabled/);
	});

	test('edits the description', async () => {
		answer = ' New description ';
		await edit((await load())[0]);
		assert.equal(options?.value, 'Change 2');
		assert.ok(options.validateInput?.(' '));
		assert.equal(refreshes, 1);
		assert.deepEqual((await load()).map(node => node.changelist.description), ['New description', 'Change 1']);
	});

	test('sends nothing when cancelled or unchanged', async () => {
		const [node] = await load();
		const requests = server.requests.length;
		for (answer of [undefined, 'Change 2']) await edit(node);
		assert.equal(server.requests.length, requests);
		assert.equal(refreshes, 0);
	});

	test('fails when the server does not confirm', async () => {
		answer = 'New description';
		const [node] = await load();
		server.descriptions.clear();
		await assert.rejects(edit(node), /did not confirm/);
		assert.equal(refreshes, 0);
	});

	test('approves and releases after a confirmation', async () => {
		assert.deepEqual(await contexts(), ['changelist.pending', 'changelist.approved']);
		const [node] = await load();
		await assert.rejects(run('release', node), /needs the approval of the contribution of DEVELOPER/);

		answer = undefined;
		confirmation = 'Approve';
		await run('approve', node);
		answer = '';
		confirmation = undefined;
		await run('approve', node);
		assert.deepEqual(await contexts(), ['changelist.pending', 'changelist.approved']);

		confirmation = 'Approve';
		await run('approve', node);
		assert.deepEqual(await contexts(), ['changelist.approved', 'changelist.approved']);
		await assert.rejects(run('approve', node), /nothing to approve/);

		await run('release', node); // Not confirmed
		assert.equal(server.released.size, 0);
		confirmation = 'Release';
		await run('release', node);
		assert.deepEqual([...server.released], ['CH-2']);
		assert.deepEqual(await contexts(), ['changelist.approved']);
		await assert.rejects(run('release', node), /already released/);
	});

	test('offers no approval when the contributors are not known', async () => {
		server.hasLifecycleManagement = false;
		assert.deepEqual(await contexts(), ['changelist', 'changelist']);
	});

	test('refreshes only the changelists, and copies the text', async () => {
		const requests = server.requests.length;
		await run('refresh', new TenantNode(tenant));
		assert.equal(refreshes, 1);
		assert.equal(server.requests.length, requests);

		const { clipboard } = vscode.env;
		const previous = await clipboard.readText();
		await run('copyText', (await load())[0]);
		assert.equal(await clipboard.readText(), 'CH-2 Change 2');
		await clipboard.writeText(previous);
	});
});
