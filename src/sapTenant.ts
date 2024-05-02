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
				} else if (response.data.pwdChange) {
					await this.clearCookies();
					this.loginStatus = LoginStatus.NeedPasswordChange;
				} else {
					await this.clearCookies();
					this.loginStatus = LoginStatus.NotLogged;
				}
				return this.loginStatus;
			} else {
				const loginErr = `Error when checking loggin status (code ${response.status}): ${response.statusText}`;
				throw loginErr;
			}
		}).catch(err => {
			if (err instanceof axios.AxiosError) {
				if (err.response.status === 503) {
					this.loginStatus = LoginStatus.Unavailable;
					return this.loginStatus;
				}
			}
			throw err;
		});
	}

	public async getCSRFToken(): Promise<string> {
		// if (this.csrfToken == null) {
			const headers = {
				'X-CSRF-Token': 'Fetch',
				'Cookie': (await this.getCookies()).join('; ')
			};
	
			const response = await axios({
				method: 'GET',
				url: new URL('/sap/hana/xs/formLogin/token.xsjs', this.baseUrl).href,
				headers: headers
			});
	
			if (response.status === 200) {
				return response.headers['x-csrf-token'];
			} else {
				const tokenErr = `Error when checking loggin status (code ${response.status}): ${response.statusText}`;
				throw tokenErr;
			}
		// }
		// return this.csrfToken;
	}

	public async login(username: string, password: string): Promise<LoginStatus> {
		const csrfToken = await this.getCSRFToken();

		const headers = {
			'Content-Type': 'application/x-www-form-urlencoded',
			'X-CSRF-Token': csrfToken
		};
		
		const response = await axios({
			method: 'POST',
			url: new URL('/sap/hana/xs/formLogin/login.xscfunc', this.baseUrl).href,
			headers: headers,
			data: {
				'xs-username': username,
				'xs-password': password
			}
		});

		if (response.status === 200) {
			await this.setCookies(response.headers['set-cookie']);
			this.loginStatus = LoginStatus.LoggedIn;
		} else {
			const tokenErr = `Error when checking loggin status (code ${response.status}): ${response.statusText}`;
			throw tokenErr;
		}

		return this.loginStatus;
	}

	public async request<T, D = any>(config: axios.AxiosRequestConfig<D>): Promise<axios.AxiosResponse<T, D>> {
		config.headers = config.headers ?? {};
		config.headers['Cookie'] = (await this.getCookies()).join('; ');

		if (['post', 'put'].indexOf(config.method.toLowerCase()) != -1) {
			config.headers['X-CSRF-Token'] = await this.getCSRFToken();
		}

		config.baseURL = this.baseUrl;

		return axios(config);
	}
}