chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("control.html");
  const found = (await chrome.tabs.query({})).find((t) => t.url === url);
  if (found) return chrome.windows.update(found.windowId, { focused: true });
  await chrome.windows.create({ url, type: "popup", width: 440, height: 670 });
});
