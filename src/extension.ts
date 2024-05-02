import * as vscode from 'vscode';
import { FileTreeProvider } from './fileTree';
import axios from 'axios';
import { LoginStatus, SapTenant } from './tenant';
import { FileItem } from './fileItem';

export function activate(context: vscode.ExtensionContext) {
	const tenants: SapTenant[] = [
		new SapTenant('TD1', 'http://as1-100-01-td1:8000/', context)
	];

	const fileTreeProvider = new FileTreeProvider(tenants);
	const fileTreeView = vscode.window.createTreeView('sapHanaStudioExplorer', { treeDataProvider: fileTreeProvider });

	vscode.commands.registerCommand('sapHanaStudio.explorer.refresh', () => { 
		tenants.forEach(tenant => {
			tenant.loginStatus = LoginStatus.Unchecked;
		});
		fileTreeProvider.refresh();
	});

	vscode.commands.registerCommand('sapHanaStudio.login', async (item: FileItem) => {
		if (item == null || !item.isTenant) {
			vscode.window.showErrorMessage(`Invalid command call.`)
			return;
		}
		const tenant = tenants[item.tenantIdx];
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
	});
}

// This method is called when your extension is deactivated
export function deactivate() {}
