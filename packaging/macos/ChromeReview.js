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
  if (action === 'prepare') {
    if (!chrome.running() || !chrome.windows.length) return '';
    const win = chrome.windows[0];
    if (win.mode() !== 'normal') return '';
    chrome.activate();
    return String(win.id());
  }
  if (action === 'check') {
    if (!chrome.running() || !chrome.frontmost() || !chrome.windows.length) return '';
    const win = chrome.windows[0];
    if (win.mode() !== 'normal') return '';
    const tab = win.activeTab();
    return String(win.id()) === windowId && String(tab.id()) === tabId && resource(tab.url()) === target
      ? JSON.stringify(win.bounds())
      : '';
  }
  if (['candidates', 'raise', 'select', 'restore', 'fallback'].includes(action)) {
    if (!chrome.running() || !chrome.windows.length) return '';
    const front = chrome.windows[0];
    if (front.mode() !== 'normal') return '';
    if (action === 'candidates') {
      if (front.tabs().some((tab) => resource(tab.url()) === target)) return '';
      return JSON.stringify({
        original: String(front.id()),
        matches: chrome
          .windows()
          .filter(
            (win) =>
              win.id() !== front.id() &&
              win.mode() === 'normal' &&
              win.tabs().some((tab) => resource(tab.url()) === target),
          )
          .map((win) => String(win.id())),
      });
    }
    if (!chrome.frontmost() || String(front.id()) !== windowId) return '';
    if (action === 'select') {
      const index = front.tabs().findIndex((tab) => resource(tab.url()) === target);
      if (index < 0) return '';
      front.activeTabIndex = index + 1;
      return `${front.id()}:${front.activeTab().id()}`;
    }
    if (action === 'raise' || action === 'restore') {
      const candidate = chrome.windows().find((win) => win.mode() === 'normal' && String(win.id()) === tabId);
      if (!candidate || (action === 'raise' && candidate.minimized())) return '';
      candidate.index = 1;
      return String(chrome.windows[0].id()) === tabId ? 'raised' : '';
    }
    // 'fallback' opens in the verified original normal window only.
  } else if (action !== 'focus') throw Error('Unsupported action');
  if (!chrome.running()) chrome.launch();
  // The native host separately verifies matching profiles before it uses select.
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
