const $ = (s) => document.getElementById(s);
$("version").textContent = "v" + chrome.runtime.getManifest().version;
let port;
chrome.storage.local.get("site").then(({ site }) => {
  if (!$("site").value) $("site").value = site || "";
});
// An idle worker may sleep while the unpaired form is open.
function channel() {
  if (port) return port;
  port = chrome.runtime.connect({ name: "control" });
  port.onMessage.addListener(({ connected, message, last }) => {
    $("connection").textContent =
      connected && message.startsWith("●")
        ? "已连接"
        : connected
          ? "连接中"
          : "未连接";
    $("status").textContent = message;
    $("last").textContent = last;
    $("form").hidden = connected;
    $("online").hidden = !connected;
  });
  port.onDisconnect.addListener(() => {
    port = null;
    $("connection").textContent = "未连接";
    $("status").textContent = "未连接";
    $("last").textContent = "";
    $("form").hidden = false;
    $("online").hidden = true;
  });
  return port;
}
channel();
$("stop").onclick = () => channel().postMessage({ action: "stop" });
$("form").onsubmit = (e) => {
  e.preventDefault();
  channel().postMessage({
    action: "pair",
    site: $("site").value,
    code: $("code").value.trim(),
  });
  $("code").value = "";
};
