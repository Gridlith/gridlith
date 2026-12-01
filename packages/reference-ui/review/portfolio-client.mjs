// SPDX-License-Identifier: Apache-2.0
const el = (id) => document.getElementById(id);
const panel = el('row-manager');
const manage = new URLSearchParams(location.search).get('manageRows') === '1';
let initialized = false;
async function load() {
  const select = el('row-project'),
    status = el('row-status'),
    button = el('row-add');
  button.disabled = true;
  try {
    const response = await fetch('/rows');
    if (!response.ok) throw Error();
    const { projects, selected, threads, documents } = await response.json();
    el('row-doc').replaceChildren(new Option('None', ''), ...documents.map((url) => new Option(url, url)));
    select.replaceChildren(...projects.map((p) => new Option(p.name, p.id)));
    const first = projects.find((p) => !selected.includes(p.id));
    if (first) select.value = first.id;
    status.textContent =
      'Current rows: ' +
      [...projects.filter((p) => selected.includes(p.id)).map((p) => p.name), ...threads].join(', ');
    button.disabled = !projects.length;
  } catch {
    status.textContent = 'Could not load accessible projects. Check the Paperclip connection.';
  }
}
export function showRowManager(enabled) {
  panel.hidden = !enabled;
  if (!enabled || initialized) return;
  initialized = true;
  panel.ontoggle = () => {
    if (panel.open) void load();
  };
  if (manage) panel.open = true;
  el('row-add').onclick = async () => {
    const button = el('row-add');
    button.disabled = true;
    try {
      const r = await fetch('/rows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: el('row-project').value, docsUrl: el('row-doc').value.trim() }),
      });
      if (!r.ok) throw Error();
      el('row-doc').value = '';
      await load();
    } catch {
      el('row-status').textContent = 'Could not save the row. Check the project and Mica document URL.';
      button.disabled = false;
    }
  };
}
