import type { Logger, SessionStore } from '../hana/hanaConnection';
import { HanaConnection } from '../hana/hanaConnection';
import { ChangeApi } from '../hana/changeApi';
import { RepositoryApi } from '../hana/repositoryApi';
import { SqlApi } from '../hana/sqlApi';

export interface PinnedCertificate {
	fingerprint256: string;
	/** Only informative, to be shown to the user. */
	subject: string;
	validTo: string;
}

/** What is persisted about a tenant. It has no secrets: the session is kept in the secret storage. */
export interface TenantConfig {
	name: string;
	baseUrl: string;
	/** Certificate which the user explicitly trusted, when the regular validation refuses it. */
	certificate?: PinnedCertificate;
	/** The user accepted to send credentials without encryption. */
	allowHttp?: boolean;
}

/** A configured tenant and the APIs to work with it. New API areas should be added here. */
export class Tenant {
	readonly connection: HanaConnection;
	readonly repository: RepositoryApi;
	readonly changes: ChangeApi;
	readonly sql: SqlApi;

	constructor(public config: TenantConfig, session: SessionStore, log: Logger, onStatusChange: (tenant: Tenant) => void) {
		this.connection = new HanaConnection({
			baseUrl: new URL(config.baseUrl),
			session,
			getPinnedFingerprint: () => this.config.certificate?.fingerprint256,
			onStatusChange: () => onStatusChange(this),
			log
		});
		this.repository = new RepositoryApi(this.connection);
		this.changes = new ChangeApi(this.connection);
		this.sql = new SqlApi(this.connection);
	}

	get name(): string {
		return this.config.name;
	}

	get baseUrl(): URL {
		return new URL(this.config.baseUrl);
	}
}
