// SPDX-License-Identifier: Apache-2.0
import { snapshot } from '../fixture.mjs';
export function createDemo() {
  const entities = snapshot().entities;
  const answered = new Set();
  return {
    async list() {
      return entities
        .filter((e) => e.type === 'task')
        .map((task) => {
          const project = entities.find((e) => e.id === task.projectId);
          const question = task.status === 'review' || task.status === 'blocked';
          const options =
            question && !answered.has(task.id)
              ? [
                  { id: 'ready', label: 'Ready for review' },
                  { id: 'revise', label: 'Request a revision' },
                ]
              : [];
          return {
            id: task.id,
            title: task.title,
            projectId: project.id,
            projectName: project.name,
            status: task.status,
            revision: answered.has(task.id) ? '2' : '1',
            options,
            text: options.length
              ? 'Is ' +
                task.title +
                ' ready for review?\n\n' +
                project.goal +
                '\n\nChoose Ready for review to hand it off, or Request a revision to send it back. This is a practice question.'
              : project.goal +
                '\n\n' +
                (answered.has(task.id)
                  ? 'Your practice response was recorded.'
                  : `Latest task status: ${task.status}`),
          };
        });
    },
    async answer({ id, revision, optionId }) {
      const item = (await this.list()).find((i) => i.id === id);
      if (item?.revision !== revision || !item.options.some((o) => o.id === optionId))
        throw Error('Question changed');
      answered.add(id);
    },
  };
}
