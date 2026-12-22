# Change Log

## 0.1.0

Rewritten codebase. Tenants from 0.0.1 are imported, but a new login is needed.

### Added

- Self-signed certificates can be trusted per tenant, by fingerprint.
- Warning before using a tenant without encryption.
- Refresh button in the views, and retry when clicking an unavailable tenant.
- *Restore This Version*, after checking out a version.
- *Run SQL*, for the selection or the whole editor, with the results beside it. The tenant of each editor is shown in the status bar, and statements which can change data need a confirmation. The number of rows is limited by the setting `sapHanaStudio.sql.maxRows`.
- Long values of the SQL results can be opened in an editor, and the results can be exported as CSV, choosing for each one the delimiter and if row numbers are included. The settings `sapHanaStudio.sql.csvDelimiter` and `sapHanaStudio.sql.csvRowNumbers` have the default options.
- *Filter* for the changelists of a tenant, by contributor, status, ID and release dates. It is kept until it is cleared or VS Code is closed.
- *New Changelist*, in the changelists of a tenant, without having to activate a file.
- *Edit Description*, *Approve*, *Release* and *Copy ID and Description*, in the menu of a changelist. The description can only be edited in open changelists to which you contribute. Its tooltip shows the contributors, and the ones ready to be released have another icon.
- *Refresh* for the changelists of a single tenant.
- *Edit URL*, in the menu of a tenant. A new login is needed.
- *Blame Version*, to find the version in which a text was added to or removed from a file.

### Changed

- Activated versions are read-only. Before, saving one replaced the current content of the file.
- Dismissing the changelist selection cancels the activation. Before, the files already assigned were activated anyway.
- Refreshing a package or a tenant closes the packages inside of it, to send a single request to the server.
- URLs without a scheme use HTTPS.
- Requires VS Code 1.146.

### Removed

- *Save File (inactive)*, which was never implemented. Saving in the editor does it.

### Fixed

- Activation reported success for files which were not activated.
- JSON files could not be opened, and binary files were corrupted when copied.
- Files with special characters in the name could not be opened.
- Tenants with upper case letters were not found when VS Code restored their editors.
- An unreachable tenant caused an internal error.
- The changelists were not updated after logging in.
- Bulk comparison stopped at the first file missing in one of the tenants.
- Deleting a tenant left its session stored.
