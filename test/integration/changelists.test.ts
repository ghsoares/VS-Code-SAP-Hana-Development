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
		options = undefined;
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
		const changes = () => server.requests.filter(({ method, url }) => method === 'POST' && url.includes('ChangeMgmt'));
		for (answer of [undefined, 'Change 2']) await edit(node);
		assert.deepEqual(changes(), []);
		assert.equal(refreshes, 0);
	});

	test('fails when the server does not confirm', async () => {
		const [node] = await load();
		vscode.window.showInputBox = () => {
			server.descriptions.clear();
			return Promise.resolve('New description');
		};
		await assert.rejects(edit(node), /did not confirm/);
		assert.equal(refreshes, 0);
	});

	test('only edits open changelists of the user', async () => {
		const [second, first] = await load();
		answer = 'New description';

		// Changed after they were listed
		server.released.add('CH-1');
		server.contributors.set('CH-2', { OTHER: 1 });
		await assert.rejects(edit(first), /CH-1 is not open \(status: released\)/);
		await assert.rejects(edit(second), /You are not a contributor of CH-2/);
		assert.equal(options, undefined);
		assert.equal(refreshes, 2);
		assert.deepEqual([...server.descriptions.values()], ['Change 1', 'Change 2']);

		changelistTree.setFilter(tenant, {});
		assert.deepEqual(await contexts(), ['changelist.pending', 'changelist.released']);
	});

	test('approves and releases after a confirmation', async () => {
		assert.deepEqual(await contexts(), ['changelist.pending.editable', 'changelist.approved.editable']);
		const [node] = await load();
		await assert.rejects(run('release', node), /needs the approval of the contribution of DEVELOPER/);

		answer = undefined;
		confirmation = 'Approve';
		await run('approve', node);
		answer = '';
		confirmation = undefined;
		await run('approve', node);
		assert.deepEqual(await contexts(), ['changelist.pending.editable', 'changelist.approved.editable']);

		confirmation = 'Approve';
		await run('approve', node);
		assert.deepEqual(await contexts(), ['changelist.approved.editable', 'changelist.approved.editable']);
		await assert.rejects(run('approve', node), /nothing to approve/);

		await run('release', node); // Not confirmed
		assert.equal(server.released.size, 0);
		confirmation = 'Release';
		await run('release', node);
		assert.deepEqual([...server.released], ['CH-2']);
		assert.deepEqual(await contexts(), ['changelist.approved.editable']);
		await assert.rejects(run('release', node), /already released/);
	});

	test('offers no approval when the contributors are not known', async () => {
		server.hasLifecycleManagement = false;
		assert.deepEqual(await contexts(), ['changelist.editable', 'changelist.editable']);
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

	test('filters until the filter is cleared', async () => {
		server.released.add('CH-1');
		const node = new TenantNode(tenant);
		const ids = async () => (await load()).map(({ changelist }) => changelist.changeId);
		const choose = (...labels: string[]) => Object.assign(vscode.window, {
			showQuickPick: (items: vscode.QuickPickItem[]) => {
				const label = labels.shift();
				return Promise.resolve(label && (items.find(item => item.label.endsWith(label)) ?? assert.fail(label)));
			}
		});
		assert.deepEqual(await ids(), ['CH-2']);

		choose('Status', 'released', 'Apply');
		await run('filter', node);
		assert.deepEqual(await ids(), ['CH-1']);
		assert.deepEqual(await contexts(), ['changelist.released']);
		assert.equal(changelistTree.getTreeItem(node).description, 'filter: DEVELOPER, released');
		assert.equal(changelistTree.getTreeItem(node).contextValue, 'tenant.loggedIn.filtered');

		choose('Contributor'); // Then gives up
		answer = 'OTHER';
		await run('filter', node);
		assert.deepEqual(await ids(), ['CH-1']);

		choose('Status', 'any', 'Contributor', 'Apply');
		await run('filter', node);
		assert.deepEqual(await ids(), ['CH-2']);

		choose('Changelist ID', 'Apply');
		answer = 'CH-1';
		await run('filter', node);
		assert.deepEqual(changelistTree.getFilter(tenant), { changeId: 'CH-1' });
		assert.deepEqual(await ids(), ['CH-1']);

		await run('clearFilter', node);
		choose('Released From', 'Apply');
		answer = '2023-04-01';
		await run('filter', node);
		assert.deepEqual(changelistTree.getFilter(tenant), { user: 'DEVELOPER', status: 2, releasedFrom: '2023-04-01' });
		assert.deepEqual(await ids(), ['CH-1']);
		choose('Released Until', 'Apply');
		answer = '2023-04-10';
		await run('filter', node);
		assert.ok(options?.validateInput?.('2023-03-31'));
		assert.ok(options?.validateInput?.('10/04/2023'));
		assert.equal(options?.validateInput?.('2023-04-01'), undefined);
		assert.deepEqual(await ids(), []);
		assert.equal(changelistTree.getTreeItem(node).description, 'filter: DEVELOPER, released, from 2023-04-01, until 2023-04-10');

		await run('clearFilter', node);
		assert.deepEqual(await ids(), ['CH-2']);
		assert.equal(changelistTree.getTreeItem(node).contextValue, 'tenant.loggedIn');

		choose('Apply'); // The default filter
		await run('filter', node);
		assert.equal(changelistTree.getFilter(tenant), undefined);
	});
});
