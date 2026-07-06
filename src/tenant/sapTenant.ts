import axios from "axios";
import * as vscode from 'vscode';
import path from 'path';
import { dropTLSRejectUnauthorized, getCommonParent, getHeaderParameter, raiseTLSRejectUnauthorized } from "../util";
import { EventEmitter } from "stream";

export enum LoginStatus {
	Unchecked,
	NotLogged,
	LoggedIn,
	NeedPasswordChange,
	Unavailable
};

export type Changelist = {
	changeId: string,
	description: string,
	contributors: ChangelistContributor[],
	entries: ChagelistFile[],
	status: number,
	createdOn: Date,
	createdBy: string
};

export type ChangelistContributor = {
	user: string,
	status: number
};

export type ChagelistFile = {
	path: string,
	isDeletion: boolean,
	activatedBy: string,
	activatedAt: Date,
	deliveryUnit: string
};

export type ChangedFileMeta = {
	path: string,
	changeId: string
};

export type ChangedFilesCollection = {
	unassigned: string[],
	assigned: ChangedFileMeta[],
	assignedNotContributor: ChangedFileMeta[]
};

export type FileVersion = {
	version: number,
	activatedAt: Date,
	activatedBy: string
};

export class LoggedOutError extends Error { };

export class SapTenant {
	public loginStatus: LoginStatus = LoginStatus.Unchecked;
	public currentUser: string = '';
	public events: EventEmitter = new EventEmitter();
	public client: axios.AxiosInstance;

	constructor(
		public readonly name: string,
		public baseUrl: URL,
		public readonly store: vscode.SecretStorage
	) {
		this.client = axios.create({});
	}

	public getCookies(): Thenable<string[]> {
		return this.store.get(`sapHanaStudio.tenant_${this.name}`)
			.then(s => s == null ? [] : JSON.parse(s));
	}

	public setCookies(cookies: string | string[]): Thenable<void> {
		if (cookies == null) return;
		if (!Array.isArray(cookies)) cookies = [cookies];
		cookies = cookies.join('; ').split('; ');
		return this.store.store(`sapHanaStudio.tenant_${this.name}`, JSON.stringify(cookies));
	}

	public clearCookies(): Thenable<void> {
		return this.store.delete(`sapHanaStudio.tenant_${this.name}`);
	}

	public setLoginStatus(newStatus: LoginStatus): void {
		if (this.loginStatus != newStatus) {
			this.loginStatus = newStatus;
			this.events.emit('loginStatusChanged');
		}
	}

	public async checkLogin(): Promise<LoginStatus> {
		const headers = {
			'Cookie': (await this.getCookies()).join('; ')
		};

		raiseTLSRejectUnauthorized();
		return this.client({
			method: 'GET',
			url: new URL('/sap/hana/xs/formLogin/checkSession.xsjs', this.baseUrl).href,
			headers: headers
		}).then(async (response) => {
			dropTLSRejectUnauthorized();
			if (response.status === 200) {
				if (response.data.login) {
					this.currentUser = response.data.username;
					this.setLoginStatus(LoginStatus.LoggedIn);
				} else if (response.data.pwdChange) {
					await this.clearCookies();
					this.setLoginStatus(LoginStatus.NeedPasswordChange);
				} else {
					await this.clearCookies();
					this.setLoginStatus(LoginStatus.NotLogged);
				}
				return this.loginStatus;
			} else {
				const loginErr = `Error when checking login status (code ${response.status}): ${response.statusText}`;
				throw loginErr;
			}
		}).catch(err => {
			dropTLSRejectUnauthorized();
			if (err instanceof axios.AxiosError) {
				if (err.response) {
					if ([404, 503].indexOf(err.response.status) != -1) {
						this.setLoginStatus(LoginStatus.Unavailable);
						return this.loginStatus;
					}
				} else {
					this.setLoginStatus(LoginStatus.Unavailable);
					return this.loginStatus;
				}
			}
			throw err;
		});
	}

	public async setUnchecked(): Promise<void> {
		this.currentUser = '';
		this.setLoginStatus(LoginStatus.Unchecked);
	}

