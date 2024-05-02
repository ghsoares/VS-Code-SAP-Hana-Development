

export function getHeaderParameter(headers: any, param: string, defaultValue: any = null): any {
	param = param.toLowerCase();
	param = Object.keys(headers).find(k => k.toLowerCase() == param);
	return param == null ? defaultValue : headers[param];
}