import { CertificateError, SessionExpiredError } from '../core/errors';
import { asArray, asDate, asObject, asString, type JsonObject } from '../core/json';
import { baseName, normalizePath, parentPath } from '../core/repositoryPath';
import type { HanaConnection } from './hanaConnection';

const CHANGE_API = '/sap/hana/xs/dt/base/change';
const CHANGE_MANAGEMENT = '/sap/hana/xs/lm/core/ChangeMgmt.xsjs';

export const OPEN_CHANGELIST = 1;
export const RELEASED_CHANGELIST = 2;
const PENDING_CONTRIBUTION = 1;
const APPROVED_CONTRIBUTION = 2;
/** The most changelists which a search returns. */
export const SEARCH_LIMIT = 200;

export interface Changelist {
	changeId: string;
	description: string;
	status: number;
	createdOn: Date;
	createdBy: string;
	/** Undefined when the server did not tell them. */
	contributors?: Contributor[];
}

/** What is not defined is not filtered. */
export interface ChangelistFilter {
	/** Who contributes to the changelist. */
	user?: string;
	status?: number;
	changeId?: string;
	/** First and last days of the release, as YYYY-MM-DD. */
	releasedFrom?: string;
	releasedTo?: string;
}

export interface Contributor {
	user: string;
	/** Whether the contribution was approved. All of them must be, to release the changelist. */
	status: 'pending' | 'approved' | 'unknown';
}

export interface ChangelistDetails {
	changeId: string;
	description: string;
	createdAt: Date;
	createdBy: string;
	entries: ChangelistEntry[];
}

export interface ChangelistEntry {
	path: string;
	isDeletion: boolean;
	activatedAt: Date;
	activatedBy: string;
	deliveryUnit: string;
}

export interface AssignedFile {
	path: string;
	changeId: string;
}

/** Inactive files, by their relation to the changelists. */
export interface InactiveFiles {
	unassigned: string[];
	assigned: AssignedFile[];
	/** In a changelist to which the current user does not contribute. */
	assignedToOthers: AssignedFile[];
}

/** Changelists (change recording) of the tenant. */
export class ChangeApi {
	constructor(private readonly connection: HanaConnection) { }

	async isTrackingEnabled(): Promise<boolean> {
		const data = asObject(await this.connection.requestJson({ method: 'GET', path: CHANGE_API }));
		return Boolean(data['ChangeTrackingStatus']);
	}

	/** Lists changelists, newest first. By default, the open ones of the current user. */
	async list(filter: { user?: string, status?: number } = {}): Promise<Changelist[]> {
		const data = await this.connection.requestJson({
			method: 'GET',
			path: CHANGE_API,
			backPack: {
				User: filter.user ?? this.connection.user,
				Status: filter.status ?? OPEN_CHANGELIST
			}
		});
		return toChangelists(data);
	}

	/** What is listed when nothing else is asked for: the open changelists of the current user. */
	get defaultFilter(): ChangelistFilter {
		return { user: this.connection.user, status: OPEN_CHANGELIST };
	}

	/**
	 * Lists the open changelists of the current user with their contributors. These come from the
	 * lifecycle management, so without access to it the changelists are returned without them.
	 */
	async listWithContributors(): Promise<Changelist[]> {
		try {
			return await this.search(this.defaultFilter);
		} catch (error) {
			if (error instanceof SessionExpiredError || error instanceof CertificateError) throw error;
			return this.list();
		}
	}

	/** Reads the current state of a changelist, with its contributors. */
	async get(changeId: string): Promise<Changelist & { contributors: Contributor[] }> {
		const changelist = (await this.search({ changeId })).find(found => found.changeId === changeId);
		if (changelist == null) throw new Error(`Changelist ${changeId} was not found`);
		return changelist;
	}

	/** Approves what a user contributed to a changelist. */
	async approve(changeId: string, user: string, comment: string): Promise<void> {
		const message = await this.manage({ action: 'approveContribution', changeID: changeId, userName: user, comment });
		// The format of the answer is not known, so check the result instead
		const { contributors } = await this.get(changeId);
		if (contributors.find(contributor => contributor.user === user)?.status !== 'approved') {
			throw new Error(notConfirmed(`the approval of ${changeId}`, message));
		}
	}

	async release(changeId: string): Promise<void> {
		const message = await this.manage({ action: 'releaseChange', changeID: changeId });
		if ((await this.get(changeId)).status !== RELEASED_CHANGELIST) {
			throw new Error(notConfirmed(`the release of ${changeId}`, message));
		}
	}

