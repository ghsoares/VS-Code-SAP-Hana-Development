# AGENTS.md

Guide for whoever changes this repository, person or coding agent. See [README.md](README.md) for usage and [ROADMAP.md](ROADMAP.md) for planned features.

## What this is

A VS Code extension to develop on SAP HANA XS repositories, replacing the SAP HANA Web IDE. It works directly on the server (a *tenant*) through the same HTTP endpoints used by the Web IDE: there is no local copy of the files.

Terms used in the code:

- **Tenant**: a configured server, with a name and a URL.
- **Package**: a folder of the repository.
- **Inactive**: saved on the server but not released. **Activating** a file releases it and creates a **version**. **Reverting** discards the inactive content.
- **Changelist**: groups the activated files, when the tenant has change tracking enabled.
- **SapBackPack**: header in which the repository API receives its parameters, as JSON.

## Commands

```sh
npm install
npm run build              # bundles to dist/; press F5 in VS Code to run it
npm run typecheck
npm run lint
npm run test:unit          # Node.js only, a few seconds
npm run test:integration   # inside VS Code, which is downloaded
npm test                   # all of the checks above
```

- Set `VSCODE_TEST_EXECUTABLE` to use an installed VS Code in the integration tests. It must be the binary itself (such as `/usr/share/code/code`), not the `code` launcher script.
- On Linux without a display, or to not have windows opening, use `xvfb-run -a npm run test:integration`.
- To run a single integration suite: `node esbuild.mjs --tests && npx vscode-test --label explorerRefresh`.

## Current features

| Area | Features | Code |
| --- | --- | --- |
| Tenants | Add, edit the URL, delete, login, logout, import from version 0.0.1 | `commands/tenantCommands.ts`, `tenants/` |
| Certificates | Regular validation, or trust in an exact certificate per tenant | `core/httpClient.ts`, `tenants/certificateTrust.ts` |
| Files | Browse, open, save as inactive, create files and packages, copy and paste (also between tenants), copy path | `fileSystem/`, `commands/fileCommands.ts` |
| Release | Activate a file or a whole package choosing the changelist, revert, find inactive files | `commands/activation.ts`, `commands/fileCommands.ts` |
| Versions | Open an activated version as read-only, restore it as inactive | `commands/fileCommands.ts` |
| Comparison | With the active version, between versions, with another tenant (current or active), many files at once, find the version which added or removed a text | `commands/compareCommands.ts` |
| SQL | Run the selection or the whole editor, results in a page, open a whole value, export as CSV with options for each result, errors in the editor | `commands/sqlCommands.ts`, `hana/sqlApi.ts`, `core/sqlScript.ts`, `core/csv.ts`, `views/sql*.ts` |
| Changelists | List the open ones of the user with their contributors, filter by contributor, status, ID and release dates, create, edit the description, approve, release, copy as text, list the files of the given IDs | `views/changelistTree.ts`, `commands/changelistCommands.ts` |

Not supported: deleting and renaming files or packages, and changing an expired password.

## How it works

| Folder in `src/` | Responsibility |
| --- | --- |
| `core` | HTTP with certificate verification, cookies, paths, JSON readers, errors |
| `hana` | `HanaConnection` and the APIs built on it: `RepositoryApi`, `ChangeApi`, `SqlApi` |
| `tenants` | `Tenant` (configuration, connection and APIs), `TenantRegistry` (list and persistence) |
| `fileSystem` | Repository files as `sapHanaStudio://<tenant>/<path>[?version=<n>]` |
| `views` | Tree views, whose nodes are the arguments of the commands, and the SQL results and status bar |
| `ui` | Reusable prompts |
| `commands` | One file per area, mapping command IDs to handlers |
| `extension.ts` | Creates and connects everything; has no logic of its own |