	public async getCSRFToken(fromLogin: boolean = false): Promise<string> {
		const headers = {
			'X-CSRF-Token': 'Fetch',
			'Cookie': (await this.getCookies()).join('; ')
		};
		
		raiseTLSRejectUnauthorized();
		const response = await this.client({
			method: 'GET',
			url: new URL(fromLogin ? '/sap/hana/xs/formLogin/token.xsjs' : '/sap/hana/ide/common/remote/server/csrf.xsjs', this.baseUrl).href,
			headers: headers
		}).catch(err => {
			dropTLSRejectUnauthorized();
			throw err;
		});

		if (response.status === 200) {
			return response.headers['x-csrf-token'];
		} else {
			throw new Error(`Error when checking token (code ${response.status}): ${response.statusText}`);
		}
	}

	public async login(username: string, password: string): Promise<LoginStatus> {
		const csrfToken = await this.getCSRFToken(true);

		const headers = {
			'Content-Type': 'application/x-www-form-urlencoded',
			'X-CSRF-Token': csrfToken
		};
		
		raiseTLSRejectUnauthorized();
		return this.client({
			method: 'POST',
			url: new URL('/sap/hana/xs/formLogin/login.xscfunc', this.baseUrl).href,
			headers: headers,
			data: {
				'xs-username': username,
				'xs-password': password
			}
		}).then(async (response) => {
			dropTLSRejectUnauthorized();
			if (response.status === 200) {
				await this.setCookies(response.headers['set-cookie']);
				this.currentUser = username;
				this.setLoginStatus(LoginStatus.LoggedIn);
				return this.loginStatus;
			} else {
				const loginErr = `Error when checking login status (code ${response.status}): ${response.statusText}`;
				throw loginErr;
			}
		}).catch(async (err) => {
			dropTLSRejectUnauthorized();
			if (err instanceof axios.AxiosError) {
				if ([404, 503].indexOf(err.response.status) != -1) {
					await this.clearCookies();
					this.setLoginStatus(LoginStatus.Unavailable);
					return this.loginStatus;
				}
			}
			throw err;
		});
	}

	public async logout(): Promise<LoginStatus> {
		const csrfToken = await this.getCSRFToken();

		const headers = {
			'X-CSRF-Token': csrfToken,
			'Cookie': (await this.getCookies()).join('; ')
		};

		raiseTLSRejectUnauthorized();
		const response = await this.client({
			method: 'POST',
			url: new URL('/sap/hana/ide/common/plugin/init/server/logout.xscfunc', this.baseUrl).href,
			headers: headers
		}).catch(err => {
			dropTLSRejectUnauthorized();
			throw err;
		});

		if (response.status === 200) {
			await this.clearCookies();
			this.currentUser = '';
			this.setLoginStatus(LoginStatus.NotLogged);
		} else {
			throw new Error(`Error when logging out (code ${response.status}): ${response.statusText}`);
		}

		return this.loginStatus;
	}

	public async request<T, D = any>(config: axios.AxiosRequestConfig<D>): Promise<axios.AxiosResponse<T, D>> {
		config.headers = config.headers ?? {};
		config.headers['Cookie'] = (await this.getCookies()).join('; ');

		if (['post', 'put', 'delete'].indexOf(config.method.toLowerCase()) != -1) {
			config.headers['X-CSRF-Token'] = await this.getCSRFToken();
		}

		config.baseURL = this.baseUrl.toString();
		
		raiseTLSRejectUnauthorized();
		const response = await this.client(config)
			.catch(err => {
				dropTLSRejectUnauthorized();
				throw err;
			});
		const loggedOut = getHeaderParameter(response.headers, 'x-sap-login-page', null);

		if (loggedOut) {
			this.setLoginStatus(LoginStatus.NotLogged);
			throw new LoggedOutError();
		}

		return response;
	}

