// SPDX-License-Identifier: Apache-2.0
import { snapshot } from '../fixture.mjs';

// The first lit pad provides a repeatable scroll check for the physical display.
const scrollQuestion = {
  id: 'walkthrough-review',
  priority: 'regular',
  title: 'Choose a hardware test path',
  text: 'Which path should the operator take when checking the Session matrix?',
  options: [
    { id: 'quick', label: 'Check the first bank of pads.' },
    {
      id: 'walkthrough',
      label: [
        'Walk through the full handoff. Start with the first bank of pads and select the task that needs a decision.',
        'Read the latest question on the display. Turn the rightmost encoder above the display slowly to follow this answer line by line.',
        'Compare the available choices and return to this one. When you switch answers, check that the first line shows the same task and question again.',
        'Open the supporting document on the Mac and check the proposed change against the project brief. Then return to the controller and find the item again.',
        'Before handing the work over, read the selected answer to the end. Confirm only when it says what you intend to record.',
        'End of walkthrough.',
      ].join(' '),
    },
  ],
};
export function createDemo() {
  const entities = snapshot().entities;
  const answered = new Set();
  return {
    async list() {
      const tasks = entities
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
            blocking: entities.some(
              (e) => e.type === 'attention' && e.taskId === task.id && e.blocking && !e.resolved,
            ),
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
      const examples = [
        scrollQuestion,
        {
          id: 'render-queue',
          title: 'Choose the render format',
          text: 'The render agent is waiting for the output format before it can start the mix export. Which format should it use?',
          priority: 'high',
          blocking: true,
          options: [
            { id: 'wav', label: 'Export the mix as WAV.' },
            { id: 'flac', label: 'Export the mix as FLAC.' },
          ],
        },
      ];
      const firstProject = tasks[0];
      tasks.unshift(
        ...examples
          .filter((item) => !answered.has(item.id))
          .map((item) => ({
            ...item,
            projectId: firstProject.projectId,
            projectName: firstProject.projectName,
            status: 'review',
            revision: '1',
          })),
      );
      return tasks;
    },
    async answer({ id, revision, optionId }) {
      const item = (await this.list()).find((i) => i.id === id);
      if (item?.revision !== revision || !item.options.some((o) => o.id === optionId))
        throw Error('Question changed');
      answered.add(id);
    },
  };
}
