# Answer an addressed Paperclip question

The desktop review host uses a separate, write-capable adapter for a registered issue or an explicitly selected project. The portfolio viewer and existing controller hosts remain read-only. Register the Paperclip origin, company ID, project ID, issue ID and the expected board user ID. An optional interaction ID narrows the source to a single question. Supply the board credential on the trusted host. Paperclip requires company membership with issue mutation permissions for the addressed human; a viewer-only credential cannot be used to answer. A normal Paperclip browser login lets the Focus action open the same native issue. The host can also supply a reviewed HTTPS documentation link for the Docs action.

The first implementation handles a native pending `ask_user_questions` interaction with one single-select question explicitly addressed to the registered board user. It preserves upstream option IDs, displays the prompt, help text and option descriptions, and only offers choices that can be submitted without custom text. Multi-question forms, multi-select, free-text-only forms, delegated audiences and other interaction types remain in the source application. Loopback HTTP and HTTPS origins are supported.

Each read verifies the current board key identity, membership, company, project and issue. The host creates an intent for one option on the displayed revision. Only a separate operator confirmation calls `answer({id, revision, optionId, confirmed: true})`. The adapter re-reads the question through the same operator identity and refuses a changed question or option. Paperclip atomically updates a pending interaction and records its answer; the displayed receipt uses the matching resolver, exact selected option and provider timestamp. After a lost response, the host calls the read-only `readReceipt({id, revision, optionId})`. It returns the verified matching receipt, or null if the exact choice is still pending. Changed scope, an unavailable source and a conflicting answer raise an error. Repeating a confirmed request reads the already-recorded answer when it matches, with no second write.

Verified against the official Paperclip server revision below. Credential and source setup are private to the host. [Interaction routes](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/routes/issues.ts) · [Provider answer semantics](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/services/issue-thread-interactions.ts)

## Set the priority of a question

The originating agent sets the parent issue's `priority` when creating the issue, or updates it with `PATCH /api/issues/{issueId}`. Use `high` or `critical` for high attention and `medium` (the upstream default) or `low` for regular attention. Paperclip stores priority on the issue, so its pending questions share that setting. Separate issues can carry different priorities at the same time.

A first-class dependency takes precedence over a regular issue priority. Set the downstream issue’s `blockedByIssueIds` to include the issue that holds the question, preserving its other blockers. Gridlith reads the issue’s outgoing `blocks` list on every refresh. A visible dependent in backlog, to do, in progress, in review or blocked raises the question to high attention. Completed or cancelled dependents, locked references without visible status, incoming blockers and prose alone do not raise it. Priority changes preserve the question revision and its read state. [Paperclip issue schema](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/packages/shared/src/validators/issue.ts) · [Issue priority and status values](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/packages/shared/src/constants.ts) · [Issue detail and dependency visibility](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/routes/issues.ts)


## Open a project-wide queue

Set `scope` to `project` and supply the company, project and viewer identifiers. Omit the issue and interaction identifiers. Existing single-issue profiles continue to use their registered issue. Project mode shows open issues across the selected project, including tasks that have no question. Each card keeps its own Paperclip issue link. For a PR imported by the review queue, the provider also supplies its canonical GitHub pull request URL as the primary destination. It recognizes the exact description format written by the importer, including the review marker. Other cards use the native issue link. A configured documentation URL opens the project's reference document. The project stays in the matrix when its queue is empty.

A card keeps the issue ID as its identity. A question addressed to the viewer or an open issue explicitly assigned to that viewer requests attention. The issue revision tracks its title, description and status separately from the current interaction. The oldest eligible pending question addressed to the viewer supplies its choices. After that question is answered, the next eligible question can take its place on the same card. For a task without an eligible question, the card shows the issue description. A viewer with read-only membership can inspect cards. Confirming an answer requires an authorized operator and rechecks the issue, addressee, interaction revision and selected option. Answer receipts identify the interaction separately from the issue.

The queue reads the project through authenticated issue pages that include descriptions ordered by ID. Each page must include Paperclip's pagination metadata. An incompatible server, restricted pagination, a failed read or a scope mismatch makes the snapshot unavailable. For imported PRs marked for tracking, the card remains open across local status changes until the importer verifies GitHub closure and clears its tracking marker. Other tasks use the provider's `done` status as completion evidence. Cancellation, removal from the list, a lost grant and an answered question do not establish issue completion. [Paperclip issue index and detail routes](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/routes/issues.ts)

### Operator delivery from the PR queue

For an imported PR, **Ask agent** creates a Paperclip child issue, assigns it to the agent shown at confirmation, and puts the exact confirmed text in its description. The child links back to the imported issue, whose description contains the canonical GitHub PR URL. The parent issue retains its original assignment. If the parent is assigned to a user, the operator can designate a fallback agent for that project. The agent needs its own repository access to carry out GitHub work. Delivery records the instruction; GitHub determines whether the PR closed.

On the Mac running Gridlith, store the following JSON in `~/Library/Application Support/Gridlith/operator-delivery.json`. Use a user-owned directory with mode 0700 and a user-owned regular file with mode 0600. Restart Gridlith after provisioning or rotating the profile. The first four fields must match the selected project. Supply a dedicated Paperclip board key for an operator, admin or owner with permission to read the PR issue and agent, create child issues, and assign the chosen agent in this project. Keep the key in this private local file.

```json
{
  "origin": "http://127.0.0.1:3100",
  "companyId": "company-id",
  "projectId": "project-id",
  "userId": "viewer-user-id",
  "writerUserId": "operator-user-id",
  "token": "<operator-board-key>",
  "agentId": "designated-agent-id"
}
```

**Post comment** uses the Mac user's active GitHub CLI login for github.com. Sign in with `gh auth login --hostname github.com` using an account with permission to comment on the chosen PR. Gridlith verifies the PR is open, posts the confirmed wording as a conversation comment, and checks the returned comment URL and body. Each confirmation is attempted once. After an ambiguous outcome, inspect the Paperclip child issues or GitHub PR conversation before composing another request.
