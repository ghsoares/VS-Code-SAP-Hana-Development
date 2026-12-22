import * as vscode from 'vscode';
import { fetchServerCertificate } from '../core/httpClient';
import type { Tenant } from './tenant';
import type { TenantRegistry } from './tenantRegistry';

/**
 * Shows the certificate of a tenant and lets the user trust it for that tenant only.
 * Returns whether the decision allows a new connection attempt.
 */
export async function reviewCertificate(registry: TenantRegistry, tenant: Tenant): Promise<boolean> {
	const { baseUrl, name, config: { certificate: trusted } } = tenant;
	const certificate = await vscode.window.withProgress({
		title: `Reading the certificate of '${name}'...`,
		location: vscode.ProgressLocation.Notification
	}, () => fetchServerCertificate(baseUrl));

	if (trusted == null && certificate.validationError == null) {
		return true;
	}
	if (trusted?.fingerprint256 === certificate.fingerprint256) {
		return true;
	}

	const detail = [
		`Server: ${baseUrl.host}`,
		`Issued to: ${certificate.subject}`,
		`Issued by: ${certificate.issuer}`,
		`Valid from ${certificate.validFrom} to ${certificate.validTo}`,
		`SHA-256 fingerprint:\n${certificate.fingerprint256}`,
		trusted && `Previously trusted fingerprint:\n${trusted.fingerprint256}`,
		certificate.validationError == null
			? 'This certificate passes the regular validation of your system.'
			: `Refused by the regular validation: ${certificate.validationError}`,
		'Compare the fingerprint with the one provided by the administrator of the server. If they are different, someone may be intercepting the connection and could read your password.'
	].filter(line => line != null).join('\n\n');

	const accept = certificate.validationError == null ? 'Use Regular Validation' : 'Trust This Certificate';
	const answer = await vscode.window.showWarningMessage(
		trusted == null
			? `The identity of '${name}' could not be verified`
			: `The certificate of '${name}' has changed since you trusted it`,
		{ modal: true, detail },
		accept
	);
	if (answer !== accept) return false;

	await registry.update(tenant, {
		certificate: certificate.validationError == null ? undefined : {
			fingerprint256: certificate.fingerprint256,
			subject: certificate.subject,
			validTo: certificate.validTo
		}
	});
	return true;
}