- **Requests**: `HanaConnection.request()` adds the session cookies, gets a CSRF token before each change, follows redirects only inside of the tenant, and detects expired sessions. An expired session is answered with status 200 and an `x-sap-login-page` header.
- **State**: a change in the login status goes from `HanaConnection` to `TenantRegistry.onDidChange`, which updates both views.
- **Files**: `RepositoryFileSystem` makes the repository available to any VS Code editor. Editors do not need to know about HANA.
- **Changelists**: `ChangeMgmt.xsjs` answers an edited description with a sentence, not JSON. Without the expected sentence, the edit is reported as failed. The answers to approving and releasing are not known, so the changelist is read again to check them. The contributors also come from there, and without access to it the view uses the changes API, which does not have them. With a filter there is no such fallback, as the result would be different.
- **SQL**: a script is split by the extension and sent in a single request, because the current schema and temporary tables only last for one. The server continues after a statement which fails. In `errorPos`, rows count from one, starting at the `pos` sent with the statement, and columns count from zero. LOB values are cut to `limitLOBColumnSize` characters without any sign of it, but strings are not.
- **SQL results**: the links of the page run commands, which must be in `enableCommandUris`, with the position of the table or value as argument. Its only script, allowed by a nonce, puts the selected CSV options in the link which exports. Every value of the database must be escaped.
- **Storage**: tenants are in `globalState` (`sapHanaStudio.tenants.v2`) and session cookies in `SecretStorage`. Passwords are never stored.

## Rules

### Security

- Never disable certificate validation globally, nor use `NODE_TLS_REJECT_UNAUTHORIZED`.
- Every request to a tenant goes through `HanaConnection`, never through `fetch` or `https` directly.
- In `core/httpClient.ts`, nothing can be written to the socket before `verifyServer()` accepts it. This is why `end()` is only called in `onConnected()`.
- Only trust a certificate after an explicit decision of the user, who must see its fingerprint.
- Never log headers, bodies, cookies or credentials.
- Do not put addresses, users or data of real tenants in code, tests, documentation or commits. The keys in `test/fixtures` are only for tests.

### Traps of VS Code

- Import `http`, `https`, `tls` and `net` **without** the `node:` prefix. VS Code only adds proxy and system certificate support to the unprefixed names. Enforced by lint.
- A custom `https.Agent` is **ignored** for remote hosts, but works for `localhost`. Test network changes inside VS Code with another address, as the certificate suite does with `127.0.0.2`.
- URIs have their authority changed to lower case, so tenant names are case-insensitive. Use `TenantRegistry.get()`.
- Refreshing a tree item makes VS Code ask for the children of every open package below it. To send a single request, `RepositoryTreeProvider` has two methods:
  - `refresh()` closes the packages inside, for when the user asks for it or when changes can be at any level;
  - `reload()` keeps them open with what was already loaded, for changes directly in the package.

### Code

- `core` and `hana` cannot import `vscode`, so that they can be tested without it. Enforced by lint.
- There are no runtime dependencies. Discuss before adding one.
- Read server responses with the helpers of `core/json.ts`, instead of casting them.
- Build paths with `core/repositoryPath.ts` and URIs with `fileSystem/uris.ts`. Do not concatenate them.
- Use the error classes of `core/errors.ts`. Command handlers just throw: `registerCommands()` logs and shows the error.
- Start command handlers with `expectNode()`, and with `requireLogin()` if they access the server.
- Ask for confirmation before discarding or releasing something on the server.
- Never report success for something which was skipped or cancelled.
- Avoid unnecessary requests: the tenants are shared with other people.
- Do not change the extension `name`, the `sapHanaStudio` scheme or the storage keys without a migration. Adding a `publisher` changes the ID of the extension, which loses the saved tenants.
- Keep `@types/vscode` on the same version as `engines.vscode`.
- TypeScript stays below 6.1 while `typescript-eslint` does not support newer versions.

### Adding a command

1. Add the handler to the file of its area in `src/commands` (a new area must also be added in `extension.ts`).
2. Contribute it in `package.json`, under `commands` and `menus`. If it needs a tree item, hide it from `commandPalette`.
3. Menus use the `contextValue` of the items: `tenant.<status>[.pinned]`, `package`, `file`, `file.inactive` and `changelist[.pending|.approved|.released][.editable]`. In the changelists view, a tenant with a filter ends with `.filtered`.

### Tests

- Put protocol tests in `test/unit`, and what depends on VS Code in `test/integration`. A new integration file must also be listed in `.vscode-test.mjs`.
- `test/fakeHana.ts` imitates the server based on what the extension expects. **Passing tests do not prove that a real tenant behaves the same way**: say so when something was only tested with it.
- Do not guess endpoints. Confirm them on a real tenant (for example, in the network tab of the browser while using the Web IDE) and then add them to the fake server.
- Never run automated tests against real tenants. Activating and reverting affect other people.

### Before finishing

- `npm test` passes.
- `CHANGELOG.md` has the changes which matter to users.
- This file, `README.md` and `ROADMAP.md` are still correct.
