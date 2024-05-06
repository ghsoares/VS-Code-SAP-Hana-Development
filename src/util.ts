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
