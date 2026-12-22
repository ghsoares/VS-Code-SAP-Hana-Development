import * as vscode from 'vscode';

/** Repository files are addressed as sapHanaStudio://<tenant>/<package>/<file>[?version=<n>] */
export const SCHEME = 'sapHanaStudio';

export function repositoryUri(tenantName: string, path = '', version?: number): vscode.Uri {
	return vscode.Uri.from({
		scheme: SCHEME,
		authority: tenantName,
		path,
		query: version == null ? '' : `version=${version}`
	});
}

/** The activated version addressed by a URI, or undefined when it is the current content. */
export function versionOf(uri: vscode.Uri): number | undefined {
	const version = Number(new URLSearchParams(uri.query).get('version') ?? NaN);
	return Number.isInteger(version) ? version : undefined;
}
