import * as vscode from 'vscode';

const SCHEME = 'sapHanaStudioSqlValue';

/** Shows values of the results as read-only documents, which are not asked to be saved when closed. */
export class SqlValues implements vscode.Disposable, vscode.TextDocumentContentProvider {
	private readonly values = new Map<string, string>();
	private readonly subscriptions = [
		vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
		vscode.workspace.onDidCloseTextDocument(({ uri, isClosed }) => {
			if (uri.scheme === SCHEME && isClosed) this.values.delete(uri.query);
		})
	];
	private lastId = 0;

	provideTextDocumentContent(uri: vscode.Uri): string {
		return this.values.get(uri.query) ?? 'This value is not available anymore. Run the SQL again.';
	}

	async show(name: string, value: string): Promise<void> {
		// Another ID each time, as the same cell has another value in the next execution
		const id = String(++this.lastId);
		this.values.set(id, value);
		const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${name.replace(/[\\/]+/g, '_')}`, query: id });
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
	}

	dispose(): void {
		this.subscriptions.forEach(subscription => { subscription.dispose(); });
	}
}
