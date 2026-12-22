import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
	{ ignores: ['dist/**', 'out/**', '.vscode-test/**', 'web_api_inspect/**', '**/*.mjs'] },
	js.configs.recommended,
	...tseslint.configs.recommendedTypeChecked,
	{
		languageOptions: {
			parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
		},
		rules: {
			curly: ['warn', 'multi-line'],
			eqeqeq: ['error', 'always', { null: 'ignore' }],
			'@typescript-eslint/only-throw-error': 'error'
		}
	},
	{
		// These modules are not patched by VS Code under their `node:` names; see src/core/httpClient.ts.
		files: ['src/**/*.ts'],
		rules: {
			'no-restricted-imports': ['error', {
				paths: ['node:http', 'node:https', 'node:tls', 'node:net'].map(name => ({
					name,
					message: 'Import it without the "node:" prefix, otherwise VS Code proxy and certificate support is bypassed.'
				}))
			}]
		}
	},
	{
		// The protocol layers must stay testable outside of VS Code.
		files: ['src/core/**/*.ts', 'src/hana/**/*.ts'],
		rules: {
			'no-restricted-imports': ['error', {
				paths: ['vscode', 'node:http', 'node:https', 'node:tls', 'node:net']
			}]
		}
	},
	{
		// node:test and mocha track the promises returned by their own registration functions.
		files: ['test/**/*.ts'],
		rules: { '@typescript-eslint/no-floating-promises': 'off' }
	}
);
