// SPDX-License-Identifier: Apache-2.0
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

export async function portfolioFixture() {
  const template = JSON.parse(await readFile(new URL('../portfolio.example.json', import.meta.url), 'utf8'));
  const sources = [],
    controls = [],
    env = {};
  for (const [index, basis] of [template.sources[0], template.sources[0], template.sources[1]].entries()) {
    const source = structuredClone(basis);
    source.id = ['east', 'west', 'desk'][index];
    source.label = ['East tracker', 'West tracker', 'Workspace host'][index];
    source.tokenEnv = `GRIDLITH_VIEWER_TEST_${index}_TOKEN`;
    const token = `fictional-viewer-${index}`;
    env[source.tokenEnv] = token;
    const control = { status: 200, calls: 0, badCredential: false };
    const server = createServer((req, res) => {
      control.calls++;
      res.setHeader('Content-Type', 'application/json');
      if (req.method !== 'GET' || req.headers.authorization !== `Bearer ${token}`) {
        control.badCredential = true;
        return res.writeHead(401).end('{}');
      }
      if (control.status !== 200)
        return res.writeHead(control.status).end('{"error":"untrusted response text"}');
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      const { companyId, paradevWorkspaceId } = source.settings;
      const projectId = source.settings.projects?.[0].projectId ?? source.settings.projectId;
      let body;
      if (source.kind === 'paradev' && pathname === '/trpc/workspace.get')
        body = {
          result: {
            data: {
              json: {
                id: paradevWorkspaceId,
                projectId,
                name: 'Orchid workspace',
                worktreeExists: true,
                worktreePath: '/tmp/source-handle',
              },
            },
          },
        };
      if (source.kind === 'paperclip') {
        if (pathname === '/api/health') body = { status: 'ok', serverVersion: '0.3.1' };
        if (pathname.endsWith('/projects'))
          body = [
            {
              id: projectId,
              companyId,
              name: `${source.label} project`,
              status: 'in_progress',
              archivedAt: null,
            },
          ];
        if (pathname.endsWith('/issues'))
          body = [
            { id: 'shared-task', projectId, companyId, title: `${source.label} task`, status: 'in_progress' },
          ];
        if (pathname.endsWith('/heartbeat-runs'))
          body = [
            {
              id: 'shared-run',
              companyId,
              agentId: 'demo-agent',
              scopeKind: 'issue',
              issueId: 'shared-task',
              status: 'running',
            },
          ];
        if (pathname.endsWith('/attention'))
          body = { companyId, items: [], nextCursor: null, generatedAt: new Date().toISOString() };
      }
      if (body === undefined) return res.writeHead(404).end('{}');
      res.end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    source.settings.origin = `http://127.0.0.1:${server.address().port}`;
    controls.push({ control, server });
    sources.push(source);
  }
  return {
    config: { sources },
    env,
    controls: controls.map((s) => s.control),
    async close() {
      await Promise.all(
        controls.map(
          ({ server }) =>
            new Promise((done) => {
              server.close(done);
              server.closeAllConnections();
            }),
        ),
      );
    },
  };
}
