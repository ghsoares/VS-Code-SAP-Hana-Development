import * as vscode from 'vscode';
import { SapFileTreeEntry, SapFileTreeItem, SapFileTreeProvider, SapFolderTreeItem, SapTenantTreeItem } from './sapFileTreeProvider';
import { FileVersion, LoginStatus, SapTenant } from './sapTenant';
import { SapFileSystemProvider } from './sapFileSystemProvider';
import { SapFileDecorationProvider } from './sapFileDecorationProvider';
import { SapChangelistTreeProvider } from './sapChangelistTreeProvider';
import { formatDate } from './util';
import path from 'path';

export function activate(context: vscode.ExtensionContext) {
	const tenants: Map<string, SapTenant> = new Map();

	context.globalState.get<[string, string][]>('sapHanaStudio.tenants', []).forEach(t => {
		tenants.set(t[0], new SapTenant(t[0], t[1], context.secrets));
	});

	const fileTreeProvider = new SapFileTreeProvider(tenants);
	const changelistTreeProvider = new SapChangelistTreeProvider(tenants)
	const fileProvider = new SapFileSystemProvider(tenants);
	const fileDecorationProvider = new SapFileDecorationProvider();

	const fileTreeView = vscode.window.createTreeView('sapHanaStudioExplorer', { treeDataProvider: fileTreeProvider });
	const changelistsTreeView = vscode.window.createTreeView('sapHanaStudioChangelists', { treeDataProvider: changelistTreeProvider });

	const saveTenants = async () => {
		const saveTenants: [string, string][] = Array.from(tenants.values()).map(t => [t.name, t.baseUrl]);
		await context.globalState.update('sapHanaStudio.tenants', saveTenants);
	};

	context.subscriptions.push(vscode.workspace.registerFileSystemProvider('sapHanaStudio', fileProvider, { isCaseSensitive: true }));

	context.subscriptions.push(vscode.window.registerFileDecorationProvider(fileDecorationProvider));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.login', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus == LoginStatus.LoggedIn) {
			vscode.window.showInformationMessage(`Already logged in.`)
			return;
		}
		if (tenant.loginStatus == LoginStatus.NeedPasswordChange) {
			vscode.window.showInformationMessage(`Need password change first.`)
			return;
		}

		const usernameInput: string = await vscode.window.showInputBox({
			title: "Username",
			placeHolder: "Insert the username",
			ignoreFocusOut: true
		});
		if (usernameInput == '' || usernameInput == null) return;
		const passwordInput: string = await vscode.window.showInputBox({
			title: "Password",
			password: true,
			placeHolder: "Insert the password",
			ignoreFocusOut: true
		});
		if (passwordInput == '' || passwordInput == null) return;

		vscode.window.withProgress({
			title: "Logging in...",
			location: vscode.ProgressLocation.Notification
		}, () => {
			return tenant.login(usernameInput, passwordInput).then(status => {
				switch (status) {
					case LoginStatus.LoggedIn: {
						vscode.window.showInformationMessage('Logged successfully!');
					} break;
					case LoginStatus.Unavailable: {
						vscode.window.showErrorMessage(`'${tenant.name}' is not available`);
					} break;
					case LoginStatus.NeedPasswordChange: {
						vscode.window.showWarningMessage(`Must change '${tenant.name}' tenant password`);
					} break;
				}
				item.loginStatus = status;
				item.updateContext();
				fileTreeProvider.refresh(item);
			}).catch(err => {
				vscode.window.showErrorMessage(`Couldn't login: ${err}`);
			});
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.logout', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = tenants.get(item.tenantName);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showInformationMessage(`Not logged in.`)
			return;
		}

		vscode.window.withProgress({
			title: "Logging out...",
			location: vscode.ProgressLocation.Notification
		}, () => {
			return tenant.logout().then(status => {
				if (status == LoginStatus.NotLogged) {
					vscode.window.showInformationMessage('Logged out successfully!');
					item.loginStatus = LoginStatus.NotLogged;
					item.updateContext();
					fileTreeProvider.refresh(item);
				}
			}).catch(err => {
				vscode.window.showErrorMessage(`Couldn't logout: ${err}`);
			});
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.addTenant', async () => {
		const nameInput: string = await vscode.window.showInputBox({
			title: "Name",
			placeHolder: "Insert the tenant name",
			ignoreFocusOut: true
		});
		if (nameInput == '' || nameInput == null) return;

		if (tenants.has(nameInput)) {
			vscode.window.showErrorMessage(`Tenant '${nameInput}' already exists`);
			return;
		}

		const urlInput: string = await vscode.window.showInputBox({
			title: "URL",
			placeHolder: "Insert the tenant URL (with port)",
			ignoreFocusOut: true
		});
		if (urlInput == '' || urlInput == null) return;

		let uri = vscode.Uri.parse(urlInput);
		uri = vscode.Uri.from({
			scheme: uri.scheme || 'http',
			authority: uri.authority,
			path: uri.path
		});

		const tenant = new SapTenant(nameInput, uri.toString(), context.secrets);
		tenants.set(nameInput, tenant);

		await saveTenants();

		fileTreeProvider.refresh();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.deleteTenant', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to delete '${item.tenantName}' Tenant?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		tenants.delete(item.tenantName);
		await saveTenants();
		fileTreeProvider.refresh();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.newFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFileTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const filename: string = await vscode.window.showInputBox({
			title: "File name",
			placeHolder: "Insert the new file's name",
			ignoreFocusOut: true
		});
		if (filename == null || filename == '') return;

		const newPath = item.path.with({
			path: item.path.path + '/' + filename
		});

		const file = await vscode.window.withProgress({
			title: "Creating file...",
			location: vscode.ProgressLocation.Notification
		}, () => {
			return tenant.newFile(newPath)
		});

		vscode.window.showInformationMessage('File created!');
		fileTreeProvider.refresh(item);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.activateFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to activate '${item.path.path}' file?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		vscode.window.withProgress({
			title: `Activating '${item.path.path}'...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			await tenant.activateFiles([item.path]);
			vscode.window.showInformationMessage(`${item.path.path} activated successfully!`);
			item.active = true;
			item.updateContext();
			fileTreeProvider.refresh(item);
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.revertFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to revert '${item.path.path}' file?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		vscode.window.withProgress({
			title: `Reverting '${item.path.path}'...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			await tenant.revertFiles([item.path]);
			vscode.window.showInformationMessage(`${item.path.path} reverted successfully!`);
			item.active = true;
			item.updateContext();
			fileTreeProvider.refresh(item);
			fileProvider.emitChanged(item.path);
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.compareWithActive', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const versions = await vscode.window.withProgress({
			title: `Getting '${item.path.path}' versions...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			return tenant.getFileVersions(item.path);
		});

		const latestVersion = versions[0].version;

		const leftUri = item.path.with({
			query: `version=${latestVersion}`
		});
		const rightUri = item.path;

		vscode.commands.executeCommand('vscode.diff', leftUri, rightUri);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.compareVersions', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const versions = await vscode.window.withProgress({
			title: `Getting '${item.path.path}' versions...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			return tenant.getFileVersions(item.path);
		});

		type VersionPickItem = vscode.QuickPickItem & FileVersion;
		const versionItems: VersionPickItem[] = versions.map(v => ({
			...v,
			label: `${String(v.version).padEnd(16, ' ')} - ${String(v.activatedBy).padEnd(16, ' ')} - ${formatDate(v.activatedAt)}`
		}));

		const leftVersion = await vscode.window.showQuickPick(versionItems, {
			ignoreFocusOut: true,
			title: 'Select version to compare from'
		});
		if (leftVersion == null) return;
		versionItems.splice(versionItems.indexOf(leftVersion), 1);
		const rightVersion = await vscode.window.showQuickPick(versionItems, {
			title: 'Select version to compare to'
		});
		if (rightVersion == null) return;

		const leftUri = item.path.with({
			query: `version=${leftVersion.version}`
		});
		const rightUri = item.path.with({
			query: `version=${rightVersion.version}`
		});

		vscode.commands.executeCommand('vscode.diff', leftUri, rightUri);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.checkoutVersion', async (item: SapFileTreeEntry) => { 
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const versions = await vscode.window.withProgress({
			title: `Getting '${item.path.path}' versions...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			return tenant.getFileVersions(item.path);
		});

		type VersionPickItem = vscode.QuickPickItem & FileVersion;
		const versionItems: VersionPickItem[] = versions.map(v => ({
			...v,
			label: `${String(v.version).padEnd(16, ' ')} - ${String(v.activatedBy).padEnd(16, ' ')} - ${formatDate(v.activatedAt)}`
		}));

		const version = await vscode.window.showQuickPick(versionItems, {
			ignoreFocusOut: true,
			title: 'Select version to compare from'
		});
		if (version == null) return;

		const uri = item.path.with({
			query: `version=${version.version}`
		});

		vscode.commands.executeCommand('vscode.open', uri);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.copyFilePath', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapFileTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		await vscode.env.clipboard.writeText(item.path.path);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.activateAll', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapFolderTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to activate all in '${item.path.path}' package?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		vscode.window.withProgress({
			title: `Activating all under '${item.path.path}'...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			await tenant.activateFiles([item.path], true);
			vscode.window.showInformationMessage(`Files under '${item.path.path}' activated successfully!`);
			fileTreeProvider.refresh(item);
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.checkInactive', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapFolderTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.path.authority);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const files = await vscode.window.withProgress({
			title: `Locating inactive files under '${item.path.path}'...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			const files = await tenant.checkChangedFiles([item.path], true);
			const inactiveFiles = files.unassigned.concat(
				files.assigned.map(f => f.path)
			).concat(
				files.assignedNotContributor.map(f => f.path)
			);
			return inactiveFiles;
		});
		
		if (files.length == 0) {
			vscode.window.showInformationMessage(`No inactive files found under '${item.path.path}'`);
		} else {
			const inactiveContent = files.map(f => '- ' + f).join('\n');
			vscode.workspace.openTextDocument({ content: `Inactive files under '${item.path.path}':\n${inactiveContent}` });
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.refresh', (item: SapFileTreeEntry) => {
		if (item == null) {
			tenants.forEach(tenant => {
				tenant.loginStatus = LoginStatus.Unchecked;
			});
			fileTreeProvider.refresh();
		} else if (item instanceof SapTenantTreeItem) {
			const tenant = tenants.get(item.tenantName);
			tenant.loginStatus = LoginStatus.Unchecked;
			fileTreeProvider.refresh(item);
		} else {
			fileTreeProvider.refresh(item);
		}
	}));

	vscode.workspace.onDidSaveTextDocument((document: vscode.TextDocument) => {
		if (document.uri.scheme == 'sapHanaStudio') {
			fileTreeProvider.refreshPath(document.uri, true);
		}
	});
}

// This method is called when your extension is deactivated
export function deactivate() { }
