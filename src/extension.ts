import * as vscode from 'vscode';
import { SapFileTreeProvider } from './sapFileTreeProvider';
import { LoginStatus, SapTenant } from './sapTenant';
import { SapFileItem } from './sapFileItem';
import { SapFileSystemProvider } from './sapFileSystemProvider';

export function activate(context: vscode.ExtensionContext) {
	const tenants: Map<string, SapTenant> = new Map();

	context.globalState.get<[string,string][]>('sapHanaStudio.tenants', []).forEach(t => {
		tenants.set(t[0], new SapTenant(t[0], t[1], context.secrets));
	});

	const fileTreeProvider = new SapFileTreeProvider(tenants);
	const fileTreeView = vscode.window.createTreeView('sapHanaStudioExplorer', { treeDataProvider: fileTreeProvider });

	const fileProvider = new SapFileSystemProvider(tenants);

	const saveTenants = async () => { 
		const saveTenants: [string, string][] = Array.from(tenants.values()).map(t => [t.name, t.baseUrl]);
		await context.globalState.update('sapHanaStudio.tenants', saveTenants);
	};

	context.subscriptions.push(vscode.workspace.registerFileSystemProvider('sapHanaStudio', fileProvider, { isCaseSensitive: true }));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.login', async (item: SapFileItem) => {
		if (item == null || !item.isTenant) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = tenants.get(item.tenantName);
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
						item.contextValue = 'tenant';
						item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
					} break;
					case LoginStatus.Unavailable: {
						vscode.window.showErrorMessage(`'${tenant.name}' is not available`);
						item.contextValue = 'tenantInvalid';
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
					} break;
					case LoginStatus.NeedPasswordChange: {
						vscode.window.showWarningMessage(`Must change '${tenant.name}' tenant password`);
						item.contextValue = 'tenantInvalid';
						item.collapsibleState = vscode.TreeItemCollapsibleState.None;
					} break;
				}
				fileTreeProvider.refresh(item);
			}).catch(err => {
				vscode.window.showErrorMessage(`Couldn't login: ${err}`);
			});
		});
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.logout', async (item: SapFileItem) => {
		if (item == null || !item.isTenant) {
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
					item.contextValue = 'tenantOff';
					item.collapsibleState = vscode.TreeItemCollapsibleState.None;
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

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.deleteTenant', async (item: SapFileItem) => {
		if (item == null || !item.isTenant) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const confirm = await vscode.window.showInformationMessage(`Do you want to delete '${item.tenantName}' Tenant?`, 'Yes', 'No');
		if (confirm == 'Yes') {
			tenants.delete(item.tenantName);
			await saveTenants();
			fileTreeProvider.refresh();
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.activateFile', async (item: SapFileItem) => {
		if (item == null || item.isTenant || item.isFolder) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}

		const tenant = tenants.get(item.tenantName);
		if (tenant.loginStatus != LoginStatus.LoggedIn) {
			vscode.window.showErrorMessage(`Must login to tenant.`)
			return;
		}

		const changesResponse = await tenant.request({
			headers: {
				'Sapbackpack': `{"User":"${tenant.currentUser}","Status":1}`
			},
			method: 'GET',
			url: '/sap/hana/xs/dt/base/change'
		});

		type ChangelistItem = vscode.QuickPickItem & { key: string };

		const changelists: [string, string][] = (changesResponse.data as any[]).map(changelist => [changelist.changeID, changelist.description]);
		changelists.sort((a, b) => b[0].localeCompare(a[0]));
		const toOptions = (list: [string, string][]): ChangelistItem[] => {
			return list.map(c => ({
				key: c[0],
				label: c[0] == null ? c[1] : `${c[0]} - ${c[1]}`
			}));
		};

		const changelistPick = vscode.window.createQuickPick<ChangelistItem>();
		changelistPick.placeholder = 'Select a target changelist or provide the description to create one';
		changelistPick.items = toOptions(changelists);

		changelistPick.onDidAccept(() => { 
			const changelist = changelistPick.activeItems[0];
			vscode.window.withProgress({
				title: "Activating file...",
				location: vscode.ProgressLocation.Notification
			}, async () => {
				if (changelist.key == null) {
					const changelistResponse = await tenant.request({
						method: 'POST',
						url: '/sap/hana/xs/dt/base/change',
						data: {
							"Description": changelist.label
						}
					});
					changelist.key = changelistResponse.data['ChangeId'];
				}

				const fileData = await fileProvider.readFile(item.resourceUri);
				await fileProvider.writeFile(item.resourceUri, fileData, { create: false, overwrite: false, changeId: changelist.key });
			});
		});
		changelistPick.onDidChangeValue(() => {
			let newChangelists = changelists;
			if (changelistPick.value != '' && changelists.findIndex(c => c[0] == changelistPick.value) == -1) {
				newChangelists = [[null, changelistPick.value], ...changelists];
			}
			changelistPick.items = toOptions(newChangelists);
		});
		changelistPick.onDidHide(() => changelistPick.dispose());
		changelistPick.show();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('sapHanaStudio.explorer.refresh', (item: SapFileItem) => {
		if (item == null) {
			tenants.forEach(tenant => {
				tenant.loginStatus = LoginStatus.Unchecked;
			});
			fileTreeProvider.refresh();
		} else if (item.isTenant) {
			const tenant = tenants.get(item.tenantName);
			tenant.loginStatus = LoginStatus.Unchecked;
			fileTreeProvider.refresh(item);
		} else {
			fileTreeProvider.refresh(item);
		}
	}));

	vscode.workspace.onDidSaveTextDocument((document: vscode.TextDocument) => {
		if (document.uri.scheme == 'sapHanaStudio') {
			const tenantName = document.uri.authority;
			const filepath = document.uri.path;

			fileTreeView
		}
	});
}

// This method is called when your extension is deactivated
export function deactivate() { }
