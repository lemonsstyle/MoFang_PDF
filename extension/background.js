// 墨方 PDF — extension shell.
// The action opens the full-page local workbench in a new tab. No host permissions, no remote code.
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
});
