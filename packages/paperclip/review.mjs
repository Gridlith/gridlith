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

// Each source is registered to one operator and issue. Only a single, addressed,
// fixed-choice question may be answered. Other interaction kinds stay in the source app.
export function createReviewSource(config) {
  const origin = originOf(config.origin);
  const company = pathId(config.companyId),
    project = pathId(config.projectId),
    issue = pathId(config.issueId);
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
  const base = `/api/issues/${issue}`;
  async function authorized() {
    // Pin the credential to this operation even if a credential callback rotates it.
    const token = typeof config.token === 'function' ? config.token() : config.token;
    requireValue(
      typeof token === 'string' && token.length > 0 && token.length <= 8192 && !/\s/.test(token),
      'Paperclip credential unavailable.',
    );
    const request = async (path, body) => {
      const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
      if (body) headers['Content-Type'] = 'application/json';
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
        throw Object.assign(new Error('Paperclip declined the answer.'), { code: 'ANSWER_REJECTED' });
      }
      return readJSON(response);
    };
    const me = await request('/api/cli-auth/me');
    requireValue(
      me.source === 'board_key' &&
        me.userId === user &&
        me.companyIds?.includes(company) &&
        me.memberships?.some(
          (m) => m.companyId === company && ['owner', 'admin', 'operator'].includes(m.membershipRole),
        ),
      'Current Paperclip operator cannot answer for this company.',
    );
    const task = await request(base);
    requireValue(
      task.id === issue &&
        task.companyId === company &&
        task.projectId === project &&
        label(task.title, 4096),
      'Paperclip issue or scope changed.',
    );
    const interactions = await request(`${base}/interactions`);
    requireValue(Array.isArray(interactions), 'Invalid interaction list.');
    return { task, interactions, request };
  }
  function projectRow(task, row) {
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
    const issuePrefix =
      prefix ??
      (typeof task.identifier === 'string'
        ? task.identifier.match(/^([a-z0-9][a-z0-9_-]{0,127})-\d+$/i)?.[1]
        : undefined);
    return {
      id,
      title: task.title,
      priority: questionPriority(task),
      text,
      revision,
      options,
      ...(issuePrefix ? { sourceUrl: `${origin}/${issuePrefix}/issues/${issue}` } : {}),
      ...(docs ? { docsUrl: docs.href } : {}),
    };
  }
  function receipt(row, id, revision, optionId, questionId) {
    const a = row?.result?.answers;
    requireValue(
      row?.id === id &&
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
  async function readIntent({ id, revision, optionId }) {
    const { task, interactions, request } = await authorized();
    const current = interactions.find((row) => row.id === id);
    const item = projectRow(task, current);
    requireValue(
      item && item.revision === revision && item.options.some((o) => o.id === optionId),
      'The reviewed question or choice changed.',
      'ANSWER_NO_LONGER_CURRENT',
    );
    const questionId = current.payload.questions[0].id;
    if (current.status === 'answered')
      return { accepted: receipt(current, id, revision, optionId, questionId) };
    requireValue(
      current.status === 'pending' && !['done', 'cancelled', 'canceled'].includes(task.status),
      'This question is no longer pending.',
      'ANSWER_NO_LONGER_CURRENT',
    );
    return { accepted: null, request, questionId };
  }
  return {
    async list() {
      const { task, interactions } = await authorized();
      if (['done', 'cancelled', 'canceled'].includes(task.status)) return [];
      return interactions
        .filter((row) => row.status === 'pending')
        .map((row) => projectRow(task, row))
        .filter(Boolean);
    },
    async readReceipt(intent) {
      const { accepted } = await readIntent(intent);
      return accepted;
    },
    async answer({ id, revision, optionId, confirmed }) {
      requireValue(confirmed === true, 'An explicit confirmation is required.');
      const { accepted, request, questionId } = await readIntent({ id, revision, optionId });
      if (accepted) return accepted;
      // Paperclip writes under a pending-state guard and atomically queues delivery.
      // Never automatically repeat a POST. A retry re-reads the authoritative result.
      try {
        const result = await request(`${base}/interactions/${id}/respond`, {
          answers: [{ questionId, optionIds: [optionId] }],
        });
        return receipt(result, id, revision, optionId, questionId);
      } catch (error) {
        if (error?.code === 'ANSWER_REJECTED') throw error;
        throw Object.assign(new Error('Paperclip submission outcome is unknown.'), {
          code: 'ANSWER_OUTCOME_UNKNOWN',
        });
      }
    },
  };
}
