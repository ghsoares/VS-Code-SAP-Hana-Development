import * as vscode from 'vscode';
import path from 'path';
import { SapTenant } from './sapTenant';

export function getCommonParent(paths: string[]): string {
	const splitPaths = paths.map(p => p.split(/\/|\\/g).map(f => f.trim()).filter(f => f != ''));
	const maxLen = paths.reduce((prev, curr) => Math.max(prev, curr.length), 0);

	let prevCommon = [];
	let found = false;
	for (let i = 0; i < maxLen; i++) {
		if (found) break;
		let p = splitPaths[0][i];
		for (let j = 0; j < paths.length; j++) {
			if (i == splitPaths[j].length || splitPaths[j][i] != p) {
				found = true;
				break;
			}
		}
		if (found) break;
		prevCommon.push(p)
	}
	return prevCommon.join('/');
}

export function getHeaderParameter(headers: any, param: string, defaultValue: any = null): any {
	param = param.toLowerCase();
	param = Object.keys(headers).find(k => k.toLowerCase() == param);
	return param == null ? defaultValue : headers[param];
}

export async function getChangelists(
	tenant: SapTenant,
	filters: {
		currentUser?: boolean,
		user?: string,
		status?: number
	} = {}
): Promise<[string, string][]> {
	filters = {
		currentUser: true,
		status: 1,
		...filters
	};

	const sapBackPack = {};
	if (filters.currentUser) {
		sapBackPack['User'] = tenant.currentUser;
	}
	if (filters.user) {
		sapBackPack['User'] = filters.user
	}
	if (filters.status) {
		sapBackPack['Status'] = filters.status;
	}

	const listResponse = await tenant.request({
		headers: {
			'Sapbackpack': JSON.stringify(sapBackPack)
		},
		method: 'GET',
		url: '/sap/hana/xs/dt/base/change'
	});

	return (listResponse.data as any[]).map(changelist => [changelist['changeID'], changelist['description']]);
}

export function queryChangelist(tenant: SapTenant, changelists: [string, string][]): Promise<string> {
	changelists.sort((a, b) => b[0].localeCompare(a[0]));
	type ChangelistItem = vscode.QuickPickItem & { key: string };

	const toOptions = (list: [string, string][]): ChangelistItem[] => {
		return list.map(c => ({
			key: c[0],
			label: c[0] == null ? c[1] : `${c[0]} - ${c[1]}`
		}));
	};

	const changelistPick = vscode.window.createQuickPick<ChangelistItem>();
	changelistPick.title = 'Changelist';
	changelistPick.placeholder = 'Select a target changelist or provide the description to create one';
	changelistPick.items = toOptions(changelists);

	return new Promise((resolve, reject) => {
		let resolved = false;

		changelistPick.onDidAccept(async () => {
			const changelist = changelistPick.activeItems[0];
			let isNewChangelist = changelist.key == null;
			if (isNewChangelist) {
				const newChangelistResponse = await tenant.request({
					method: 'POST',
					url: '/sap/hana/xs/dt/base/change',
					data: {
						"Description": changelist.label
					}
				});
				changelist.key = newChangelistResponse.data['ChangeId'];
			}

			resolve(changelist.key);
			resolved = true;
			changelistPick.hide();
		});
		changelistPick.onDidChangeValue(() => {
			let newChangelists = changelists;
			if (changelistPick.value != '' && changelists.findIndex(c => c[0] == changelistPick.value) == -1) {
				newChangelists = [[null, changelistPick.value], ...changelists];
			}
			changelistPick.items = toOptions(newChangelists);
		});
		changelistPick.onDidHide(() => {
			changelistPick.dispose();
			if (!resolved) resolve(null);
		});
		changelistPick.show();
	});
}

export type ChangedFileMeta = {
	path: string,
	changeId: string
};

export type ChangedFilesCollection = {
	unassigned: string[],
	assigned: ChangedFileMeta[],
	assignedNotContributor: ChangedFileMeta[]
};

export async function checkChangedFiles(tenant: SapTenant, uris: vscode.Uri[], fromPackage: boolean = false): Promise<ChangedFilesCollection> {
	let sapBackPack = {
		'MassTransfer': true,
		'Mode': fromPackage ? 'ACTIVATE_ALL' : undefined,
		'MassTransferData': uris.map(uri => fromPackage ? ({
			'Path': uri.path.slice(1),
			'Dir': true
		}) : ({
			'Pkg': path.dirname(uri.path.slice(1)),
			'Name': path.basename(uri.path),
			'Dir': false
		}))
	};
	const filesMeta = await tenant.request({
		method: 'GET',
		url: '/sap/hana/xs/dt/base/change',
		headers: {
			'SapBackPack': JSON.stringify(sapBackPack)
		}
	});

	const unassigned: any[] = filesMeta.data['Unassigned'];
	const assigned: any[] = filesMeta.data['AssignedContributor'];
	const assignedNotContributor: any[] = filesMeta.data['AssignedNotContributor'];

	return {
		unassigned: unassigned.map(f => f['Path']),
		assigned: assigned.map(f => ({ path: f['Path'], changeId: f['ChangeId'] })),
		assignedNotContributor: assignedNotContributor.map(f => ({ path: f['Path'], changeId: f['ChangeId'] }))
	};
}

export async function activateFiles(tenant: SapTenant, uris: vscode.Uri[], fromPackage: boolean = false): Promise<void> {
	let { unassigned, assigned, assignedNotContributor } = await checkChangedFiles(tenant, uris, fromPackage);

	if (unassigned.length > 0) {
		const unassignedPaths = unassigned.map(u => `- ${u['Path']}`);
		vscode.window.showInformationMessage(`Choose an changelist to add the following files:\n${unassignedPaths.join('\n')}`);

		const changelistOptions = await getChangelists(tenant);
		const changelistId = await queryChangelist(tenant, changelistOptions);

		if (changelistId != null) {
			assigned = assigned.concat(unassigned.map(u => ({
				path: u,
				changeId: changelistId
			})));
		}
	}

	if (assigned.length > 0) {
		let sapBackPack = {
			'MassTransfer': true,
			'Activate': true,
			'ChangeIdList': assigned
		};
		const rootPath = getCommonParent(assigned.map(a => path.dirname(a['Path'])));
		const activateResponse = await tenant.request({
			method: 'PUT',
			url: `/sap/hana/xs/dt/base/file/${rootPath}?parts=meta`,
			headers: {
				'SapBackPack': JSON.stringify(sapBackPack)
			}
		}).catch(err => {
			throw err;
		});
	}

	if (assignedNotContributor.length > 0) {
		const unassignedPaths = assignedNotContributor.map(u => `- ${u['Path']}: ${u['ChangeId']}`);
		vscode.window.showWarningMessage(`Couldn't activate the following files, as you aren't a contributor to then:\n${unassignedPaths.join('\n')}`, { modal: true });
	}
}

