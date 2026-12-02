// SPDX-License-Identifier: Apache-2.0
// This script runs in the macOS automation process. It never evaluates code in a webpage.
function resource(address) {
  const chat =
    /^https:\/\/chatgpt\.com\/c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:[?#].*)?$/.exec(address);
  if (chat) return `chat:${chat[1]}`;
  const claude =
    /^https:\/\/claude\.ai\/(chat\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|cowork\/cse_[a-zA-Z0-9]+)\/?(?:[?#].*)?$/.exec(
      address,
    );
  if (claude) return `claude:${claude[1]}`;
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/([1-9]\d*)(?:[/?#]|$)/i.exec(
    address,
  );
  if (match) return `github:${match.slice(1).join('/').toLowerCase()}`;
  // Native accepts Paperclip targets only from its running project's configured origin.
  // Keep path casing and scope; other pages on that server are independent destinations.
  const issue =
    /^(https?:)\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d+))?(\/[a-z0-9][a-z0-9_-]{0,127}\/issues\/[a-z0-9][a-z0-9_-]{0,127})\/?(?:[?#].*)?$/i.exec(
      address,
    );
  if (!issue) return null;
  const scheme = issue[1].toLowerCase(),
    host = issue[2].toLowerCase();
  if (scheme === 'http:' && host !== '127.0.0.1' && host !== '[::1]') return null;
  const port = issue[3] && issue[3] !== (scheme === 'https:' ? '443' : '80') ? `:${issue[3]}` : '';
  return `${scheme}//${host}${port}${issue[4]}`;
}

function uniqueMatch(chrome, target) {
  let match;
  for (const win of chrome.windows()) {
    if (win.mode() !== 'normal') continue;
    for (const tab of win.tabs()) {
      if (resource(tab.url()) !== target) continue;
      if (match) return null;
      match = { window: String(win.id()), tab: String(tab.id()) };
    }
  }
  return match;
}

function closeTab(chrome, win, id, target) {
  // Bind the mutation itself to both the stable tab ID and the exact URL last read.
  // An index or activeTab reference could retarget after a concurrent move/navigation.
  const tabs = chrome.windows.byId(win.id()).tabs;
  const address = tabs.byId(id).url();
  if (resource(address) !== target) return '';
  tabs.whose({ id, url: address })[0].close();
  // Chrome can leave the tab open while a page asks the operator about unsaved work.
  if (chrome.running() && chrome.windows().some((w) => w.tabs().some((t) => String(t.id()) === id)))
    return 'pending';
  return 'closed';
}

// biome-ignore lint/correctness/noUnusedVariables: macOS calls this JXA entry point by name.
function run(argv) {
  const [action, address, windowId, tabId] = argv;
  const target = resource(address);
  if (!target) throw Error('Unsupported resource');
  const chrome = Application('com.google.Chrome');
  if (action === 'closeKnown' || action === 'closeProbe' || action === 'closeUnique') {
    if (!chrome.running() || !chrome.windows.length) return '';
    if (action === 'closeKnown') {
      for (const win of chrome.windows()) {
        if (win.mode() === 'normal' && win.tabs().some((tab) => String(tab.id()) === tabId))
          return closeTab(chrome, win, tabId, target);
      }
      return '';
    }
    const original = chrome.windows[0];
    if (original.mode() !== 'normal') return '';
    const match = uniqueMatch(chrome, target);
    if (!match) return '';
    if (action === 'closeProbe') return JSON.stringify({ original: String(original.id()), ...match });
    if (String(original.id()) !== windowId || match.tab !== tabId || match.window !== argv[4]) return '';
    return closeTab(chrome, chrome.windows.byId(match.window), tabId, target);
  }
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
