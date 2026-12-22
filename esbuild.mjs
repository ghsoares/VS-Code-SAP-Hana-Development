import { readdirSync, rmSync } from 'node:fs';
import * as esbuild from 'esbuild';

const flags = new Set(process.argv.slice(2));
const production = flags.has('--production');

/** @type {import('esbuild').BuildOptions} */
const shared = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node24',
	external: ['vscode'],
	logLevel: 'info'
};

/** @type {import('esbuild').BuildOptions} */
const extension = {
	...shared,
	entryPoints: ['src/extension.ts'],
	outfile: 'dist/extension.js',
	minify: production,
	sourcemap: !production
};

if (production) {
	// Do not leave a development source map behind to be packaged.
	rmSync('dist', { recursive: true, force: true });
}

if (flags.has('--watch')) {
	const context = await esbuild.context(extension);
	await context.watch();
} else {
	await esbuild.build(extension);
}

if (flags.has('--tests')) {
	const testFiles = ['unit', 'integration'].flatMap(kind =>
		readdirSync(`test/${kind}`).filter(f => f.endsWith('.test.ts')).map(f => `test/${kind}/${f}`)
	);
	rmSync('out', { recursive: true, force: true });
	await esbuild.build({ ...shared, entryPoints: testFiles, outdir: 'out/test', outbase: 'test', sourcemap: true });
}
