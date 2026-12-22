import { asArray, asDate, asObject, asString, type JsonObject } from '../core/json';
import { baseName, normalizePath, parentPath } from '../core/repositoryPath';
import type { HanaConnection } from './hanaConnection';

const CHANGE_API = '/sap/hana/xs/dt/base/change';
const CHANGE_MANAGEMENT = '/sap/hana/xs/lm/core/ChangeMgmt.xsjs';

export const OPEN_CHANGELIST = 1;

export interface Changelist {
	changeId: string;
	description: string;
	status: number;
	createdOn: Date;
	createdBy: string;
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
		return asArray(data).map(change => ({
			changeId: asString(change['changeID']),
			description: asString(change['description']),
			status: Number(change['status']),
			createdOn: asDate(change['createdOn']),
			createdBy: asString(change['createdBy'])
		})).sort((a, b) => b.changeId.localeCompare(a.changeId));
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
			throw new Error(`The server did not confirm the new description of ${changeId}${message && `: ${message.slice(0, 500)}`}`);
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
