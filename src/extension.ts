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
				if (status == LoginStatus.LoggedIn) {
					vscode.window.showInformationMessage('Logged successfully!');
					item.contextValue = 'tenant';
					item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
					fileTreeProvider.refresh(item);
				} else {
					vscode.window.showErrorMessage('Must change tenant password');
				}
			}).catch(err => {
				vscode.window.showErrorMessage(`Couldn't login: ${err}`);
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
}

// This method is called when your extension is deactivated
export function deactivate() { }
