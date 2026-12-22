import * as vscode from 'vscode';
import { errorMessage } from '../core/errors';
import { parseTenantUrl } from '../core/tenantUrl';
import type { Logger, SessionStore } from '../hana/hanaConnection';
import { Tenant, type TenantConfig } from './tenant';

const TENANTS_KEY = 'sapHanaStudio.tenants.v2';
/** Used up to version 0.0.1, with [name, url] tuples. */
const LEGACY_TENANTS_KEY = 'sapHanaStudio.tenants';

/** The configured tenants, and their persistence. */
export class TenantRegistry implements vscode.Disposable {
	private readonly tenants = new Map<string, Tenant>();
	private readonly changeEmitter = new vscode.EventEmitter<Tenant | undefined>();

	/** Fired with a tenant when its state changes, or without one when the list itself changes. */
	readonly onDidChange = this.changeEmitter.event;

	constructor(
		private readonly state: vscode.Memento,
		private readonly secrets: vscode.SecretStorage,
		private readonly log: Logger
	) { }

	async load(): Promise<void> {
		const saved = this.state.get<TenantConfig[]>(TENANTS_KEY);
		if (saved != null) {
			saved.forEach(config => this.register(config));
		} else {
			await this.importLegacyTenants();
		}
	}

	get all(): Tenant[] {
		return Array.from(this.tenants.values());
	}

	/** Names are case-insensitive because VS Code changes the authority of URIs to lower case. */
	get(name: string): Tenant | undefined {
		return this.tenants.get(tenantKey(name));
	}

	async add(config: TenantConfig): Promise<Tenant> {
		if (this.get(config.name) != null) {
			throw new Error(`Tenant '${config.name}' already exists`);
		}
		const tenant = this.register(config);
		await this.save();
		this.changeEmitter.fire(undefined);
		return tenant;
	}

	async update(tenant: Tenant, changes: Pick<TenantConfig, 'certificate' | 'allowHttp'>): Promise<void> {
		tenant.config = { ...tenant.config, ...changes };
		await this.save();
		this.changeEmitter.fire(tenant);
	}

	/**
	 * Moves a tenant to another address. As it can be another server, the session, the trusted
	 * certificate and the permission to use HTTP are not kept.
	 */
	async changeUrl(tenant: Tenant, config: Pick<TenantConfig, 'baseUrl' | 'allowHttp'>): Promise<Tenant> {
		await this.sessionStore(tenant.name).clear();
		const moved = this.register({ name: tenant.name, ...config });
		await this.save();
		this.changeEmitter.fire(undefined);
		return moved;
	}

	async remove(tenant: Tenant): Promise<void> {
		this.tenants.delete(tenantKey(tenant.name));
		await this.save();
		await this.sessionStore(tenant.name).clear();
		this.changeEmitter.fire(undefined);
	}

	dispose(): void {
		this.changeEmitter.dispose();
	}

	private register(config: TenantConfig): Tenant {
		const tenant = new Tenant(config, this.sessionStore(config.name), this.log, changed => this.changeEmitter.fire(changed));
		this.tenants.set(tenantKey(config.name), tenant);
		return tenant;
	}

	private async save(): Promise<void> {
		await this.state.update(TENANTS_KEY, this.all.map(tenant => tenant.config));
	}

	private async importLegacyTenants(): Promise<void> {
		for (const [name, url] of this.state.get<[string, string][]>(LEGACY_TENANTS_KEY, [])) {
			try {
				if (this.get(name) != null) throw new Error('there is another tenant with the same name');
				this.register({ name, baseUrl: parseTenantUrl(url).origin });
			} catch (error) {
				this.log.warn(`Tenant '${name}' was not imported: ${errorMessage(error)}`);
			}
			// The old session format is not reused, so do not leave it behind.
			await this.secrets.delete(`sapHanaStudio.tenant_${name}`);
		}
		if (this.tenants.size > 0) await this.save();
	}

	private sessionStore(name: string): SessionStore {
		const key = `sapHanaStudio.session:${tenantKey(name)}`;
		return {
			load: async () => {
				const cookies = await this.secrets.get(key);
				return cookies == null ? {} : JSON.parse(cookies) as Record<string, string>;
			},
			save: async cookies => this.secrets.store(key, JSON.stringify(cookies)),
			clear: async () => this.secrets.delete(key)
		};
	}
}

function tenantKey(name: string): string {
	return name.toLowerCase();
}
