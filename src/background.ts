// Content scripts can't open the options page themselves, so the worker does it for them.
chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type === 'open-options') void chrome.runtime.openOptionsPage();
});
