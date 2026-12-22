# Roadmap

What is planned and what each item needs. The order inside of each section is not a commitment. When something is finished, move it to [CHANGELOG.md](CHANGELOG.md) and update the features in [AGENTS.md](AGENTS.md).

## Planned

### Better changelist management

- [ ] Show the files of a changelist in the Changelists view
- [ ] Open a file, or compare it, from the changelist
- [ ] Edit the description
- [ ] View the contributors
- [ ] Create a changelist without having to activate a file
- [ ] Filter by user and status

**Already available:** `ChangeApi.getDetails()` returns the files, `ChangeApi.create()` creates changelists, and `ChangeApi.list()` accepts a user and a status. The items of the view have the `changelist` context value, for menus.

**Suggested design:** new nodes in `src/views/nodes.ts` as children of `ChangelistNode`, loaded only when the changelist is opened.

**To find out:** the endpoints to edit the description and to read the contributors.

### Run SQL on the tenant

- [ ] Run the selected text, or the whole editor, on a chosen tenant
- [ ] Show the results in a table, with a limit of rows
- [ ] Show the errors of the database in the editor
- [ ] Cancel a running statement
- [ ] Ask for confirmation before statements which change data
- [ ] Export the results

**Suggested design:** a `SqlApi` in `src/hana`, available as `tenant.sql`, and its commands in `src/commands/sqlCommands.ts`. It must be always visible on which tenant a statement will run.

**To find out:** the endpoint used by the Web IDE, the privileges it needs, and how it handles large results and cancellation.

### Graphical editor for `.calculationview` files

- [ ] Show the nodes and their connections, as read-only
- [ ] Show columns, joins, filters and calculated columns of a node
- [ ] Edit existing nodes
- [ ] Add, remove and connect nodes
- [ ] Preview the data (depends on running SQL)

**Already available:** the files are XML text documents which are saved as inactive, so an editor does not need to know about HANA.

**Suggested design:** a `CustomTextEditorProvider` in `src/editors`, contributed for `*.calculationview`, with the option to open the file as text. The XML model should not depend on VS Code, to be tested alone. The webview needs a restrictive content security policy.

**Main risk:** losing parts of the XML which the editor does not know. Change only the edited elements instead of writing the whole file again, and test with files from real projects that opening and saving does not change them.

**To find out:** which versions of the format are in use. Start with a collection of real examples, with the company data removed.

## Suggestions

Gaps found during the refactor. They still have to be discussed.

- [ ] **Conflict detection:** saving overwrites changes made by someone else since the file was opened. Needs a reliable modification date or version from the server.
- [ ] **Delete and rename** files and packages.
- [ ] **Change an expired password** without leaving VS Code.
- [ ] **Activation problems:** check if the server reports errors or warnings inside of successful responses, and show them in the editor.
- [ ] **Activate or revert many selected files** at once. Currently only the clicked one is used.
- [ ] **Search** by file name and content in the repository.
- [ ] **Publishing:** choose the publisher and package the extension. Needs a way to keep the saved tenants, as the ID of the extension changes.
- [ ] **Continuous integration** running `npm test`.
- [ ] **Debug** server-side JavaScript, which was in the roadmap of the first version.
