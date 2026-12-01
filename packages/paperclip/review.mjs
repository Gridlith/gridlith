// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

function requireValue(ok, message, code) {
  if (!ok) throw Object.assign(new Error(message), code ? { code } : {});
}
function pathId(value) {
  requireValue(
    typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value),
    'Invalid Paperclip identifier.',
  );
  return value;
}
function label(value, max) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    !/\p{Cc}/u.test(value.replace(/[\t\r\n]/g, ''))
  );
}
function originOf(value) {
  const url = new URL(value);
  requireValue(
    url.origin === value &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))),
    'Invalid Paperclip origin.',
  );
  return url.origin;
}

async function readJSON(response) {
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Paperclip refused the request or returned an unexpected response.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    requireValue(size <= 1024 * 1024, 'Paperclip response exceeds the local limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const openIssueStatuses = new Set(['backlog', 'todo', 'in_progress', 'in_review', 'blocked']);

// The importer records one canonical PR URL and a scope marker as the entire description.
function importedPullRequest(description) {
  if (typeof description !== 'string' || description.length > 2048) return null;
  const lines = description.split(/\r?\n/);
  if (lines.at(-1) === 'gridlith-track-until-closed') lines.pop();
  if (lines.length !== 3 || lines[1] !== '' || !/^gridlith-review-[0-9a-f]{64}$/.test(lines[2])) return null;
  const url = lines[0];
  if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(url)) return null;
  return new URL(url).href === url ? url : null;
}

function tracksOpenPR(task) {
  return (
    typeof task.description === 'string' &&
    task.description.endsWith('\ngridlith-track-until-closed') &&
    !!importedPullRequest(task.description)
  );
}

function questionPriority(task) {
  const blockingOpenWork =
    Array.isArray(task.blocks) &&
    task.blocks.some(
      (edge) =>
        edge &&
        !edge.locked &&
        typeof edge.id === 'string' &&
        edge.id.length > 0 &&
        edge.id !== task.id &&
        openIssueStatuses.has(edge.status),
    );
  return task.priority === 'critical' || task.priority === 'high' || blockingOpenWork ? 'high' : 'regular';
}

// Each source is registered to an operator and a project or issue. Only an addressed,
// fixed-choice question may be answered. Other interaction kinds stay in the source app.
export function createReviewSource(config) {
  const origin = originOf(config.origin);
  const company = pathId(config.companyId);
  const project = pathId(config.projectId);
  const projectMode = config.scope === 'project';
  requireValue(config.scope == null || projectMode || config.scope === 'issue', 'Invalid Paperclip scope.');
  requireValue(
    !projectMode || (config.issueId == null && config.interactionId == null),
    'Conflicting Paperclip scopes.',
  );
  const fixedIssue = projectMode ? null : pathId(config.issueId);
  const user = config.userId;
  requireValue(label(user, 256), 'Paperclip operator ID required.');
  const target = config.interactionId == null ? null : pathId(config.interactionId);
  const prefix = config.companyPrefix == null ? null : pathId(config.companyPrefix);
  const docs = config.docsUrl ? new URL(config.docsUrl) : null;
  requireValue(
    !docs || (docs.protocol === 'https:' && !docs.username && !docs.password),
    'Invalid documentation link.',
  );
  const transport = config.fetch ?? fetch;
  async function authorized(allowViewer = false, writer = false) {
    // Pin the credential to this operation even if a credential callback rotates it.
    const credential = writer ? config.writer?.token : config.token;
    const token = typeof credential === 'function' ? credential() : credential;
    requireValue(
      typeof token === 'string' && token.length > 0 && token.length <= 8192 && !/\s/.test(token),
      'Paperclip credential unavailable.',
    );
    const request = async (path, body, withHeaders = false) => {
      const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers.Origin = origin;
      }
      const response = await transport(origin + path, {
        method: body ? 'POST' : 'GET',
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (body && [400, 401, 403, 404, 422].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        throw Object.assign(new Error('Paperclip declined the request.'), {
          code: writer ? 'DRAFT_NOT_SENT' : 'ANSWER_REJECTED',
        });
      }
      const data = await readJSON(response);
      return withHeaders ? { data, headers: response.headers } : data;
    };
    const me = await request('/api/cli-auth/me');
    const membership = me.memberships?.find((member) => member.companyId === company);
    const canAnswer = ['owner', 'admin', 'operator'].includes(membership?.membershipRole);
    requireValue(
      me.source === 'board_key' &&
        me.userId === (writer ? config.writer.userId : user) &&
        me.companyIds?.includes(company) &&
        (canAnswer || (allowViewer && membership?.membershipRole === 'viewer')),
      'Current Paperclip operator cannot use this company scope.',
    );
    return { request, canAnswer };
  }
  async function readTask(request, issue) {
    const task = await request(`/api/issues/${issue}`);
    requireValue(
      task.id === issue &&
        task.companyId === company &&
        task.projectId === project &&
        label(task.title, 4096),
      'Paperclip issue or scope changed.',
    );
    return task;
  }
  async function readInteractions(request, issue) {
    const interactions = await request(`/api/issues/${issue}/interactions`);
    requireValue(Array.isArray(interactions), 'Invalid interaction list.');
    return interactions;
  }
  function links(task) {
    const issuePrefix =
      prefix ??
      (typeof task.identifier === 'string'
        ? task.identifier.match(/^([a-z0-9][a-z0-9_-]{0,127})-\d+$/i)?.[1]
        : undefined);
    const primaryUrl = importedPullRequest(task.description);
    return {
      ...(primaryUrl ? { primaryUrl } : {}),
      ...(issuePrefix ? { sourceUrl: `${origin}/${issuePrefix}/issues/${task.id}` } : {}),
      ...(docs ? { docsUrl: docs.href } : {}),
    };
  }
  function projectRow(task, row) {
    const issue = task.id;
    if (
      row?.kind !== 'ask_user_questions' ||
      row.companyId !== company ||
      row.issueId !== issue ||
      row.addresseeUserId !== user ||
      row.addresseeAgentId ||
      (target && row.id !== target) ||
      row.payload?.version !== 1 ||
      row.payload.questions?.length !== 1
    )
      return null;
    const q = row.payload.questions[0];
    if (
      q.selectionMode !== 'single' ||
      !label(q.prompt, 16000) ||
      !label(q.id, 256) ||
      !Array.isArray(q.options) ||
      q.options.length < 1 ||
      q.options.length > 64
    )
      return null;
    const choices = q.options.filter((o) => !o.freeText);
    if (
      !choices.length ||
      choices.some(
        (o) =>
          !label(o.id, 256) ||
          !label(o.label, 4000) ||
          (o.description != null && !label(o.description, 8000)),
      ) ||
      new Set(choices.map((o) => o.id)).size !== choices.length
    )
      return null;
    const options = choices.map((o) => ({ id: o.id, label: o.label }));
    // Include option descriptions in the visible review text; labels alone can be ambiguous.
    const text = [
      q.prompt,
      q.helpText,
      ...choices.filter((o) => o.description).map((o) => `${o.label} — ${o.description}`),
    ]
      .filter(Boolean)
      .join('\n\n');
    const id = pathId(row.id);
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          origin,
          company,
          project,
          issue,
          user,
          id,
          task.title,
          q.id,
          row.payload,
          row.createdAt,
          row.requestedResolverPolicy,
          row.effectiveResolverPolicy,
        ]),
      )
      .digest('hex');
    return {
      id,
      title: task.title,
      priority: questionPriority(task),
      text,
      revision,
      options,
      ...links(task),
    };
  }
  function receipt(row, issue, interaction, id, revision, optionId, questionId) {
    const a = row?.result?.answers;
    requireValue(
      row?.id === interaction &&
        row.companyId === company &&
        row.issueId === issue &&
        row.kind === 'ask_user_questions' &&
        row.status === 'answered' &&
        row.resolvedByUserId === user &&
        row.addresseeUserId === user &&
        a?.length === 1 &&
        a[0].questionId === questionId &&
        a[0].optionIds?.length === 1 &&
        a[0].optionIds[0] === optionId &&
        typeof row.resolvedAt === 'string' &&
        Number.isFinite(Date.parse(row.resolvedAt)),
      'The requested answer was not verified by Paperclip.',
      'ANSWER_NO_LONGER_CURRENT',
    );
    return { id, revision, optionId, status: 'accepted', receiptId: row.id, acceptedAt: row.resolvedAt };
  }
  async function readIntent({ id, interactionId, revision, optionId }) {
    const { request } = await authorized();
    const issue = fixedIssue ?? pathId(id);
    const task = await readTask(request, issue);
    const interactions = await readInteractions(request, issue);
    const current = interactions.find((row) => {
      if (projectMode) {
        if (interactionId != null && row.id !== interactionId) return false;
      } else if (row.id !== id) return false;
      const item = projectRow(task, row);
      return item && item.revision === revision && item.options.some((o) => o.id === optionId);
    });
    requireValue(current, 'The reviewed question or choice changed.', 'ANSWER_NO_LONGER_CURRENT');
    const questionId = current.payload.questions[0].id;
    if (current.status === 'answered')
      return { accepted: receipt(current, issue, current.id, id, revision, optionId, questionId) };
    requireValue(
      current.status === 'pending' &&
        (projectMode
          ? openIssueStatuses.has(task.status)
          : !['done', 'cancelled', 'canceled'].includes(task.status)),
      'This question is no longer pending.',
      'ANSWER_NO_LONGER_CURRENT',
    );
    return { accepted: null, request, issue, interaction: current.id, questionId };
  }
  async function listProjectIssues(request) {
    const summaries = [];
    const ids = new Set();
    const query = new URLSearchParams({
      projectId: project,
      sortField: 'id',
      sortDir: 'asc',
      limit: '10',
    });
    for (;;) {
      const { data, headers } = await request(`/api/companies/${company}/issues?${query}`, null, true);
      requireValue(Array.isArray(data) && data.length <= 10, 'Invalid Paperclip project page.');
      for (const row of data) {
        const id = pathId(row?.id);
        requireValue(
          row.companyId === company && row.projectId === project && !ids.has(id),
          'Paperclip project pagination or scope changed.',
        );
        ids.add(id);
        summaries.push(row);
      }
      const more = headers.get('x-paperclip-has-more');
      const cursor = headers.get('x-paperclip-next-after-id');
      requireValue(
        more === 'true' || more === 'false',
        'Paperclip did not verify complete project pagination.',
      );
      if (more === 'false') {
        requireValue(!cursor, 'Invalid Paperclip final page.');
        break;
      }
      requireValue(
        data.length && cursor === data.at(-1).id && summaries.length < 10000,
        'Invalid or excessive Paperclip project pagination.',
      );
      query.set('afterId', cursor);
    }
    return summaries;
  }
  async function agentRoute(task, request) {
    const id = task.assigneeAgentId ?? config.writer?.agentId;
    if (!id || !request) return null;
    const agent = await request(`/api/agents/${pathId(id)}`);
    requireValue(
      agent.id === id &&
        agent.companyId === company &&
        label(agent.name, 256) &&
        !/\p{Cc}/u.test(agent.name) &&
        ['idle', 'active', 'running'].includes(agent.status),
      'Paperclip agent is unavailable.',
    );
    const issue = /^[A-Za-z0-9_-]+$/.test(task.identifier ?? '') ? task.identifier : task.id;
    return { id, destination: `${agent.name} (${id}) · Paperclip ${issue}` };
  }
  async function listSnapshot() {
    const { request, canAnswer } = await authorized(true);
    const descriptor = await request(`/api/projects/${project}`);
    requireValue(
      descriptor.id === project && descriptor.companyId === company && label(descriptor.name, 4096),
      'Paperclip project or scope changed.',
    );
    const projectInfo = { id: project, name: descriptor.name };
    const summaries = await listProjectIssues(request);
    const completedIds = summaries
      .filter((row) => row.status === 'done' && !tracksOpenPR(row))
      .map((row) => row.id);
    const open = summaries.filter((row) => openIssueStatuses.has(row.status) || tracksOpenPR(row));
    const items = [];
    // Failure to authorize delivery must never hide the operator’s read-only queue.
    const writer = config.writer && open.length ? await authorized(false, true).catch(() => null) : null;
    const agents = new Map();
    const readAgent =
      writer &&
      ((path) => {
        if (!agents.has(path)) agents.set(path, writer.request(path));
        return agents.get(path);
      });
    for (let i = 0; i < open.length; i += 4) {
      const group = await Promise.all(
        open.slice(i, i + 4).map(async (row) => {
          const task = await readTask(request, row.id);
          const tracking = tracksOpenPR(task);
          if (!tracking && task.status === 'done') return { completed: task.id };
          if (!tracking && !openIssueStatuses.has(task.status)) return {};
          if (
            task.parentId &&
            /^Operator instruction for [a-z0-9-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d*$/i.test(task.title)
          ) {
            const parent = summaries.find((row) => row.id === task.parentId);
            if (parent && !importedPullRequest(task.description)) return {};
          }
          const interactions = await readInteractions(request, task.id);
          const pending = interactions
            .filter((entry) => entry?.status === 'pending')
            .sort(
              (a, b) =>
                String(a.createdAt).localeCompare(String(b.createdAt)) ||
                String(a.id).localeCompare(String(b.id)),
            );
          const question = pending.map((entry) => projectRow(task, entry)).find(Boolean);
          const text = typeof task.description === 'string' ? task.description : '';
          const taskRevision = createHash('sha256')
            .update(JSON.stringify([origin, company, project, user, task.id, task.title, text, task.status]))
            .digest('hex');
          const card = question
            ? { ...question, interactionId: question.id, options: canAnswer ? question.options : [] }
            : {
                title: task.title,
                text,
                options: [],
                priority: questionPriority(task),
                ...links(task),
                revision: taskRevision,
              };
          const agent =
            card.primaryUrl && readAgent ? await agentRoute(task, readAgent).catch(() => null) : null;
          return {
            card: {
              ...(agent ? { agentDestination: agent.destination } : {}),
              ...card,
              id: task.id,
              taskId: task.id,
              taskRevision,
              needsAttention: !!question || task.assigneeUserId === user,
              status: tracking && !openIssueStatuses.has(task.status) ? 'in_review' : task.status,
              projectId: project,
              projectName: descriptor.name,
            },
          };
        }),
      );
      for (const { card, completed } of group) {
        if (card) items.push(card);
        if (completed) completedIds.push(completed);
      }
    }
    return { items, completedIds, projects: [projectInfo] };
  }
  return {
    ...(projectMode
      ? {
          listSnapshot,
          async listProjects() {
            const { request } = await authorized(true);
            const rows = await request(`/api/companies/${company}/projects`);
            requireValue(Array.isArray(rows), 'Project list unavailable.');
            return rows
              .filter((row) => row.companyId === company && label(row.name, 4096))
              .map((row) => ({ id: pathId(row.id), name: row.name }));
          },
        }
      : {}),
    async list() {
      if (projectMode) return (await listSnapshot()).items;
      const { request } = await authorized();
      const task = await readTask(request, fixedIssue);
      const interactions = await readInteractions(request, fixedIssue);
      if (['done', 'cancelled', 'canceled'].includes(task.status)) return [];
      return interactions
        .filter((row) => row.status === 'pending')
        .map((row) => projectRow(task, row))
        .filter(Boolean);
    },
    async prepareDraft({ mode, item, text, requestId }) {
      requireValue(
        projectMode &&
          ['agent', 'comment'].includes(mode) &&
          item.taskId === item.id &&
          item.projectId === project &&
          typeof text === 'string' &&
          text.trim() &&
          Buffer.byteLength(text) <= 12288,
        'Invalid draft target.',
      );
      const { request } = await authorized(mode === 'comment', mode === 'agent');
      const parent = await readTask(request, pathId(item.id));
      const url = importedPullRequest(parent.description);
      requireValue(
        url && url === item.primaryUrl && (openIssueStatuses.has(parent.status) || tracksOpenPR(parent)),
        'The selected PR changed.',
      );
      if (mode === 'comment') return { url };
      const agent = await agentRoute(parent, request);
      requireValue(agent && agent.destination === item.agentDestination, 'The selected agent changed.');
      const title = `Operator instruction for ${new URL(url).pathname.slice(1)}`;
      return {
        url,
        async deliver() {
          const result = await request(`/api/companies/${company}/issues`, {
            title,
            description: text,
            parentId: parent.id,
            projectId: project,
            assigneeAgentId: agent.id,
            status: 'todo',
            idempotencyKey: `gridlith-instruction-${requestId}`,
            allowDuplicate: true,
          });
          requireValue(
            typeof result.id === 'string' &&
              result.id.length > 0 &&
              result.companyId === company &&
              result.projectId === project &&
              result.parentId === parent.id &&
              result.assigneeAgentId === agent.id &&
              result.title === title &&
              result.description === text,
            'Paperclip delivery could not be verified.',
          );
          return { receiptId: result.id };
        },
      };
    },
    async readReceipt(intent) {
      const { accepted } = await readIntent(intent);
      return accepted;
    },
    async answer({ id, interactionId, revision, optionId, confirmed }) {
      requireValue(confirmed === true, 'An explicit confirmation is required.');
      const { accepted, request, issue, interaction, questionId } = await readIntent({
        id,
        interactionId,
        revision,
        optionId,
      });
      if (accepted) return accepted;
      // Paperclip writes under a pending-state guard and atomically queues delivery.
      // Never automatically repeat a POST. A retry re-reads the authoritative result.
      try {
        const result = await request(`/api/issues/${issue}/interactions/${interaction}/respond`, {
          answers: [{ questionId, optionIds: [optionId] }],
        });
        return receipt(result, issue, interaction, id, revision, optionId, questionId);
      } catch (error) {
        if (error?.code === 'ANSWER_REJECTED') throw error;
        throw Object.assign(new Error('Paperclip submission outcome is unknown.'), {
          code: 'ANSWER_OUTCOME_UNKNOWN',
        });
      }
    },
  };
}
