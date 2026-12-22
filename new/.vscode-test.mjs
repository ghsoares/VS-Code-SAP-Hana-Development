import { defineConfig } from '@vscode/test-cli';

// Set VSCODE_TEST_EXECUTABLE to test against an installed VS Code instead of downloading one.
const executable = process.env.VSCODE_TEST_EXECUTABLE;

export default defineConfig({
	files: 'out/test/integration/**/*.test.js',
	mocha: { ui: 'tdd', timeout: 20000 },
	...(executable ? { useInstallation: { fromPath: executable } } : {})
});
