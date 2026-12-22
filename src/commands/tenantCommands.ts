import * as vscode from 'vscode';
import { parseTenantUrl } from '../core/tenantUrl';
import { errorMessage } from '../core/errors';
import { reviewCertificate } from '../tenants/certificateTrust';
import type { Tenant, TenantConfig } from '../tenants/tenant';
import { askPassword, askText, confirm, withProgress } from '../ui/prompts';
import { TenantNode } from '../views/nodes';
import { expectNode, type CommandHandlers, type Services } from './command';

const HTTP_WARNING = 'The address uses HTTP, so your password and everything else can be read by anyone in the network path. Use HTTPS if the server supports it.';

export function tenantCommands({ registry }: Services): CommandHandlers {
	/** Checks the tenant again, asking about its certificate if that is what prevents the connection. */
	async function reconnect(tenant: Tenant): Promise<void> {
		tenant.connection.resetStatus();
		if (await tenant.connection.ensureChecked() === 'certificateUntrusted' && await reviewCertificate(registry, tenant)) {
			tenant.connection.resetStatus();
			await tenant.connection.ensureChecked();
		}
	}

	async function login(tenant: Tenant): Promise<void> {
		const { connection } = tenant;
		if (await connection.ensureChecked() === 'certificateUntrusted') {
			await reconnect(tenant);
		}
		switch (connection.status) {
			case 'loggedIn':
				void vscode.window.showInformationMessage(`Logged in to '${tenant.name}' as ${connection.user}`);
				return;
			case 'certificateUntrusted':
				return;
			case 'unavailable':
				throw new Error(`Tenant '${tenant.name}' is not available`);
		}

		if (tenant.baseUrl.protocol === 'http:' && !tenant.config.allowHttp) {
			if (!await confirm(`Log in to '${tenant.name}' without encryption?`, 'Log In Anyway', HTTP_WARNING)) return;
			await registry.update(tenant, { allowHttp: true });
		}

		const username = await askText(`Login to ${tenant.name}`, 'Username');
		if (username == null) return;
		const password = await askPassword(`Password of ${username}`);
		if (password == null) return;

		const status = await withProgress('Logging in...', () => connection.login(username, password));
		switch (status) {
			case 'loggedIn':
				void vscode.window.showInformationMessage(`Logged in to '${tenant.name}' as ${connection.user}`);
				return;
			case 'passwordChangeRequired':
				void vscode.window.showWarningMessage(`You must change your password on '${tenant.name}' before using it here`);
				return;
			case 'certificateUntrusted':
				throw new Error(`The certificate of '${tenant.name}' is not trusted`);
			case 'unavailable':
				throw new Error(`Tenant '${tenant.name}' is not available`);
			default:
				throw new Error('The username or the password is not correct');
		}
	}

	return {
		'sapHanaStudio.addTenant': async () => {
			const name = await askText('Add Tenant (1/2)', 'Name of the tenant', value => {
				if (!/^[a-z0-9][a-z0-9._-]*$/i.test(value.trim())) return 'Use only letters, numbers, ".", "_" and "-"';
				return registry.get(value.trim()) && 'There is already a tenant with this name';
			});
			if (name == null) return;

			const address = await askAddress('Add Tenant (2/2)', `Add '${name}' without encryption?`, 'Add Anyway');
			if (address == null) return;

			const tenant = await registry.add({ name, ...address });
			await reconnect(tenant);
		},

		'sapHanaStudio.editTenantUrl': async node => {
			const { tenant } = expectNode(node, TenantNode);
			const address = await askAddress(
				`Edit the URL of ${tenant.name}`, `Use '${tenant.name}' without encryption?`, 'Use Anyway', tenant.baseUrl.origin
			);
			if (address == null || address.baseUrl === tenant.baseUrl.origin) return;
			await reconnect(await registry.changeUrl(tenant, address));
		},

		'sapHanaStudio.deleteTenant': async node => {
			const { tenant } = expectNode(node, TenantNode);
			if (await confirm(`Delete tenant '${tenant.name}'?`, 'Delete', 'Nothing is changed on the server.')) {
				await registry.remove(tenant);
			}
		},

		'sapHanaStudio.login': node => login(expectNode(node, TenantNode).tenant),

		'sapHanaStudio.logout': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await withProgress('Logging out...', () => tenant.connection.logout());
		},

		'sapHanaStudio.reviewCertificate': node => reconnect(expectNode(node, TenantNode).tenant),

		'sapHanaStudio.forgetCertificate': async node => {
			const { tenant } = expectNode(node, TenantNode);
			await registry.update(tenant, { certificate: undefined });
			tenant.connection.resetStatus();
			await tenant.connection.ensureChecked();
		}
	};
}

/** Asks for the address of a tenant, and for a confirmation if it is not encrypted. */
async function askAddress(
	title: string, httpQuestion: string, httpAction: string, current?: string
): Promise<Pick<TenantConfig, 'baseUrl' | 'allowHttp'> | undefined> {
	const address = await askText(title, 'URL with the port, such as https://hana.example.com:4300', value => {
		try {
			parseTenantUrl(value);
			return undefined;
		} catch (error) {
			return errorMessage(error);
		}
	}, current);
	if (address == null) return undefined;

	const url = parseTenantUrl(address);
	if (url.origin === current) return { baseUrl: url.origin };
	const isHttp = url.protocol === 'http:';
	if (isHttp && !await confirm(httpQuestion, httpAction, HTTP_WARNING)) return undefined;
	return { baseUrl: url.origin, allowHttp: isHttp || undefined };
}
