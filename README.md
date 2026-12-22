# SAP HANA Studio for VS Code

Browse, edit, compare and activate the files of SAP HANA XS repositories.

## Features

- Manage multiple systems (tenants);
- View and edit files, and create files and packages;
- Compare files between versions and tenants;
- Activate and revert files, assigning them to changelists;
- List the open changelists.

## Certificates

Certificates are validated as usual, including the authorities installed in the operating system. **If your company has its own certificate authority, installing it in the system is the best option**, and nothing else is needed.

For self-signed certificates, the extension shows the certificate and its SHA-256 fingerprint, and asks if you trust it. Compare the fingerprint with the one given by the administrator of the server. Then:

- only that exact certificate is accepted, and only for that tenant;
- nothing (including the password) is sent before the certificate is verified;
- if the server presents another certificate, the connection is refused until you review it;
- the decision can be undone with *Forget Trusted Certificate* in the menu of the tenant.

As the exact certificate is trusted, its expiration date and host name are not checked. `NODE_TLS_REJECT_UNAUTHORIZED` is neither used nor respected.

Passwords are not stored. The session cookies are kept in the secret storage of VS Code.

## Development

```sh
npm install
npm run build             # or "npm run watch"; press F5 to run the extension
npm test                  # types, lint, unit and integration tests
npm run test:unit         # without VS Code, against a fake server
```

The integration tests download VS Code. To use an installed one, set `VSCODE_TEST_EXECUTABLE` to its executable. Open this folder, and not its parent, for F5 to work.

### Structure

Each layer only depends on the ones above it. `core` and `hana` cannot import `vscode` (enforced by lint).

| Folder | Responsibility |
| --- | --- |
| `src/core` | HTTP with certificate verification, cookies, paths, errors |
| `src/hana` | `HanaConnection` (session, CSRF, login state) and the APIs built on it |
| `src/tenants` | Configured tenants, their persistence and certificate decisions |
| `src/fileSystem` | `sapHanaStudio://<tenant>/<path>` files for VS Code |
| `src/views` | Tree views; their nodes are the arguments of the commands |
| `src/ui` | Reusable prompts |
| `src/commands` | One file per area, mapping command IDs to handlers |
| `src/extension.ts` | Wires everything together |

Import `http` and `https` without the `node:` prefix: VS Code only adds proxy and system certificate support to the unprefixed names. It also ignores custom agents, see the comments in `src/core/httpClient.ts`.

### Where new features fit

- **Graphical `.calculationview` editor**: a `CustomTextEditorProvider` in `src/editors`, registered in `extension.ts` and contributed in `customEditors` with the pattern `*.calculationview`. The file system already provides the XML as a text document, with saving as inactive; the editor does not need to know about HANA.
- **SQL**: a `SqlApi` in `src/hana` using `HanaConnection.request()`, exposed as `tenant.sql` next to `repository` and `changes`, plus `src/commands/sqlCommands.ts`.
- **Changelist management**: `ChangeApi.getDetails()` already returns the files of a changelist, which can be the children of `ChangelistNode` in `src/views/changelistTree.ts`. Editing and contributors need new methods in `ChangeApi`. The nodes have the `changelist` context value for menus.
