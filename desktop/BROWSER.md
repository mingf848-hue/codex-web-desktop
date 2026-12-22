# Codex Web 远程操控 1.0.11

结构查询示例 `{"action":"snapshot","tab":123,"structure":{"selector":"main","depth":2}}`。使用当前活动标签页的实际编号。省略 selector 默认 body，也可改用 x 和 y 视口 CSS 坐标。每段选择器须唯一匹配，使用 >>> 进入同源 iframe 或开放 Shadow DOM，例如 iframe >>> #host >>> button，返回最多 80 个可见布局节点及 12 层祖先、CSS 路径、XPath 和布局样式。depth 为 0 至 5。truncated 表示结果不完整，可改用子节点路径继续查询。结构查询不返回图片、正文、表单值或操作帧，坐标相对顶层视口，XPath 相对所在文档或根。跨域框架仅返回外壳，封闭影子树不可见。

用于单人自托管的 Codex Web。电脑仅需访问部署方的 HTTPS 服务器。反向代理须支持 /desktop/device 的 WebSocket 升级。仅在本机开发时使用 localhost 或 127.0.0.1 的 HTTP 服务。Codex 需要能够在服务所在容器运行 Node 命令并访问临时目录。

1. 登录网页版，点击左下角头像 → 浏览器设备 → 下载浏览器扩展，解压 ZIP。打开 chrome://extensions 或 edge://extensions，在组织允许的情况下开启开发者模式，选择“加载已解压的扩展程序”，选中含 manifest.json 的文件夹。使用源码时可直接选择 desktop/extension 目录。
2. 在网页版左下角账号菜单打开“浏览器设备”，填写设备名，生成一次性配对码。配对码三分钟有效。
3. 点击扩展图标，确认服务器地址、授权范围和公司数据处理要求，填入地址及配对码后连接。使用 Chrome 116 或更新版本的 Chromium 浏览器。配对后可以关闭扩展窗口，图标显示 ON 时仍在后台控制。
4. 输入 @ 并按设备名搜索，选中后发出指令，例如“列出打开的标签页，切到测试页，截图并点击查询”。设备引用包含本次连接编号。重连后需重新选择。
5. 配对后自动执行所有支持的浏览器操作，包括点击、拖动、输入、按键、导航和关闭标签页。扩展不再逐次询问。连接前请关闭无关和敏感页面。控制窗口显示最近操作。窗口尺寸、滚动位置或页面加载状态变化时需重新截图。超时或断线后先核对结果再重试。
6. 需要停止时，点开扩展选择“立即断开”，或在网页版设备面板断开。退出浏览器、重载扩展、网络断线或服务重启后，需要重新配对。

## 自动核对接口字段

读取业务代码中的接口路径和校验条件。只对获授权的页面诊断，示例路径和字段均为虚构。通过已有设备命令发送以下 JSON，替换实际标签页编号、来源和精确路径。旧扩展可能返回普通快照，缺少 id 时停止并提示升级。

```json
{"action":"snapshot","tab":123,"diagnose":{"op":"start","origin":"https://example.org","path":"/example","fields":{"query.kind":"string","body.item":"number","response.data.ok":"boolean"}}}
```

拿到 id 后重新获取控件快照并执行既有页面操作。每次诊断命令使旧操作帧失效。将下面两条命令中的 ID 替换为返回的 id。在 30 秒内读取，等待预期请求完成后停止，不要因未观察到请求而重复提交。

```json
{"action":"snapshot","tab":123,"diagnose":{"op":"read","id":"ID"}}
{"action":"snapshot","tab":123,"diagnose":{"op":"stop","id":"ID"}}
```

只观察当前活动标签页主文档的同源 Fetch 和 XHR。路径精确匹配，查询串不参与路径匹配。仅在原活动标签、同一来源、顶层文档和 loader 不变时，允许 history.pushState 和 history.replaceState 切换 SPA 路由。切换标签后再切回、刷新、替换文档、真实导航、跨站、普通锚点跳转、断开或超时均须重新 start。路由变化和 read 不续期。最多 10 次匹配、24 个预期字段。query 为字符串，body 和 response 支持 JSON，数组元素用数字下标。仅比较指定路径的类型，不返回请求头、原文或字段值。支持 string、number、boolean、object、array、null。

count 为已观察到的请求数，pending 为尚未完成的数量。按行核验 method、status、ms 和 fields。missing 表示解析成功但找不到字段，unavailable 代表无法核验（例如非 JSON 或超过 65536 字符）。无匹配、未完成、重定向、失败、overflow 或无法核验时均不可判定通过。无法据此判断字段值是否相等。

列表进入详情的推荐顺序为 start → light 快照 → 点击详情 → read → stop。可以在返回的 id 下轮询，直到 pending 为 0 且目标请求完成。若详情实际打开新标签页，原诊断无法跨页延续。