	public async getChangelists(
		filters: {
			currentUser?: boolean,
			users?: string[],
			status?: number,
			changeId?: string
		} = {}
	): Promise<Changelist[]> {
		filters = {
			currentUser: true,
			status: 1,
			...filters
		};

		const queryFilters = {};
		if (filters.currentUser) {
			queryFilters['contributor'] = [this.currentUser];
		}
		if (filters.users) {
			queryFilters['contributor'] = filters.users;
		}
		if (filters.status) {
			queryFilters['changeStatus'] = String(filters.status);
		}
		if (filters.changeId) {
			queryFilters['changeID'] = filters.changeId;
		}
		const queryFiltersString = JSON.stringify(queryFilters);

		const listResponse = await this.request({
			method: 'GET',
			url: `sap/hana/xs/lm/core/ChangeMgmt.xsjs?action=getChanges&filter=${queryFiltersString}&limit=200&_=1751650452134`
		}).catch(err => {
			throw err;
		});

		return (listResponse.data as any[]).map(changelist => {
			const contributors = (changelist['contributors'] || []).map(c => ({
				user: c["user"],
				status: parseInt(c["status"], 10),
			}));
			return {
				changeId: changelist['changeID'],
				description: changelist['description'],
				status: Number(changelist['status']),
				createdOn: new Date(changelist['createdOn']),
				createdBy: changelist['createdBy'],
				entries: [],
				contributors,
			};
		}).sort((a, b) => {
			let as: any = String(a.changeId); let ab: any = String(b.changeId);
			if (as.length != ab.length) {
				as = as.length;
				ab = ab.length;
			}

			return as > ab ? -1 : (as < ab ? 1 : 0);
		});
	}

	public async getChangelists2(
		filters: {
			currentUser?: boolean,
			user?: string,
			status?: number
		} = {}
	): Promise<Changelist[]> {
		filters = {
			currentUser: true,
			status: 1,
			...filters
		};

		const sapBackPack = {};
		if (filters.currentUser) {
			sapBackPack['User'] = this.currentUser;
		}
		if (filters.user) {
			sapBackPack['User'] = filters.user
		}
		if (filters.status) {
			sapBackPack['Status'] = filters.status;
		}

		const listResponse = await this.request({
			headers: {
				'Sapbackpack': JSON.stringify(sapBackPack)
			},
			method: 'GET',
			url: '/sap/hana/xs/dt/base/change'
		}).catch(err => {
			throw err;
		});

		return (listResponse.data as any[]).map(changelist => ({
			changeId: changelist['changeID'],
			description: changelist['description'],
			status: changelist['status'],
			createdOn: new Date(changelist['createdOn']),
			createdBy: changelist['createdBy'],
			entries: [],
			contributors: []
		})).sort((a, b) => {
			let as: any = String(a.changeId); let ab: any = String(b.changeId);
			if (as.length != ab.length) {
				as = as.length;
				ab = ab.length;
			}

			return as > ab ? -1 : (as < ab ? 1 : 0);
		});
	}

	public async getChangelistInfo(id: string): Promise<Changelist> {
		const changelists = await this.getChangelists({ status: null, currentUser: false, changeId: id });
		if (changelists.length == 0) {
			throw "Changelist Not Found";
		}
		const changelist = changelists[0];

		const infoResponse = await this.request({
			method: 'GET',
			url: `/sap/hana/xs/lm/core/ChangeMgmt.xsjs?action=readObjects&changeId=${encodeURIComponent(id)}`
		}).catch(err => {
			throw err;
		});

		const info = infoResponse.data as any;

		changelist.entries = (info['entries'] || []).map(entry => ({
			path: entry['package'].replaceAll('.', '/') + '/' + entry['name'] + '.' + entry['suffix'],
			activatedBy: entry['activated_by'],
			activatedAt: new Date(entry['activated_at']),
			isDeletion: entry['is_deletion'] != 'O',
			deliveryUnit: entry['delivery_unit']
		}));

		return changelist;
	}

