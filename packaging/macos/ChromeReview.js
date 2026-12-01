// SPDX-License-Identifier: Apache-2.0
// This script runs in the macOS automation process. It never evaluates code in a webpage.
function resource(address) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/([1-9]\d*)(?:[/?#]|$)/i.exec(
    address,
  );
  return match ? match.slice(1).join('/').toLowerCase() : null;
}

// biome-ignore lint/correctness/noUnusedVariables: macOS calls this JXA entry point by name.
function run(argv) {
  const [action, address, windowId, tabId] = argv;
  const target = resource(address);
  if (!target) throw Error('Unsupported resource');
  const chrome = Application('com.google.Chrome');
  if (action === 'check') {
    if (!chrome.running() || !chrome.frontmost() || !chrome.windows.length) return '';
    const win = chrome.windows[0];
    if (win.mode() !== 'normal') return '';
    const tab = win.activeTab();
    return String(win.id()) === windowId && String(tab.id()) === tabId && resource(tab.url()) === target
      ? JSON.stringify(win.bounds())
      : '';
  }
  if (action !== 'focus') throw Error('Unsupported action');
  if (!chrome.running()) chrome.launch();
  // Chrome's scripting dictionary has no profile identifier. Stay in the front
  // normal window rather than searching tabs across Chrome profiles.
  if (!chrome.windows.length) chrome.windows.push(chrome.Window({ mode: 'normal' }));
  const win = chrome.windows[0];
  if (win.mode() !== 'normal') throw Error('Select a regular Chrome window');
  const active = win.activeTab();
  if (resource(active.url()) !== target) {
    const tabs = win.tabs();
    const match = tabs.findIndex((tab) => resource(tab.url()) === target);
    if (match >= 0) win.activeTabIndex = match + 1;
    else {
      win.tabs.push(chrome.Tab({ url: address }));
      win.activeTabIndex = win.tabs.length;
    }
  }
  win.minimized = false;
  chrome.activate();
  return `${win.id()}:${win.activeTab().id()}`;
}