- 每行 body.format 和 response.format 标识 json、nonJson 或 unavailable。未附带请求体时 body.format 为 empty。只在声明 response 字段且响应 MIME 为 JSON 时解析响应体。nonJson 也可能表示响应 MIME 非 JSON。仅解析成功的 JSON 对象提供 topLevelCount，统计顶层键数量，数组和标量不提供该项。
- occurrence 从 1 开始，对同一方法和精确路径按发起顺序计数。即使查询参数或正文不同也会累计，不能据此判定报文相同。count 最多为 10，超出时 overflow 为 true。
- 数字字段仍以 number 匹配类型。numberKind 区分 safeInteger、unsafeInteger、decimal、exponent、outOfRange 和 unknown。采用原始 JSON 数字记法分类，旧浏览器未提供原始数字标记时为 unknown。unsafeInteger 不能当作精确整数，decimal 和 exponent 也不承诺数值精度。match 只表示类型是否符合预期。

### URL 比对与无名称结果

start、read 和 stop 的命令格式不变。每条 rows 记录新增固定的 urlShape 对象，直接比较 CDP Network.requestWillBeSent 的 request.url 和配置的 origin + path。片段单独判断，不影响以下前两项。

- exact 为 true 表示网络 URL 字符串与 origin + path 完全相同。
- emptyQueryOnly 为 true 表示网络 URL 只多了末尾的空问号。此时 exact 为 false，即使 paramCount 为 0。
- hasNonEmptyQuery 表示问号后有字符。paramCount 按 URLSearchParams 计数，重名参数重复计入，单独的分隔符不计入。
- fragment 取自 CDP 的 request.urlFragment。empty 表示只看到了井号，nonEmpty 表示井号后有内容，unobserved 表示 CDP 没有提供可判断的片段。unobserved 不能证明页面原始 href 没有片段。网络 URL 完全匹配也不能证明页面 href 完全匹配。

**兼容性变化**　row.fields 改为数组，按 start 中 Object.keys(fields) 的顺序读取，索引从 0 开始。调用方保留自己的顺序表，未产生结果的位置为 null。例如上面的三个字段依次对应 row.fields[0]、row.fields[1] 和 row.fields[2]。结果不包含 URL、参数名、片段内容、业务字段名或字段值。诊断不接受脚本，不修改页面。

## 连续操作

1.0.6 在同一标签页连续操作时复用调试连接，首次附加时检测视口尺寸是否稳定。切到其他操作目标、断开或空闲约 30 秒后释放。调试提示在连接期间可能保持显示。

对普通网页优先使用 `{"action":"snapshot","tab":123,"light":true}`。返回可见控件、坐标和 frame，不传图片。需要识别画布或核对布局时省略 light 获取截图。

对带有 editable 标记的输入框，可以使用 `{"action":"click","tab":123,"frame":"fast-…","x":320,"y":200,"input":"今日科技新闻","enter":true}`。从最新的控件列表取坐标和 frame。默认只点击并插入文字，明确需要回车时才加 enter。页面替换了输入框或焦点发生变化时停止后续操作。若文字已插入，先核对页面再继续。

### 同站连续操作

升级服务端和扩展后，重新配对并在对话中选择设备。旧版扩展仍支持原有单步命令。对步骤明确的普通浏览任务，可以用一次 flow 指令在浏览器内执行 1 至 6 步。例如在活动标签页内提交搜索、等“新闻”出现后点击，再等“最新”出现。

```json
{
  "action": "flow",
  "tab": 123,
  "origin": "https://example.org",
  "steps": [
    {"action":"input","label":"搜索","text":"科技","enter":true},
    {"action":"click","label":"新闻"},
    {"action":"wait","label":"最新"}
  ]
}
```

新开页面时用 url 替换 tab 和 origin。每一步按可见控件名称精确匹配。控件重复、超时、目标被替换、切换到其他标签页或跳到其他来源时停止，返回已完成步数。最后一步用 wait 可以直接取得更新后的控件。执行结果不确定时先检查页面，避免重复提交。付款、发送消息等敏感操作请留给用户单独确认。

## 授权范围与数据

扩展使用 tabs 枚举网页，debugger 临时附加到目标标签页以截图、检查可见控件并发送鼠标键盘事件，storage 只保存服务器地址。命令为固定白名单。扩展不提供远程脚本执行、Cookie 导出或系统桌面控制。浏览器内页、扩展商店、隐身窗口、服务器同源页面及受组织策略限制的页面不可用。

连接期间同一服务器账号下的任务可列出普通标签页、切换、滚动、获取可见控件和截图。请使用独立浏览器配置，只打开允许传给服务器和模型的内容。避免在敏感页面上连接。服务器临时截图每分钟清理超过十分钟的文件，正常断开时删除会话目录。对话或模型已接收的数据按相应服务的记录策略保留。仅连接可信的单用户服务器。

## 验证与打包

进入 desktop 后安装依赖。在有显示环境的 Linux 上设置 CHROMIUM_PATH 为支持加载未打包扩展的 Chromium 路径，运行 node device-test.mjs。打包可在 extension 目录运行以下命令。

```sh
zip -X ../Codex-Web-Remote-1.0.11.zip manifest.json worker.js actions.mjs control.html control.js icon*.png ICON-LICENSE.txt
```

扩展为独立开发的非官方项目。Codex 图标来自 [LobeHub Icons](https://unpkg.com/@lobehub/icons-static-png@latest/light/codex-color.png)，许可见 extension/ICON-LICENSE.txt。
