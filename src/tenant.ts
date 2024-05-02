import axios from "axios";
import * as vscode from 'vscode';

export enum LoginStatus { 
	Unchecked,
	NotLogged,
	LoggedIn,
	NeedPasswordChange
};

export class SapTenant {
	public loginStatus: LoginStatus = LoginStatus.Unchecked;
	public csrfToken: string = null;

	constructor(
		public readonly name: string,
		public readonly baseUrl: string,
		public readonly context: vscode.ExtensionContext
	) { }

	public getCookies(): string[] {
		return this.context.globalState.get(`sapHanaStudio.tenant_${this.name}`, []);
	}

	public async setCookies(cookies: string | string[]): Promise<void> {
		if (cookies == null) return;
		if (!Array.isArray(cookies)) cookies = [cookies];
		cookies = cookies.join('; ').split('; ');
		await this.context.globalState.update(`sapHanaStudio.tenant_${this.name}`, cookies);
	}

	public async clearCookies(): Promise<void> {
		await this.context.globalState.update(`sapHanaStudio.tenant_${this.name}`, undefined);
	}

	public async checkLogin(): Promise<LoginStatus> {
		const headers = {
			'Cookie': this.getCookies().join('; ')
		};

		const response = await axios({
			method: 'GET',
			url: new URL('/sap/hana/xs/formLogin/checkSession.xsjs', this.baseUrl).href,
			headers: headers,
			withCredentials: true
		});

		if (response.status === 200) {
			if (response.data.login) {
				this.loginStatus = LoginStatus.LoggedIn;
				return LoginStatus.LoggedIn;
			} else if (response.data.pwdChange) {
				await this.clearCookies();
				this.loginStatus = LoginStatus.NeedPasswordChange;
			} else {
				await this.clearCookies();
				this.loginStatus = LoginStatus.NotLogged;
			}
		} else {
			const loginErr = `Error when checking loggin status (code ${response.status}): ${response.statusText}`;
			throw loginErr;
		}

		return this.loginStatus;
	}

	public async getCSRFToken(): Promise<string> {
		if (this.csrfToken == null) {
			const headers = {
				'X-CSRF-Token': 'Fetch',
				'Cookie': this.getCookies().join('; ')
			};
	
			const response = await axios({
				method: 'GET',
				url: new URL('/sap/hana/xs/formLogin/token.xsjs', this.baseUrl).href,
				headers: headers,
				withCredentials: true
			});
	
			if (response.status === 200) {
				this.csrfToken = response.headers['x-csrf-token'];
			} else {
				const tokenErr = `Error when checking loggin status (code ${response.status}): ${response.statusText}`;
				throw tokenErr;
			}
		}
		return this.csrfToken;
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
			},
			withCredentials: true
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

	public async request<T, D = any>(method: string, url: string, data: D = undefined): Promise<T> {
		const csrfToken = await this.getCSRFToken();

		const headers = {
			'X-CSRF-Token': csrfToken,
			'Cookie': this.getCookies().join('; ')
		};
		
		const response = await axios({
			method: method,
			url: new URL(url, this.baseUrl).href,
			headers: headers,
			data: data,
			withCredentials: true
		});

		return response.data;
	}
}