import { defineConfig } from '@vscode/test-cli';

// Set VSCODE_TEST_EXECUTABLE to test against an installed VS Code instead of downloading one.
const executable = process.env.VSCODE_TEST_EXECUTABLE;

// Each file runs in its own VS Code, so that one suite does not depend on the state left by another.
export default defineConfig(['extension', 'explorerRefresh', 'sql', 'changelists'].map(name => ({
	label: name,
	files: `out/test/integration/${name}.test.js`,
	mocha: { ui: 'tdd', timeout: 30000 },
	...(executable ? { useInstallation: { fromPath: executable } } : {})
})));
