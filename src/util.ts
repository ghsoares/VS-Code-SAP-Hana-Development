import path from 'path';

var tlsRejectUnauthorizedCount = 0;

export function raiseTLSRejectUnauthorized(): void {
	tlsRejectUnauthorizedCount++;
	process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = tlsRejectUnauthorizedCount > 0 ? '0' : '1';
}

export function dropTLSRejectUnauthorized(): void {
	tlsRejectUnauthorizedCount--;
	process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = tlsRejectUnauthorizedCount > 0 ? '0' : '1';
}

export function getCommonParent(paths: string[]): string {
	const splitPaths = paths.map(p => p.split(/\/|\\/g).map(f => f.trim()).filter(f => f != ''));
	const maxLen = paths.reduce((prev, curr) => Math.max(prev, curr.length), 0);

	let prevCommon = [];
	let found = false;
	for (let i = 0; i < maxLen; i++) {
		if (found) break;
		let p = splitPaths[0][i];
		for (let j = 0; j < paths.length; j++) {
			if (i == splitPaths[j].length || splitPaths[j][i] != p) {
				found = true;
				break;
			}
		}
		if (found) break;
		prevCommon.push(p)
	}
	return prevCommon.join('/');
}

export function getHeaderParameter(headers: any, param: string, defaultValue: any = null): any {
	param = param.toLowerCase();
	param = Object.keys(headers).find(k => k.toLowerCase() == param);
	return param == null ? defaultValue : headers[param];
}

export function formatDate(d: Date): string {
	// return String(d.getFullYear()) + '/' +
	// 	String(d.getMonth() + 1).padStart(2, '0') + '/' +
	// 	String(d.getDate()).padStart(2, '0') + ' ' +
	// 	String(d.getHours()).padStart(2, '0') + ':' +
	// 	String(d.getMinutes()).padStart(2, '0') + ':' +
	// 	String(d.getSeconds()).padStart(2, '0') + ':';
	return d.toLocaleString();
}

export function joinPath(...paths: string[]): string {
	return path.sep === '\\' ? path.join(...paths).replaceAll('\\', '/') : path.join(...paths);
}

type AnyArrayKind<T> = { 
	length: number,
	[index: number]: T
};

export function compareArray<T1, T2 extends AnyArrayKind<T1>>(a: T2, b: T2): boolean {
	if (a.length != b.length) return false;
	for (let i = a.length - 1; i >= 0; i--) {
		if (a[i] != b[i]) return false;
	}
	return true;
}