	public queryChangelist(changelists: Changelist[]): Promise<Changelist> {
		changelists.sort((a, b) => b.changeId.localeCompare(a.changeId));
		type ChangelistItem = vscode.QuickPickItem & { changelist: Changelist };

		const toOptions = (list: Changelist[]): ChangelistItem[] => {
			return list.map(c => ({
				changelist: c,
				label: c.changeId == null ? c.description : `${c.changeId} - ${c.description}`
			}));
		};

		const changelistPick = vscode.window.createQuickPick<ChangelistItem>();
		changelistPick.title = 'Changelist';
		changelistPick.placeholder = 'Select a target changelist or provide the description to create one';
		changelistPick.items = toOptions(changelists);
		changelistPick.ignoreFocusOut = true;

		return new Promise((resolve, reject) => {
			let resolved = false;

			changelistPick.onDidAccept(async () => {
				const changelistItem = changelistPick.activeItems[0];
				let isNewChangelist = changelistItem.changelist.changeId == null;
				if (isNewChangelist) {
					const newChangelistResponse = await this.request({
						method: 'POST',
						url: '/sap/hana/xs/dt/base/change',
						data: {
							"Description": changelistItem.changelist.description
						}
					});
					const changeId = newChangelistResponse.data['ChangeId'];
					vscode.window.showInformationMessage(`Changelist ID ${changeId} created`);
					changelistItem.changelist = {
						changeId: changeId,
						description: changelistItem.changelist.description,
						createdBy: this.currentUser,
						createdOn: new Date(),
						contributors: [{user: this.currentUser, status: 1}],
						entries: [],
						status: 1
					};
				}

				resolve(changelistItem.changelist);
				resolved = true;
				changelistPick.hide();
			});
			changelistPick.onDidChangeValue(() => {
				let newChangelists = changelists;
				if (changelistPick.value != '' && changelists.findIndex(c => c[0] == changelistPick.value) == -1) {
					newChangelists = [{
						changeId: null,
						description: changelistPick.value,
						status: null,
						createdBy: null,
						createdOn: null,
						entries: [],
						contributors: []
					}, ...changelists];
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

	public async approveChangelist(changelistId: string, user: string, comment: string): Promise<true | any> {
		const approveData = {
			"action": "approveContribution",
			"changeID": changelistId,
			"userName": user,
			"comment": comment
		};
		const response = await this.request({
			method: 'POST',
			url: `/sap/hana/xs/lm/core/ChangeMgmt.xsjs`,
			data: approveData
		}).then(_ => true).catch(err => err);
		if (response === true) {
			return true;
		}
		return response;
	}

	public async releaseChangelist(changelistId: string): Promise<true | any> {
		const approveData = {
			"action": "releaseChange",
			"changeID": changelistId
		};
		const response = await this.request({
			method: 'POST',
			url: `/sap/hana/xs/lm/core/ChangeMgmt.xsjs`,
			data: approveData
		}).then(_ => true).catch(err => err);
		if (response === true) {
			return true;
		}
		return response;
	}

	public async getFileVersions(uri: vscode.Uri): Promise<FileVersion[]> {
		let sapBackPack = {
			"History": true,
			"Versions": true
		};
		const filesMeta = await this.request({
			method: 'GET',
			url: `/sap/hana/xs/dt/base/file${uri.path}?parts=meta`,
			headers: {
				'SapBackPack': JSON.stringify(sapBackPack)
			}
		}).catch(err => {
			throw err;
		});
		const history: any[] = filesMeta.data['SapBackPack']['Versions'];

		return history.map(h => ({
			version: h['Version'],
			activatedAt: new Date(h['ActivatedAt']),
			activatedBy: h['ActivatedBy']
		}));
	}

	public async newPackage(uri: vscode.Uri): Promise<any> {
		const baseDir = path.dirname(uri.path);
		const name = path.basename(uri.path);

		const packageCreationResponse = await this.request({
			method: 'POST',
			url: `/sap/hana/xs/dt/base/file/${baseDir}`,
			data: {
				Name: name,
				Directory: true
			},
			headers: {
				'Slug': name
			}
		}).catch(err => {
			throw err;
		});

		return packageCreationResponse.data as any;
	}

	public async newFile(uri: vscode.Uri): Promise<any> {
		const baseDir = path.dirname(uri.path);
		const name = path.basename(uri.path);

		const fileCreationResponse = await this.request({
			method: 'POST',
			url: `/sap/hana/xs/dt/base/file/${baseDir}`,
			headers: {
				'Slug': name,
				'X-Create-Options': 'no-overwrite',
				'SapBackPack': JSON.stringify({ Activate: false })
			}
		}).catch(err => {
			throw err;
		});

		return fileCreationResponse.data as any;
	}

	public async checkChangingTrackEnabled(): Promise<boolean> {
		const response = await this.request({
			method: 'GET',
			url: '/sap/hana/xs/dt/base/change'
		}).catch(err => {
			throw err;
		});

		return response.data['ChangeTrackingStatus']
	}

	public async checkChangedFiles(uris: vscode.Uri[], fromPackage: boolean = false): Promise<ChangedFilesCollection> {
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
		const filesMeta = await this.request({
			method: 'GET',
			url: '/sap/hana/xs/dt/base/change',
			headers: {
				'SapBackPack': JSON.stringify(sapBackPack)
			}
		}).catch(err => {
			throw err;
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

	public async activateFiles(uris: vscode.Uri[], fromPackage: boolean = false): Promise<void> {
		const isChangeTracking = await this.checkChangingTrackEnabled();

		let activateFiles: [string, string][] = [];
		if (isChangeTracking) {
			let { unassigned, assigned, assignedNotContributor } = await this.checkChangedFiles(uris, fromPackage);

			if (unassigned.length > 0) {
				const unsasignedContent = unassigned.map(u => `- ${u}`).join('\n');
				vscode.workspace.openTextDocument({ content: `Choose an changelist to add the following files:\n${unsasignedContent}` });

				const changelistOptions = await this.getChangelists2();
				const changelist = await this.queryChangelist(changelistOptions);

				if (changelist != null) {
					assigned = assigned.concat(unassigned.map(u => ({
						path: u,
						changeId: changelist.changeId
					})));
				}
			}

			if (assignedNotContributor.length > 0) {
				const unsasignedContent = assignedNotContributor.map(u => `- ${u.path} (Assigned to the changelist ${u.changeId})`).join('\n');
				vscode.workspace.openTextDocument({ content: `Couldn't activate the following files, as you aren't a contributor to then:\n${unsasignedContent}` });
			}

			activateFiles = assigned.map(f => [f.path, f.changeId]);
		} else {
			activateFiles = uris.map(u => [u.path, undefined]);
		}

		if (activateFiles.length == 1) {
			let sapBackPack = {
				'Name': path.basename(activateFiles[0][0]),
				'Activate': true,
				'ChangeId': activateFiles[0][1]
			};
			const activateResponse = await this.request({
				method: 'PUT',
				url: `/sap/hana/xs/dt/base/file/${activateFiles[0][0]}?parts=meta`,
				headers: {
					'SapBackPack': JSON.stringify(sapBackPack)
				}
			}).catch(err => {
				throw err;
			});
		} else if (activateFiles.length > 1) {
			let sapBackPack = {
				'MassTransfer': true,
				'Activate': true,
				'ChangeIdList': activateFiles.map(f => ({ 'Path': f[0], 'ChangeId': f[1] }))
			};
			const rootPath = getCommonParent(activateFiles.map(a => path.dirname(a[0])));
			const activateResponse = await this.request({
				method: 'PUT',
				url: `/sap/hana/xs/dt/base/file/${rootPath}?parts=meta`,
				headers: {
					'SapBackPack': JSON.stringify(sapBackPack)
				}
			}).catch(err => {
				throw err;
			});
		}
	}

	public async revertFiles(uris: vscode.Uri[]): Promise<void> {
		const requests = await Promise.all(uris.map(uri => {
			let sapBackPack = {
				'Revert': true,
				'Workspace': "",
			};
			return this.request({
				method: 'DELETE',
				url: `/sap/hana/xs/dt/base/file${uri.path}`,
				headers: {
					'SapBackPack': JSON.stringify(sapBackPack)
				}
			}).catch(err => {
				throw err;
			});
		}));
	}
}