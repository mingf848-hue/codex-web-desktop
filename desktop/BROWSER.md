# Codex 浏览器助手 1.0.2

用于单人自托管的 Codex Web。电脑仅需访问部署方的 HTTPS 服务器。反向代理须支持 /desktop/device 的 WebSocket 升级。仅在本机开发时使用 localhost 或 127.0.0.1 的 HTTP 服务。Codex 需要能够在服务所在容器运行 Node 命令并访问临时目录。

1. 取得项目源码，打开 chrome://extensions 或 edge://extensions，在组织允许的情况下开启开发者模式，选择“加载已解压的扩展程序”，选中 desktop/extension 目录。若使用单独的扩展包，选择解压后含 manifest.json 的目录。
2. 在网页版左下角账号菜单打开“浏览器设备”，填写设备名，生成一次性配对码。配对码三分钟有效。
3. 点击扩展图标，确认服务器地址、授权范围和公司数据处理要求，填入地址及配对码后连接。保持窗口打开。
4. 输入 @ 并按设备名搜索，选中后发出指令，例如“列出打开的标签页，切到测试页，截图并点击查询”。设备引用包含本次连接编号。重连后需重新选择。
5. 配对后自动执行所有支持的浏览器操作，包括点击、拖动、输入、按键、导航和关闭标签页。扩展不再逐次询问。连接前请关闭无关和敏感页面。控制窗口显示最近操作。窗口尺寸、滚动位置或页面加载状态变化时需重新截图。超时或断线后先核对结果再重试。
6. 关闭控制窗口、点击立即断开，或从网页设备面板断开。服务重启后需要重新配对。

## 授权范围与数据

扩展使用 tabs 枚举网页，debugger 临时附加到目标标签页以截图、检查可见控件并发送鼠标键盘事件，storage 只保存服务器地址。命令为固定白名单。扩展不提供远程脚本执行、Cookie 导出或系统桌面控制。浏览器内页、扩展商店、隐身窗口、服务器同源页面及受组织策略限制的页面不可用。

连接期间同一服务器账号下的任务可列出普通标签页、切换、滚动、获取可见控件和截图。请使用独立浏览器配置，只打开允许传给服务器和模型的内容。避免在敏感页面上连接。服务器临时截图每分钟清理超过十分钟的文件，正常断开时删除会话目录。对话或模型已接收的数据按相应服务的记录策略保留。仅连接可信的单用户服务器。

## 验证与打包

进入 desktop 后安装依赖。在有显示环境的 Linux 上设置 CHROMIUM_PATH 为支持加载未打包扩展的 Chromium 路径，运行 node device-test.mjs。打包可在 extension 目录运行以下命令。

```sh
zip -X ../codex-browser-1.0.2.zip manifest.json worker.js actions.mjs control.html control.js icon*.png ICON-LICENSE.txt
```

扩展为独立开发的非官方项目。Codex 图标来自 [LobeHub Icons](https://unpkg.com/@lobehub/icons-static-png@latest/light/codex-color.png)，许可见 extension/ICON-LICENSE.txt。
