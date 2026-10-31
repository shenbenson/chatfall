// Settings live in the player's popup, so the toolbar icon opens that. Tabs with no content script reject.
chrome.action.onClicked.addListener((tab) => {
  const open = () => void chrome.tabs.create({ url: 'https://www.twitch.tv/' });
  if (tab.id === undefined) open();
  else chrome.tabs.sendMessage(tab.id, { type: 'open-settings' }).catch(open);
});
