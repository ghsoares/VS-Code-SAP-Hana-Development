import * as vscode from 'vscode';
import { SapFileTreeEntry, SapFileTreeItem, SapFileTreeProvider, SapFolderTreeItem } from './filesystem/sapFileTreeProvider';
import { FileVersion, LoginStatus, SapTenant } from './tenant/sapTenant';
import { SapTenantTreeItem } from './tenant/sapTreeProvider';
import { SapFileSystemProvider } from './filesystem/sapFileSystemProvider';
import { SapFileDecorationProvider } from './filesystem/sapFileDecorationProvider';
import { SapChangelistTreeEntry, SapChangelistTreeItem, SapChangelistTreeProvider } from './changelist/sapChangelistTreeProvider';
import { compareArray, formatDate, joinPath } from './util';
import path from 'path';
import { SapCahngelistDecorationProvider } from './changelist/sapChangelistDecorationProvider';



export function activate(context: vscode.ExtensionContext) {
	const tenants: Map<string, SapTenant> = new Map();

	context.globalState.get<[string, URL][]>('sapHanaStudio.tenants', []).forEach(t => {
		tenants.set(t[0], new SapTenant(t[0], new URL(t[1]), context.secrets));
	});

	tenants.forEach((tenant, tenantName) => {
		tenant.events.on('loginStatusChanged', () => {
			switch (tenant.loginStatus) {
				case LoginStatus.LoggedIn:
					vscode.window.showInformationMessage(`Tenant '${tenantName}' logged in`);
					break;
				case LoginStatus.NotLogged:
					vscode.window.showInformationMessage(`Tenant '${tenantName}' logged out`);
					break;
				case LoginStatus.NeedPasswordChange:
					vscode.window.showInformationMessage(`Tenant '${tenantName}' needs to change the password`);
					break;
				case LoginStatus.Unavailable:
					vscode.window.showInformationMessage(`Tenant '${tenantName}' is unavailable`);
					break;
			}
		});
	});

	const fileTreeProvider = new SapFileTreeProvider(tenants);
	const changelistTreeProvider = new SapChangelistTreeProvider(tenants)
	const fileProvider = new SapFileSystemProvider(tenants);
	const fileDecorationProvider = new SapFileDecorationProvider();
	const changelistDecorationProvider = new SapCahngelistDecorationProvider();

	const fileTreeView = vscode.window.createTreeView('sapHanaStudioExplorer', { treeDataProvider: fileTreeProvider, canSelectMany: true });
	const changelistsTreeView = vscode.window.createTreeView('sapHanaStudioChangelists', { treeDataProvider: changelistTreeProvider });

	let copiedFiles: vscode.Uri[] = null;

	const saveTenants = async () => {
		const saveTenants: [string, URL][] = Array.from(tenants.values()).map(t => [t.name, t.baseUrl]);
		await context.globalState.update('sapHanaStudio.tenants', saveTenants);
	};

	context.subscriptions.push(vscode.workspace.registerFileSystemProvider('sapHanaStudio', fileProvider, { isCaseSensitive: true }));

	context.subscriptions.push(vscode.window.registerFileDecorationProvider(fileDecorationProvider));
	context.subscriptions.push(vscode.window.registerFileDecorationProvider(changelistDecorationProvider));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.login', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = item.tenant;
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
			return tenant.login(usernameInput, passwordInput)
				.catch(err => {
					vscode.window.showErrorMessage(`Couldn't login: ${err}`);
				});
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.logout', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = item.tenant;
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

		const path: string = await vscode.window.showInputBox({
			title: "Path",
			placeHolder: "Insert the tenant Path",
			ignoreFocusOut: true
		});
		if (!path) return;
		const port: string = await vscode.window.showInputBox({
			title: "Port",
			placeHolder: "Insert the tenant port",
			ignoreFocusOut: true
		});
		if (!port) return;

		const isHttps = await vscode.window.showQuickPick([
			{ label: "HTTP", description: "HTTP", value: false },
			{ label: "HTTPS", description: "HTTPS", value: true }
		], {
			canPickMany: false,
			title: "HTTP/HTTPS"
		});
		if (isHttps == null) return;

		let urlString = (isHttps ? 'https://' : 'http://') + path + ':' + port;
		let url = new URL(urlString);

		const tenant = new SapTenant(nameInput, url, context.secrets);
		tenants.set(nameInput, tenant);

		await saveTenants();

		fileTreeProvider.refresh();
		changelistTreeProvider.refresh();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.editTenantURL', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenant;

		const path: string = await vscode.window.showInputBox({
			title: "Path",
			placeHolder: "Insert the tenant Path",
			ignoreFocusOut: true,
			value: tenant.baseUrl.hostname
		});
		if (!path) return;
		const port: string = await vscode.window.showInputBox({
			title: "Port",
			placeHolder: "Insert the tenant port",
			ignoreFocusOut: true,
			value: tenant.baseUrl.port
		});
		if (!port) return;

		const isHttps = await vscode.window.showQuickPick([
			{ label: "HTTP", description: "HTTP", value: false },
			{ label: "HTTPS", description: "HTTPS", value: true }
		], {
			canPickMany: false,
			title: "HTTP/HTTPS"
		});
		if (isHttps == null) return;

		let urlString = (isHttps ? 'https://' : 'http://') + path + ':' + port;
		let url = new URL(urlString);

		tenant.baseUrl = url;
		tenant.setUnchecked();

		await saveTenants();
		fileTreeProvider.refresh();
		changelistTreeProvider.refresh();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.deleteTenant', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to delete '${item.tenant.name}' Tenant?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		tenants.delete(item.tenant.name);
		await saveTenants();
		fileTreeProvider.refresh();
		changelistTreeProvider.refresh();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.refresh', (item: SapFileTreeEntry) => {
		if (item == null) {
			tenants.forEach(tenant => {
				tenant.loginStatus = LoginStatus.Unchecked;
			});
			fileTreeProvider.refresh();
		} else if (item instanceof SapTenantTreeItem) {
			const tenant = item.tenant;
			tenant.loginStatus = LoginStatus.Unchecked;
			fileTreeProvider.refresh(item);
		} else {
			fileTreeProvider.refresh(item);
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.getFilesInChangelists', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenant;
		if (tenant.loginStatus == LoginStatus.NeedPasswordChange) {
			vscode.window.showInformationMessage(`Need password change first.`)
			return;
		}

		const changelistQuery: string = await vscode.window.showInputBox({
			title: "Changelists",
			placeHolder: "Insert the IDs of the changelists, separated by comma (,)",
			ignoreFocusOut: true
		});
		if (changelistQuery == '' || changelistQuery == null) return;

		const changeIds = changelistQuery.split(',').map(s => s.trim());

		const changelists = await vscode.window.withProgress({
			title: "Getting changelists informations...",
			location: vscode.ProgressLocation.Notification
		}, () => {
			return Promise.all(changeIds.map(changeId => {
				return tenant.getChangelistInfo(changeId)
			}));
		});

		const files: string[] = [];
		changelists.forEach(changelist => {
			changelist.entries.forEach(entry => {
				if (files.indexOf(entry.path) == -1)
					files.push(entry.path);
			});
		});

		const filesContent = files.sort().map(u => `- ${u}`).join('\n');
		vscode.workspace.openTextDocument({ content: `Files found in the changelists ${changeIds.join(', ')}:\n${filesContent}` });
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.newPackage', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFileTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const packageName: string = await vscode.window.showInputBox({
			title: "Package name",
			placeHolder: "Insert the new package's name",
			ignoreFocusOut: true
		});
		if (packageName == null || packageName == '') return;

		const newPath = item.path.with({
			path: item.path.path + '/' + packageName
		});

		const newPackage = await vscode.window.withProgress({
			title: "Creating file...",
			location: vscode.ProgressLocation.Notification
		}, () => {
			return tenant.newPackage(newPath)
		});

		vscode.window.showInformationMessage('Package` created!');
		fileTreeProvider.refresh(item);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.newFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFileTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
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
			path: joinPath(item.path.path, filename)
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

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.copyFiles', async (item: SapFileTreeEntry, items: SapFileTreeEntry[]) => {
		if (items == null) items = [item];
		if (items.length == 0 || !items.every(i => i instanceof SapFileTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		let tenant: SapTenant = null;
		for (const i of items) {
			if (tenant == null) {
				tenant = (i as SapFileTreeItem).tenantItem.tenant;
				continue;
			}
			if (tenant != (i as SapFileTreeItem).tenantItem.tenant) {
				vscode.window.showErrorMessage(`All files must originate from same tenant.`);
				return;
			}
		}

		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`);
			return;
		}

		copiedFiles = items.map(i => i.path);

		vscode.commands.executeCommand('setContext', 'sapHanaStudio.explorer.hasFilesToPaste', true);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.pasteFiles', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapFolderTreeItem) || copiedFiles == null) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`);
			return;
		}

		await vscode.window.withProgress({
			title: `Pasting files`,
			location: vscode.ProgressLocation.Notification
		}, async (progress) => {
			let done = 0;
			for (const fileUri of copiedFiles) {
				const filePath = fileUri.path.slice(1);
				const fileName = path.basename(filePath);
				const newFileUri = item.path.with({
					path: joinPath(item.path.path, fileName)
				});

				progress.report({
					message: `(${done + 1} of ${copiedFiles.length})`,
					increment: (100.0 / copiedFiles.length)
				});

				await tenant.newFile(newFileUri);

				const contents = await fileProvider.readFile(fileUri);

				await fileProvider.writeFile(newFileUri, contents);

				done += 1;
			}
		});

		vscode.window.showInformationMessage('Files copied!');
		fileTreeProvider.refresh(item);

		copiedFiles = null;

		vscode.commands.executeCommand('setContext', 'sapHanaStudio.explorer.hasFilesToPaste', false);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.activateFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to activate '${item.path.path}' file?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		const tenant = item.tenantItem.tenant;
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

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.blameVersion', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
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

		const fromVersion = await vscode.window.showQuickPick(versionItems, {
			ignoreFocusOut: true,
			title: 'Select version to compare from'
		});
		if (fromVersion == null) return;
		versionItems.splice(versionItems.indexOf(fromVersion), 1);
		const toVersion = await vscode.window.showQuickPick(versionItems, {
			title: 'Select version to compare to'
		});
		if (toVersion == null) return;

		const searchTerm: string = await vscode.window.showInputBox({
			title: "Search term",
			placeHolder: "Insert code found in a particular version to blame",
			ignoreFocusOut: true
		});
		if (searchTerm == '' || searchTerm == null) return;

		let fromIdx = versions.findIndex(v => v.version == fromVersion.version);
		let toIdx = versions.findIndex(v => v.version == toVersion.version);
		const versionsToCheck = Math.abs(toIdx - fromIdx);

		const checkSteps = Math.ceil(Math.log2(versionsToCheck) + 1);
		vscode.window.withProgress({
			title: `Checking '${item.path.path}' versions...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			for (let i = 0; i < checkSteps; i++) { 
				let middle = Math.floor((fromIdx + toIdx) / 2);
				const middleUrl = item.path.with({
					query: `version=${versions[middle].version}`
				});
				const middleContent = await fileProvider.readFile(middleUrl);
				const middleText = new TextDecoder('utf-8').decode(middleContent);
				if (middleText.includes(searchTerm)) {
					toIdx = middle;
				} else {
					fromIdx = middle;
				}
			}
			const ver0 = versions[fromIdx];
			const ver1 = versions[toIdx];
			vscode.window.showInformationMessage(`Search term found between versions ${ver0.version} and ${ver1.version}`);
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.revertFile', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to revert '${item.path.path}' file?`, 'Yes', 'No');
		if (confirm != 'Yes') return;

		const tenant = item.tenantItem.tenant;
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

		const tenant = item.tenantItem.tenant;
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

		const tenant = item.tenantItem.tenant;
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

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.compareWithTenant', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const otherTenants = [...tenants.keys()].filter(t => t != item.path.authority);

		const tenantItems: vscode.QuickPickItem[] = otherTenants.map(t => ({
			label: `${t}`
		}));

		const leftTenant = await vscode.window.showQuickPick(tenantItems, {
			ignoreFocusOut: true,
			title: 'Select tenant to compare from'
		});
		if (leftTenant == null) return;

		const leftUri = item.path.with({
			authority: leftTenant.label
		});
		const rightUri = item.path;

		vscode.commands.executeCommand('vscode.diff', leftUri, rightUri);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.compareWithTenantActive', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		type TenantItem = vscode.QuickPickItem & { tenant: SapTenant };
		const otherTenants = [...tenants.keys()].filter(t => t != item.path.authority);

		const tenantItems: TenantItem[] = otherTenants.map(t => ({
			label: `${t}`,
			tenant: tenants.get(t)
		}));

		const leftTenant = await vscode.window.showQuickPick(tenantItems, {
			ignoreFocusOut: true,
			title: 'Select tenant to compare from'
		});
		if (leftTenant == null) return;

		const versions = await vscode.window.withProgress({
			title: `Getting '${item.path.path}' versions...`,
			location: vscode.ProgressLocation.Notification
		}, async () => {
			return leftTenant.tenant.getFileVersions(item.path);
		});

		const latestVersion = versions[0].version;

		const leftUri = item.path.with({
			query: `version=${latestVersion}`,
			authority: leftTenant.label
		});
		const rightUri = item.path;

		vscode.commands.executeCommand('vscode.diff', leftUri, rightUri);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.compareBulkFiles', async (item: SapFileTreeEntry) => {
		if (item == null || !(item instanceof SapTenantTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		type TenantItem = vscode.QuickPickItem & { tenant: SapTenant };
		const otherTenants = [...tenants.keys()].filter(t => t != item.path.authority);

		const tenantItems: TenantItem[] = otherTenants.map(t => ({
			label: `${t}`,
			tenant: tenants.get(t)
		}));

		const leftTenant = await vscode.window.showQuickPick(tenantItems, {
			ignoreFocusOut: true,
			title: 'Select tenant to compare from'
		});
		if (leftTenant == null) return;

		const fileQuery: string = await vscode.window.showInputBox({
			title: "Changelists",
			placeHolder: "Insert the paths of the files, separated by comma (,)",
			ignoreFocusOut: true
		});
		if (fileQuery == '' || fileQuery == null) return;

		const files = fileQuery.split(',').map(s => s.trim());
		const fileUris = files.map(f => item.path.with({ path: f.startsWith("/") ? f : '/' + f }));

		const differentFiles: string[] = [];

		await vscode.window.withProgress({
			title: `Comparing files`,
			location: vscode.ProgressLocation.Notification
		}, async (progress) => {
			let done = 0;
			for (const fileUri of fileUris) {
				progress.report({
					message: `(${done + 1} of ${fileUris.length})`,
					increment: (100.0 / fileUris.length)
				});

				const leftPath = fileUri.with({ authority: leftTenant.tenant.name });
				
				try {
					let leftContent = new Uint8Array();
					let rightContent = new Uint8Array();
	
					try { 
						leftContent = await fileProvider.readFile(leftPath);
					} catch (e) {}
					try { 
						rightContent = await fileProvider.readFile(fileUri);
					} catch (e) {}
	
					const areEqual = compareArray(leftContent, rightContent);
	
					if (!areEqual) {
						differentFiles.push(fileUri.path);
					}
				} catch (e) {
					console.error(e);
				}

				done += 1;
			}
		});

		if (differentFiles.length > 0) {
			const filesContent = differentFiles.sort().map(u => `- ${u}`).join('\n');
			vscode.workspace.openTextDocument({ content: `The following files were different:\n${filesContent}` });
		} else {
			vscode.window.showInformationMessage(`No different files found`);
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.checkoutVersion', async (item: SapFileTreeEntry) => {
		if (item == null || item instanceof SapTenantTreeItem || item instanceof SapFolderTreeItem) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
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

		const tenant = item.tenantItem.tenant;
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

		const tenant = item.tenantItem.tenant;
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

	// context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.openQuery', async (item: SapFileTreeEntry) => {
	// 	if (item == null || !(item instanceof SapTenantTreeItem)) {
	// 		vscode.window.showErrorMessage(`Invalid command call.`)
	// 		return;
	// 	}
	// 	vscode.workspace.openTextDocument({ 

	// 	});
	// }));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.changelist.refresh', (item: SapChangelistTreeEntry) => {
		if (item == null) {
			tenants.forEach(tenant => {
				tenant.loginStatus = LoginStatus.Unchecked;
			});
			changelistTreeProvider.refresh();
		} else if (item instanceof SapTenantTreeItem) {
			const tenant = item.tenant;
			tenant.loginStatus = LoginStatus.Unchecked;
			changelistTreeProvider.refresh(item);
		} else {
			changelistTreeProvider.refresh(item);
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.changelist.approveChangelist', async (item: SapChangelistTreeEntry) => {
		if (item == null || !(item instanceof SapChangelistTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}
		const changelist = await tenant.getChangelistInfo(item.changeId);
		const toApprove = changelist.contributors.filter(c => c.status == 1);
		if (toApprove.length == 0) {
			vscode.window.showErrorMessage(`Changelist already approved.`);
			changelistTreeProvider.refresh();
			return;
		}

		type UserItem = vscode.QuickPickItem & { user: string };
		const userItems: UserItem[] = toApprove.map(c => ({
			user: c.user,
			label: c.user
		}));

		const user = await vscode.window.showQuickPick(userItems, {
			ignoreFocusOut: true,
			title: 'Select user to approve this changelist'
		});
		if (user == null) return;

		const comment: string = await vscode.window.showInputBox({
			title: "Comment",
			placeHolder: "Insert the comment",
			ignoreFocusOut: true
		});

		const res = await tenant.approveChangelist(item.changeId, user.user, comment);
		if (res === true) {
			changelistTreeProvider.refresh();
			return;
		}
		vscode.window.showErrorMessage(`Couldn't approve the changelist.`);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.changelist.releaseChangelist', async (item: SapChangelistTreeEntry) => {
		if (item == null || !(item instanceof SapChangelistTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = item.tenantItem.tenant;
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}
		const changelist = await tenant.getChangelistInfo(item.changeId);
		const toApprove = changelist.contributors.filter(c => c.status == 1);
		if (toApprove.length != 0) {
			vscode.window.showErrorMessage(`Changelist needs to be approved first.`);
			changelistTreeProvider.refresh();
			return;
		}
		if (changelist.status == 2) {
			vscode.window.showErrorMessage(`Changelist already released.`);
			changelistTreeProvider.refresh();
			return;
		}

		const res = await tenant.releaseChangelist(item.changeId);
		if (res === true) {
			changelistTreeProvider.refresh();
			return;
		}
		vscode.window.showErrorMessage(`Couldn't release the changelist.`);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.changelist.copyChangelistString', async (item: SapChangelistTreeEntry) => {
		if (item == null || !(item instanceof SapChangelistTreeItem)) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		await vscode.env.clipboard.writeText(`${item.changeId} ${item.description}`);
	}));

	vscode.workspace.onDidSaveTextDocument((document: vscode.TextDocument) => {
		if (document.uri.scheme == 'sapHanaStudio') {
			fileTreeProvider.refreshPath(document.uri, true);
		}
	});
}

// This method is called when your extension is deactivated
export function deactivate() { }
