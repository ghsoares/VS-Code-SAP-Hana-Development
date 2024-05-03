import axios from "axios";
import * as vscode from 'vscode';

export enum LoginStatus { 
	Unchecked,
	NotLogged,
	LoggedIn,
	NeedPasswordChange,
	Unavailable
};

export class SapTenant {
	public loginStatus: LoginStatus = LoginStatus.Unchecked;
	public currentUser: string = '';

	constructor(
		public readonly name: string,
		public readonly baseUrl: string,
		public readonly store: vscode.SecretStorage
	) { }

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

	public async checkLogin(): Promise<LoginStatus> {
		const headers = {
			'Cookie': (await this.getCookies()).join('; ')
		};

		return axios({
			method: 'GET',
			url: new URL('/sap/hana/xs/formLogin/checkSession.xsjs', this.baseUrl).href,
			headers: headers
		}).then(async (response) => {
			if (response.status === 200) {
				if (response.data.login) {
					this.loginStatus = LoginStatus.LoggedIn;
					this.currentUser = response.data.username;
				} else if (response.data.pwdChange) {
					await this.clearCookies();
					this.loginStatus = LoginStatus.NeedPasswordChange;
				} else {
					await this.clearCookies();
					this.loginStatus = LoginStatus.NotLogged;
				}
				return this.loginStatus;
			} else {
				const loginErr = `Error when checking login status (code ${response.status}): ${response.statusText}`;
				throw loginErr;
			}
		}).catch(err => {
			if (err instanceof axios.AxiosError) {
				if ([404, 503].indexOf(err.response.status) != -1) {
					this.loginStatus = LoginStatus.Unavailable;
					return this.loginStatus;
				}
			}
			throw err;
		});
	}

	public async getCSRFToken(fromLogin: boolean = false): Promise<string> {
		const headers = {
			'X-CSRF-Token': 'Fetch',
			'Cookie': (await this.getCookies()).join('; ')
		};

		const response = await axios({
			method: 'GET',
			url: new URL(fromLogin ? '/sap/hana/xs/formLogin/token.xsjs' : '/sap/hana/ide/common/remote/server/csrf.xsjs', this.baseUrl).href,
			headers: headers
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
		
		return axios({
			method: 'POST',
			url: new URL('/sap/hana/xs/formLogin/login.xscfunc', this.baseUrl).href,
			headers: headers,
			data: {
				'xs-username': username,
				'xs-password': password
			}
		}).then(async (response) => {
			if (response.status === 200) {
				await this.setCookies(response.headers['set-cookie']);
				this.loginStatus = LoginStatus.LoggedIn;
				this.currentUser = username;
				return this.loginStatus;
			} else {
				const loginErr = `Error when checking login status (code ${response.status}): ${response.statusText}`;
				throw loginErr;
			}
		}).catch(async (err) => {
			if (err instanceof axios.AxiosError) {
				if ([404, 503].indexOf(err.response.status) != -1) {
					await this.clearCookies();
					this.loginStatus = LoginStatus.Unavailable;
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

		const response = await axios({
			method: 'POST',
			url: new URL('/sap/hana/ide/common/plugin/init/server/logout.xscfunc', this.baseUrl).href,
			headers: headers
		});

		if (response.status === 200) {
			await this.clearCookies();
			this.loginStatus = LoginStatus.NotLogged;
			this.currentUser = '';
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

		config.baseURL = this.baseUrl;

		return axios(config);
	}
}