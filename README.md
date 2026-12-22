# SAP HANA Studio for VS Code

Browse, edit, compare and activate the files of SAP HANA XS repositories, and run SQL.

## Features

- Manage multiple systems (tenants);
- View and edit files, and create files and packages;
- Compare files between versions and tenants, and find the version which added or removed a text;
- Activate and revert files, assigning them to changelists;
- List the open changelists, or filter them by contributor, status, ID and release dates, create new ones, edit their descriptions, approve and release them;
- Run SQL and see the results.

## Running SQL

Open an editor with the SQL language and use *Run SQL*, in its title or context menu. It runs the selected text, or everything if nothing is selected. The first time, it asks for the tenant, which is then shown in the status bar: click there to change it.

- Statements are separated by `;`. **If one fails, the next ones are still executed.**
- Anything other than `SELECT`, `WITH` and `SET SCHEMA` needs a confirmation.
- `SET SCHEMA` and temporary tables only last for one execution, so run them together with the statements which need them.
- A running statement cannot be cancelled.
- Each query returns up to 1000 rows. Change it with the setting `sapHanaStudio.sql.maxRows`.
- Click ⤢ to open the whole value of a cell. LOB values are cut by the server at 99,999 characters, and are marked with ⚠ when they have this length.
- *Export as CSV* writes the rows which were returned, in UTF-8. The delimiter and the row numbers are chosen beside it, for each result. The settings `sapHanaStudio.sql.csvDelimiter` and `sapHanaStudio.sql.csvRowNumbers` have what is selected at first, from the next execution.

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

See [AGENTS.md](AGENTS.md) for the architecture and the rules to follow, and [ROADMAP.md](ROADMAP.md) for what is planned.
