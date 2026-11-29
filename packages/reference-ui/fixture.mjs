// SPDX-License-Identifier: Apache-2.0
export const scope = { workspaceId: 'studio', providerInstanceId: 'simulator' };
const collections = [
  ['Signal design', ['Field recorder', 'Wave library', 'Patch bank', 'Listening room', 'Tone studies']],
  ['Studio systems', ['Control surface', 'Mix console', 'Tape archive', 'Session notes', 'Monitor rig']],
];
const titles = [
  'Draft brief',
  'Map inputs',
  'Capture samples',
  'Review takes',
  'Label clips',
  'Test routing',
  'Check levels',
  'Gather notes',
  'Publish cut',
  'Archive session',
];
const statuses = [
  'running',
  'queued',
  'review',
  'done',
  'blocked',
  'failed',
  'running',
  'queued',
  'review',
  'done',
];

export function snapshot() {
  const entities = [{ type: 'organization', id: 'studio', name: 'Studio' }];
  for (const [groupIndex, [name, projects]] of collections.entries()) {
    const workstreamId = `group-${groupIndex}`;
    entities.push({ type: 'workstream', id: workstreamId, organizationId: 'studio', name });
    for (const [index, projectName] of projects.entries()) {
      const projectId = `${workstreamId}-project-${index}`;
      entities.push({
        type: 'project',
        id: projectId,
        workstreamId,
        name: projectName,
        goal: 'Deliver the next studio session.',
        acceptanceCriteria: ['Review the published cut'],
        ownerId: 'studio-lead',
        mode: 'finite',
        closurePolicy: 'owner-confirm',
        lifecycle: 'active',
        requiredTaskIds: [],
        requiredArtifactIds: [],
      });
      for (const row of titles.keys()) {
        const title = titles[(row + index * 2 + groupIndex) % titles.length];
        const id = `${projectId}-task-${String(row).padStart(2, '0')}`;
        const status = statuses[(index + row + groupIndex) % statuses.length];
        entities.push({ type: 'task', id, projectId, title, status, revision: 'r1' });
        if (row === 0 || status === 'running')
          entities.push({ type: 'run', id: `${id}-run`, taskId: id, status });
        if (row === 0 || status === 'done')
          entities.push({ type: 'artifact', id: `${id}-notes`, taskId: id, projectId, state: 'published' });
        if (['blocked', 'review'].includes(status) || (row === 0 && index === 0)) {
          entities.push({
            type: 'attention',
            id: `${id}-request`,
            projectId,
            taskId: id,
            reason: status === 'review' ? 'review' : status === 'blocked' ? 'human' : 'collaboration',
            blocking: status === 'blocked',
            resolved: false,
          });
        }
      }
    }
  }
  return {
    type: 'snapshot',
    scope,
    schemaVersion: 1,
    complete: true,
    observedAt: 100,
    sequence: 1,
    entities,
  };
}
