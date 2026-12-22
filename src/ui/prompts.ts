import * as vscode from 'vscode';
import type { FileVersion } from '../hana/repositoryApi';
import type { Changelist } from '../hana/changeApi';
import type { Tenant } from '../tenants/tenant';

/** Asks for a text, starting with the given value. Returns undefined if the user gives up. */
export async function askText(
	title: string, prompt: string, validate?: (value: string) => string | undefined, initialValue?: string
): Promise<string | undefined> {
	const value = await vscode.window.showInputBox({
		title,
		prompt,
		value: initialValue,
		ignoreFocusOut: true,
		validateInput: validate
	});
	return value?.trim() || undefined;
}

/** Asks for a text which can be empty. Returns undefined only if the user gives up. */
export async function askOptionalText(
	title: string, prompt: string, initialValue?: string, validate?: (value: string) => string | undefined
): Promise<string | undefined> {
	return (await vscode.window.showInputBox({ title, prompt, value: initialValue, ignoreFocusOut: true, validateInput: validate }))?.trim();
}

export async function askPassword(title: string): Promise<string | undefined> {
	return await vscode.window.showInputBox({ title, password: true, ignoreFocusOut: true }) || undefined;
}

export async function askList(title: string, prompt: string): Promise<string[] | undefined> {
	const value = await askText(title, `${prompt}, separated by comma (,)`);
	const items = value?.split(',').map(item => item.trim()).filter(item => item !== '') ?? [];
	return items.length > 0 ? items : undefined;
}

export async function confirm(message: string, action: string, detail?: string): Promise<boolean> {
	return await vscode.window.showWarningMessage(message, { modal: true, detail }, action) === action;
}

export async function pickUser(title: string, users: string[]): Promise<string | undefined> {
	return vscode.window.showQuickPick(users, { title, ignoreFocusOut: true });
}

/** Picks one of the options, by its label. */
export async function pickOption<T>(title: string, options: (vscode.QuickPickItem & { value: T })[]): Promise<{ value: T } | undefined> {
	return vscode.window.showQuickPick(options, { title, ignoreFocusOut: true });
}

export async function pickTenant(title: string, tenants: Tenant[]): Promise<Tenant | undefined> {
	if (tenants.length === 0) throw new Error('There are no other tenants');
	const pick = await vscode.window.showQuickPick(
		tenants.map(tenant => ({ label: tenant.name, description: tenant.baseUrl.host, tenant })),
		{ title, ignoreFocusOut: true }
	);
	return pick?.tenant;
}

export async function pickVersion(title: string, versions: FileVersion[]): Promise<FileVersion | undefined> {
	const pick = await vscode.window.showQuickPick(
		versions.map(version => ({
			label: String(version.version),
			description: `${version.activatedBy} - ${version.activatedAt.toLocaleString()}`,
			version
		})),
		{ title, ignoreFocusOut: true, matchOnDescription: true }
	);
	return pick?.version;
}

/** Picks an existing changelist or takes the description of a new one. */
export function pickChangelist(title: string, changelists: Changelist[]): Promise<{ changeId: string } | { newDescription: string } | undefined> {
	type Item = vscode.QuickPickItem & { result: { changeId: string } | { newDescription: string } };

	const existing = changelists.map((changelist): Item => ({
		label: changelist.changeId,
		description: changelist.description,
		result: { changeId: changelist.changeId }
	}));
	const picker = vscode.window.createQuickPick<Item>();
	picker.title = title;
	picker.placeholder = 'Select a changelist or type the description of a new one';
	picker.ignoreFocusOut = true;
	picker.matchOnDescription = true;
	picker.items = existing;

	return new Promise(resolve => {
		picker.onDidChangeValue(value => {
			const description = value.trim();
			picker.items = description === '' ? existing : [...existing, {
				label: `$(add) Create changelist "${description}"`,
				alwaysShow: true,
				result: { newDescription: description }
			}];
		});
		picker.onDidAccept(() => {
			const [item] = picker.selectedItems;
			if (item == null) return;
			resolve(item.result);
			picker.hide();
		});
		// Has no effect when an item was accepted
		picker.onDidHide(() => {
			resolve(undefined);
			picker.dispose();
		});
		picker.show();
	});
}

export function withProgress<T>(title: string, task: (progress: vscode.Progress<{ message?: string, increment?: number }>) => Promise<T>): Thenable<T> {
	return vscode.window.withProgress({ title, location: vscode.ProgressLocation.Notification }, task);
}

/** Runs a task for each item, one at a time, showing how many were processed. */
export function forEachWithProgress<T>(title: string, items: readonly T[], task: (item: T) => Promise<void>): Thenable<void> {
	return withProgress(title, async progress => {
		for (const [index, item] of items.entries()) {
			progress.report({ message: `(${index + 1} of ${items.length})`, increment: index === 0 ? 0 : 100 / items.length });
			await task(item);
		}
	});
}

/** Opens a list of files in a new untitled document. */
export async function showFileList(title: string, lines: readonly string[]): Promise<void> {
	const document = await vscode.workspace.openTextDocument({
		content: `${title}\n${lines.map(line => `- ${line}`).join('\n')}\n`
	});
	await vscode.window.showTextDocument(document, { preview: false });
}
