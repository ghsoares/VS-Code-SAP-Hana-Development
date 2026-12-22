import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { RepositoryNode } from '../../src/views/nodes';
import type { RepositoryTreeProvider } from '../../src/views/repositoryTree';
import { FakeHana } from '../fakeHana';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const run = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);

/** Uses the real view, because which packages are loaded again is decided by VS Code. */
suite('Explorer refresh', () => {
	let server: FakeHana;
	const nodes = new Map<string, RepositoryNode>();
	const { createTreeView, showInputBox, showWarningMessage } = vscode.window;

	const listedPackages = () => server.requests
		.filter(request => request.method === 'GET' && /\/base\/file.*depth=1$/.test(request.url) && !request.url.includes('.js?'))
		.map(request => request.url.replace(/^.*\/base\/file|\?.*$/g, '')).sort();

	async function listedDuring(action: () => unknown): Promise<string[]> {
		await sleep(500);
		server.requests.length = 0;
		await action();
		await sleep(1200);
		return listedPackages();
	}

	async function expandAll(): Promise<void> {
		await run('sapHanaStudioExplorer.focus');
		// Goes to each row from the top, because expanding an open item moves the focus to its first child
		for (let row = 0; row < 11; row++) {
			await run('list.focusFirst');
			for (let i = 0; i < row; i++) await run('list.focusDown');
			await run('list.expand');
			await sleep(200);
		}
	}

	suiteSetup(async function () {
		this.timeout(60000);
		server = await FakeHana.start();
		['/a', '/a/a1', '/a/a1/deep', '/a/a2', '/b'].forEach(path => {
			server.packages.add(path);
			server.files.set(`${path}/f.js`, { active: Buffer.from('x') });
		});

		// Answer the prompts, and get the nodes which are shown by VS Code
		const answers = ['T1', server.url.href, 'developer', 'p&ss=wörd'];
		Object.assign(vscode.window, {
			showInputBox: () => Promise.resolve(answers.shift()),
			showWarningMessage: (_message: string, _options: unknown, action: string) => Promise.resolve(action),
			createTreeView: (id: string, options: vscode.TreeViewOptions<RepositoryNode>) => {
				if (id === 'sapHanaStudioExplorer') {
					const provider = options.treeDataProvider as RepositoryTreeProvider;
					const getTreeItem = provider.getTreeItem.bind(provider);
					provider.getTreeItem = node => {
						nodes.set((node).path, node);
						return getTreeItem(node);
					};
				}
				return createTreeView(id, options);
			}
		});
		const extension = vscode.extensions.all.find(e => (e.packageJSON as { name: string }).name === 'sap-hana-studio');
		assert.equal(extension?.isActive, false, 'this suite must run before the extension is activated');
		await extension.activate();

		await run('sapHanaStudio.addTenant');
		await run('sapHanaStudioExplorer.focus');
		await sleep(1000);
		await run('sapHanaStudio.login', nodes.get(''));
		await sleep(500);
		await expandAll();
		assert.ok(nodes.has('/a/a1/deep/f.js') && nodes.has('/b/f.js'), 'the packages were not expanded');
	});

	suiteTeardown(async () => {
		Object.assign(vscode.window, { createTreeView, showInputBox, showWarningMessage });
		await server.stop();
	});

	test('saving a file reloads only its package and keeps the others open', async () => {
		const uri = nodes.get('/a/f.js')?.uri;
		assert.ok(uri);
		const document = await vscode.workspace.openTextDocument(uri);
		const edit = new vscode.WorkspaceEdit();
		edit.insert(uri, new vscode.Position(0, 0), 'y');
		assert.ok(await vscode.workspace.applyEdit(edit));
		assert.deepEqual(await listedDuring(async () => assert.ok(await document.save())), ['/a']);
		assert.equal(server.files.get('/a/f.js')?.inactive?.toString(), 'yx');
		const file = nodes.get('/a/f.js');
		assert.ok(file != null && 'isActive' in file && !file.isActive, 'the state of the file was not updated');
		assert.deepEqual(await listedDuring(expandAll), [], 'some package was closed');
	});

	test('refreshing a package sends one request and closes the packages inside of it', async () => {
		assert.deepEqual(await listedDuring(() => run('sapHanaStudio.explorer.refresh', nodes.get('/a'))), ['/a']);
		assert.deepEqual(await listedDuring(expandAll), ['/a/a1', '/a/a1/deep', '/a/a2']);
	});

	test('refreshing a tenant sends one request and closes its packages', async () => {
		assert.deepEqual(await listedDuring(() => run('sapHanaStudio.explorer.refresh', nodes.get(''))), ['']);
		assert.deepEqual(await listedDuring(expandAll), ['/a', '/a/a1', '/a/a1/deep', '/a/a2', '/b']);
	});
});