	async getDetails(changeId: string): Promise<ChangelistDetails> {
		const data = asObject(await this.connection.requestJson({
			method: 'GET',
			path: CHANGE_MANAGEMENT,
			query: { action: 'readObjects', changeId }
		}));
		return {
			changeId: asString(data['changeID']),
			description: asString(data['description']),
			createdAt: asDate(data['createdAt']),
			createdBy: asString(data['createdBy']),
			entries: asArray(data['entries']).map(entry => ({
				path: `/${asString(entry['package']).replaceAll('.', '/')}/${asString(entry['name'])}.${asString(entry['suffix'])}`,
				isDeletion: entry['is_deletion'] !== 'O',
				activatedAt: asDate(entry['activated_at']),
				activatedBy: asString(entry['activated_by']),
				deliveryUnit: asString(entry['delivery_unit'])
			}))
		};
	}

	/** Creates a changelist and returns its ID. */
	async create(description: string): Promise<string> {
		const data = asObject(await this.connection.requestJson({
			method: 'POST',
			path: CHANGE_API,
			json: { Description: description }
		}));
		const changeId = asString(data['ChangeId']);
		if (changeId === '') throw new Error('The server did not return the ID of the new changelist');
		return changeId;
	}

	async editDescription(changeId: string, description: string): Promise<void> {
		const response = await this.connection.request({
			method: 'POST',
			path: CHANGE_MANAGEMENT,
			// The lifecycle management page of the server sends JSON with this type
			headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
			body: Buffer.from(JSON.stringify({ action: 'editDescription', changeID: changeId, description }))
		});
		// The result is a sentence, so anything else is taken as a refusal
		const message = response.body.toString('utf8').trim();
		if (!message.includes('has been updated')) {
			throw new Error(notConfirmed(`the new description of ${changeId}`, message));
		}
	}

	findInactiveFiles(paths: readonly string[]): Promise<InactiveFiles> {
		return this.queryInactiveFiles({
			MassTransferData: paths.map(path => ({
				Pkg: parentPath(path).slice(1),
				Name: baseName(path),
				Dir: false
			}))
		});
	}

	findInactiveFilesInPackage(path: string): Promise<InactiveFiles> {
		return this.queryInactiveFiles({
			Mode: 'ACTIVATE_ALL',
			MassTransferData: [{ Path: normalizePath(path).slice(1), Dir: true }]
		});
	}

	/** Searches changelists of any user, newest first. Needs access to the lifecycle management. */
	async search({ user, status, changeId, releasedFrom, releasedTo }: ChangelistFilter): Promise<(Changelist & { contributors: Contributor[] })[]> {
		// Undefined values are left out of the JSON
		const filter = {
			contributor: user == null ? undefined : [user],
			changeStatus: status == null ? undefined : String(status),
			changeID: changeId,
			releasedFrom: releasedFrom && `${releasedFrom} 00:00:00.000`,
			releasedTo: releasedTo && `${releasedTo} 23:59:59.999`
		};
		const data = await this.connection.requestJson({
			method: 'GET',
			path: CHANGE_MANAGEMENT,
			query: { action: 'getChanges', filter: JSON.stringify(filter), limit: String(SEARCH_LIMIT) }
		});
		const contributors = new Map(asArray(data).map(change => [
			asString(change['changeID']),
			asArray(change['contributors']).map((contributor): Contributor => ({
				user: asString(contributor['user']),
				status: contributionStatus(Number(contributor['status']))
			}))
		]));
		return toChangelists(data).map(changelist => ({ ...changelist, contributors: contributors.get(changelist.changeId) ?? [] }));
	}

	/** Runs an action of the lifecycle management and returns its message. */
	private async manage(action: JsonObject): Promise<string> {
		const response = await this.connection.request({ method: 'POST', path: CHANGE_MANAGEMENT, json: action });
		return response.body.toString('utf8').trim();
	}

	private async queryInactiveFiles(backPack: JsonObject): Promise<InactiveFiles> {
		const data = asObject(await this.connection.requestJson({
			method: 'GET',
			path: CHANGE_API,
			backPack: { MassTransfer: true, ...backPack }
		}));
		const toAssigned = (file: JsonObject): AssignedFile => ({
			path: asString(file['Path']),
			changeId: asString(file['ChangeId'])
		});
		return {
			unassigned: asArray(data['Unassigned']).map(file => asString(file['Path'])),
			assigned: asArray(data['AssignedContributor']).map(toAssigned),
			assignedToOthers: asArray(data['AssignedNotContributor']).map(toAssigned)
		};
	}
}

/** Newest first. The number at the end of the IDs does not have a fixed length. */
function toChangelists(data: unknown): Changelist[] {
	return asArray(data).map(change => ({
		changeId: asString(change['changeID']),
		description: asString(change['description']),
		status: Number(change['status']),
		createdOn: asDate(change['createdOn']),
		createdBy: asString(change['createdBy'])
	})).sort((a, b) => b.changeId.localeCompare(a.changeId, undefined, { numeric: true }));
}

function contributionStatus(status: number): Contributor['status'] {
	return status === PENDING_CONTRIBUTION ? 'pending' : status === APPROVED_CONTRIBUTION ? 'approved' : 'unknown';
}

function notConfirmed(what: string, message: string): string {
	return `The server did not confirm ${what}${message && `: ${message.slice(0, 500)}`}`;
}
