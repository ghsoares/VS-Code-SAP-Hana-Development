import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CookieJar } from '../../src/core/cookieJar';
import { isDay } from '../../src/core/date';
import { findChange } from '../../src/core/findChange';
import { toHeaderJson } from '../../src/core/json';
import { commonParent, encodePath, normalizePath, parentPath, validateName } from '../../src/core/repositoryPath';
import { parseTenantUrl } from '../../src/core/tenantUrl';

describe('CookieJar', () => {
	it('keeps only names and values', () => {
		const jar = new CookieJar();
		assert.equal(jar.update(['a=1=2; path=/; secure', 'b=3; HttpOnly']), true);
		assert.equal(jar.header, 'a=1=2; b=3');
		assert.equal(jar.update(['b=3']), false);
	});

	it('removes expired cookies', () => {
		const jar = new CookieJar({ a: '1', b: '2', c: '3' });
		jar.update(['a=; Max-Age=0', 'b=; expires=Thu, 01 Jan 1970 00:00:00 GMT']);
		assert.equal(jar.header, 'c=3');
	});
});

describe('repository paths', () => {
	it('normalizes and splits', () => {
		assert.equal(normalizePath('a//b/'), '/a/b');
		assert.equal(normalizePath('/'), '');
		assert.equal(parentPath('/a/b.txt'), '/a');
		assert.equal(parentPath('/a'), '');
	});

	it('encodes special characters and refuses traversal', () => {
		assert.equal(encodePath('/a b/c#?.js'), '/a%20b/c%23%3F.js');
		assert.throws(() => encodePath('/a/../b'));
	});

	it('finds the common parent of files', () => {
		assert.equal(commonParent(['/a/b/x', '/a/b/c/y']), '/a/b');
		assert.equal(commonParent(['/a/bc/x', '/a/b/x']), '/a');
		assert.equal(commonParent(['a/x', 'b/x']), '');
	});

	it('validates names', () => {
		assert.equal(validateName('file.xsjs'), undefined);
		for (const name of ['', '..', 'a/b', 'a\\b', 'a\nb']) assert.ok(validateName(name), name);
	});
});

describe('parseTenantUrl', () => {
	it('defaults to HTTPS and keeps only the origin', () => {
		assert.equal(parseTenantUrl('hana.example.com:4300').origin, 'https://hana.example.com:4300');
		assert.equal(parseTenantUrl('http://hana:8000/sap/hana?x=1').href, 'http://hana:8000/');
	});

	it('refuses credentials and other schemes', () => {
		assert.throws(() => parseTenantUrl('https://user:pass@hana'));
		assert.throws(() => parseTenantUrl('file:///etc/passwd'));
	});
});

it('escapes header JSON to ASCII', () => {
	const encoded = toHeaderJson({ a: 'ação €' });
	assert.match(encoded, /^[\x20-\x7e]+$/);
	assert.deepEqual(JSON.parse(encoded), { a: 'ação €' });
});

describe('findChange', () => {
	const find = (items: number[], test: (item: number) => boolean) => findChange(items, item => Promise.resolve(test(item)));

	it('finds where the result changes', async () => {
		const items = Array.from({ length: 20 }, (_, index) => index);
		for (const limit of items.slice(1)) {
			assert.deepEqual(await find(items, item => item >= limit), { index: limit, result: true });
			assert.deepEqual(await find(items, item => item < limit), { index: limit, result: false });
		}
	});

	it('does not guess when both ends are equal', async () => {
		assert.equal(await find([1, 2, 3], () => true), undefined);
		assert.equal(await find([1, 2, 3], item => item === 2), undefined);
		assert.equal(await find([], () => true), undefined);
	});
});

describe('isDay', () => {
	it('accepts only existing days', () => {
		for (const day of ['2023-06-30', '2024-02-29']) assert.ok(isDay(day), day);
		for (const day of ['', '2023-02-29', '2023-06-31', '2023-13-01', '30/06/2023', '2023-6-3']) assert.ok(!isDay(day), day);
	});
});
