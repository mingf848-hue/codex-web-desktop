# Codex Web 远程操控 1.0.19

结构查询示例 `{"action":"snapshot","tab":123,"structure":{"selector":"main","depth":2}}`。使用当前活动标签页的实际编号。省略 selector 默认 body，也可改用 x 和 y 视口 CSS 坐标。每段选择器须唯一匹配，使用 >>> 进入同源 iframe 或开放 Shadow DOM，例如 iframe >>> #host >>> button，返回最多 80 个可见布局节点及 12 层祖先、CSS 路径、XPath 和布局样式。depth 为 0 至 5。truncated 表示结果不完整，可改用子节点路径继续查询。结构查询不返回图片、正文、表单值或操作帧，坐标相对顶层视口，XPath 按所在文档或根分段并保留外层路径。跨域框架仅返回外壳，封闭影子树不可见。

用于单人自托管的 Codex Web。电脑仅需访问部署方的 HTTPS 服务器。反向代理须支持 /desktop/device 的 WebSocket 升级。仅在本机开发时使用 localhost 或 127.0.0.1 的 HTTP 服务。Codex 需要能够在服务所在容器运行 Node 命令并访问临时目录。

1. 登录网页版，点击左下角头像 → 浏览器设备 → 下载浏览器扩展，解压 ZIP。打开 chrome://extensions 或 edge://extensions，在组织允许的情况下开启开发者模式，选择“加载已解压的扩展程序”，选中含 manifest.json 的文件夹。使用源码时可直接选择 desktop/extension 目录。
2. 在网页版左下角账号菜单打开“浏览器设备”，填写设备名，生成一次性配对码。配对码三分钟有效。
3. 点击扩展图标，确认服务器地址、授权范围和公司数据处理要求，填入地址及配对码后连接。使用 Chrome 116 或更新版本的 Chromium 浏览器。配对后可以关闭扩展窗口，图标显示 ON 时仍在后台控制。
4. 输入 @ 并按设备名搜索，选中后发出指令，例如“列出打开的标签页，切到测试页，截图并点击查询”。设备引用包含本次连接编号。重连后需重新选择。
5. 配对后自动执行所有支持的浏览器操作，包括点击、拖动、输入、按键、导航和关闭标签页。扩展不再逐次询问。连接前请关闭无关和敏感页面。控制窗口显示最近操作。窗口尺寸、滚动位置或页面加载状态变化时需重新截图。超时或断线后先核对结果再重试。
6. 需要停止时，点开扩展选择“立即断开”，或在网页版设备面板断开。退出浏览器、重载扩展、网络断线或服务重启后，需要重新配对。

## 1.0.19 能力自检与定位

服务端、设备命令与扩展需要配套更新。部署后从头像 → 浏览器设备 → [下载扩展](/desktop/extension.zip) 获取该服务器提供的版本。控制面板显示实际安装版本和连接状态。重新配对后，先对选定设备发出只读查询。

```json
{"action":"snapshot","capabilities":true}
```

核对握手的 version、protocol（本版为 2）和 features。旧端未声明时返回 CAPABILITIES_UNKNOWN，仍可使用原有普通快照和操作。缺少声明的诊断和新动作会停止。若出现 UNSUPPORTED_RESPONSE，检查两端版本，诊断不会保存意外返回的截图。

每条示例独立执行。先用 tabs 确认授权活动页，替换 tab、origin 和定位路径。命令 JSON 最多 32000 UTF-8 字节。

```jsonl
{"action":"snapshot","tab":123,"element":{"origin":"https://example.org","fast":true,"levels":3,"ownership":true},"batch":[{"selector":"[role=\"dialog\"] button:nth-of-type(1)"},{"selector":"[data-row-key=\"0\"] svg[aria-label=\"eye-invisible\"]"}]}
{"action":"locate","tab":123,"origin":"https://example.org","op":"scrollIntoView","structure":{"selector":"main >>> button"}}
{"action":"locate","tab":123,"origin":"https://example.org","op":"wait","until":"hit","timeoutMs":4000,"structure":{"selector":"button svg"}}
{"action":"locate","tab":123,"origin":"https://example.org","op":"click","structure":{"selector":"button svg"}}
{"action":"locate","tab":123,"origin":"https://example.org","op":"input","text":"demo","structure":{"selector":"input[aria-label=\"搜索订单\"]"}}
```

- structure 可将 selector 换成 xpath，原样使用诊断返回的完整位置路径，如 `{"xpath":"/*[1]/*[2]/*[1]"}`。每段最多 96 层，整条最多 1024 字符、12 次 >>>。位置随重排改变，每条新命令重新定位。仅支持结构路径，禁止脚本、任意 XPath、表单值或属性探针。CSS 另支持 :nth-of-type、固定 role、短索引 data-row-key（0–999）与普通 aria-label 精确匹配（最多 64 字符，排除敏感词和连续六位数字）。
- element.levels 取 1–24，fast 默认返回 3 层并跳过原生和 React 检查，见 omitted。batch 接受 1–8 个只读目标。sampling 为 independent，各项采样时间不同，items 按输入顺序返回。completed 统计成功项，任一失败或截断时 incomplete 为真。查看每项 code 或 structure.truncated。
- selected、checked、expanded、busy 和 disabled 描述状态。scroll 提供偏移、内容尺寸和可视尺寸。point 为可用命中点，partialHit 表示另选可见点，cover 和 hitTarget 为遮挡与命中类别。listenerLevel 仅表示展示范围内观察到的点击监听层。虚拟列表仅检查已挂载节点。
- locate 仅接受唯一 CSS 或结构 XPath。内部最多核查 64 层，独立于展示层数。scrollIntoView 尝试就近滚动。wait 默认等待 visible，另支持 gone（消失或不可见）、enabled、hit、idle（祖先链未标记 aria-busy，不能证明网络或业务加载完成）。默认 4000 毫秒，可指定 100–15000 毫秒。等待只读，其他动作须逐条显式发出。
- click 复核来源、文档、挂载、行键、位置、命中与可见的 React 绑定。悬停前后检查命中后代到目标之间的原生 click、React onClick 和捕获监听。NESTED_CONTROL 时直接选中子控件。同源 iframe 和开放 Shadow 根须用 >>> 明确进入。未进入的开放根宿主及 iframe、frame、object、embed 外壳拒点。父按钮可处理装饰性 SVG。委托监听和最终检查后的异步变化无法完全识别。
- input 仅向可编辑普通文本、搜索框或 textarea 插入 1–1024 个字符，聚焦后再次排除敏感编辑器。inputEvent 表示观察到可信插入事件，不读取输入值。dispatched 和 verified:false 仅表明发出动作，需另查页面状态。超时、断线、ACTION_UNCERTAIN 或 INPUT_UNCONFIRMED 时先核实结果，不自动重放。
- NO_MATCH、MULTIPLE、NOT_VISIBLE、OCCLUDED、OUTSIDE、DISABLED、CROSS_ORIGIN、STALE、UNVERIFIED、TIMEOUT 分别表示无匹配、多匹配、不可见、遮挡、超出视口、禁用、跨域、目标已变化、证据不足、超时。

## 多路径网络观察

```json
{"action":"snapshot","tab":123,"diagnose":{"op":"start","origin":"https://example.org","durationMs":60000,"targets":[{"path":"/list","fields":{"query.page":"string"}},{"path":"/detail","fields":{"body.id":"number","response.data.id":"number"},"compare":"id"}]}}
```

沿用下文 read 和 stop。targets 支持 1–6 个不同精确路径，按原顺序分别返回 count、missing、completed、pending、failed、redirected、overflow、timedOut、incomplete 及 rows。每路径最多 10 行、24 个字段。单路径可继续使用原格式。durationMs 取 1000–90000，默认 30000。到期冻结并标记 expired，未完成行记为 timeout，同会话同文档可在随后 30 秒内回收摘要。主动 stop 返回摘要并结束观察，未完成行记为 incomplete。观察与回收期间普通空闲释放计时不会提前终止诊断。

重复查询参数和歧义 JSON 键对应字段为 unavailable。重复顶层键不提供可信 topLevelCount。可选 compare 仅支持 id 或 memberId，须同时声明 body 下该字段和 response.data 下同名字段。仅在同一条成功 JSON POST 与响应内直接比较 16–64 位无前导零的正十进制整数或数字字符串。row.integer.requestResponse 取 equal、different 或 unavailable。没有可信的请求与 React 行直接绑定，integer.react 固定为 unavailable，原因为 noDirectRowBinding。禁止将行号、时间邻近或相同类型当作相等证据。不会主动发请求或返回原始值。

## 通用元素只读诊断

先登录并从 [浏览器设备下载 ZIP](/desktop/extension.zip)，升级扩展、重新加载并配对。确认版本后再调用。旧版可能将新指令识别为普通快照。使用本版本的 device-command.mjs，缺少通用诊断结果时命令会报错。

使用 tabs 核对已授权的活动标签页编号和来源。以下示例任选其一，替换实际 tab 和 element.origin。structure 内仅放唯一 CSS 选择器、结构 XPath 或一组顶层视口 CSS 像素坐标。示例中的 ownership 可省略，默认关闭。

```json
{"action":"snapshot","tab":123,"element":{"origin":"https://example.org","ownership":true},"structure":{"selector":"main button > svg"}}
```

```json
{"action":"snapshot","tab":123,"element":{"origin":"https://example.org"},"structure":{"x":160,"y":250}}
```

CSS 沿用结构查询的受限语法，包括标签、类、ID、子代、后代、通配符与 :nth-child(n)。用 >>> 进入同源 iframe 和开放 Shadow DOM，例如 iframe >>> #host >>> button。选择器中不要填写个人标识。坐标查询命中最上层节点，检查被遮挡的目标应使用 CSS。多匹配、来源不符或目标无可见布局时报错。

- structure.levels[0] 是目标，其后是向上的容器或宿主，最多 24 层。truncated 表示父链未完整返回。每层提供固定类别 tag、role、位置型 selector 和可复用的分段 xpath，不返回原始类名、ID、URL、正文、表单内容或行键。自定义标签归为 other。没有可核实的结果时标为 unknown。
- rect 使用顶层视口坐标。hit 描述指定点或包围框中心。hit 表示目标或后代被命中，blocked 表示其他元素挡住或发生裁切，ignored 表示指针穿透，outside 表示点在视口外。旋转、复杂变换、原生弹出控件和动态布局可能影响定位。不会滚动、点击、输入或执行监听器。
- visible 表示布局可见，disabled 检查原生禁用、inert 和 aria-disabled。controlLevel 为最近的可操作候选层，结合原生控件、角色、焦点与点击监听器判断。它不保证点击有效。scrollLevels 列出当前有可滚动溢出的层，各层的 scrollX 和 scrollY 区分方向。
- nativeEvents 列出该层直接注册的常用点击、键鼠、指针、触摸、输入、滚动和拖放事件。react.handlers 列出固定白名单内的宿主函数名，包含捕获阶段。委托到文档或框架内部的事件不能完全还原。空数组只表示未观察到白名单内的监听器。
- react.hostRecord、currentRecord、alternateRecord 仅给出 record 的类型、missing 或 unknown。componentLevel 为向上查找的 React 层数，最多 64 层。只看自有数据属性，不调用访问器。React 私有结构随版本变化，其他框架仍可用 DOM 和原生事件检查。
- ownership 开启后，row 和 table 分别是最近的 tr、ARIA row 或带 data-row-key 的容器，以及 table、ARIA grid、treegrid 或 table 的层号。keyKind 只表示键类别。无表格的按钮、列表、链接、弹窗和普通容器也可单独检查。
- 不支持跨域框架内部、封闭影子树内部、浏览器原生界面或画布像素内的虚拟控件。不接受自定义字段和脚本。通用查询不返回截图或操作帧。原有普通结构、表格及网络诊断命令保持独立。

## 宿主绑定候选与 root 判定

无需新增权限或命令。登录后下载 [当前部署的扩展 ZIP](/desktop/extension.zip)，覆盖并重新加载扩展，重新配对后确认版本。用下列方式一次检查表格行，或单独检查任意可见单元格、图标、按钮等元素。替换示例来源和活动标签编号。

```json
{"action":"snapshot","tab":123,"origin":"https://example.org","table":true,"structure":{"selector":"main table"}}
```

```json
{"action":"snapshot","tab":123,"element":{"origin":"https://example.org"},"structure":{"selector":"main table > tbody > tr:nth-child(1) > td:nth-child(2)"}}
```

表格行查看 structure.rows[i].react。单元格和任意元素查看 structure.levels[0].react，其余层对应祖先。两种结果均可按以下顺序读取。

1. 先核对 hostStatus、fiberStatus。candidates.attached 表示宿主节点挂接的 Fiber，candidates.alternate 表示它的配对分支。缺失分支返回 null。两侧都不代表已确认的当前渲染。
2. stateNodeMatch 比较分支 stateNode 与所选 DOM 节点的引用。propsMatch 比较同一渲染器的 memoizedProps 与宿主 props 引用。null 表示证据不足。即使只有一侧两个标记均为真，也不能单独据此认定为当前分支。
3. 每侧独立沿自己的 return 检查最近的 memoizedProps 自有 record，跳过继承项。recordLevel 从 1 开始，最多 64 层，遇到下一个宿主、根或 portal 即停止。stop 取 record、boundary、accessor、end、cycle 或 depthLimit。recordType 是类型，record 为固定摘要。单元格不会越过 tr 借用行记录，需检查行时看对应祖先层。
4. id 和 memberId 的 type 区分字符串、number、bigint、对象等。numberKind 区分 safeInteger、unsafeInteger、fractional 和 nonFinite。对象 shape 只检查自有键是否齐全，ces 对应 c/e/s，des 对应 d/e/s，digits 对应 digits，其余对象为 other。形状不证明库类型、整数性或精度。候选不转换 ID，不比对行键，matchesKey 为 null。siteId、createdAt、isSensitive、isTop、isSpec、status 仅给出类型。不调用访问器或对象的字符串转换方法。
5. hostRootStatus 和 componentRootStatus 分别表示宿主与组件判定。两条路径均检查宿主和 portal 边界、同代非空渲染器后缀与实际子链。rootLevel 为根判定所针对的 Fiber 层级，0 表示宿主。rootStatus 为 resolved 时才有分支方向的确认结果，仍需检查相应的 current 或 currentRecord。candidates 与原有 current、alternate 分开读取。root 未决时保留候选，不填造已确认记录。

rootStatus 未决分类包括 noFiber、rendererMismatch、disconnected、rootUnavailable、rootMismatch、branchUnavailable、alternateMismatch、parentMismatch、childMissing、childAmbiguous、cycle 和 depthLimit。分别对应缺少 Fiber、渲染器不一致、父链中断、根指针不可用、根指针无法对应、缺少候选方向、配对指针异常、父链不一致、子链缺少成员、子链冲突或超限、循环及深度超限。unknown 或检查失败时查看保护状态，不要据此推断记录不存在。React 内部结构可能随版本变化。

## React 兼容性和诊断状态

沿用 element、table 命令。通用结果看 structure.levels[i].react，表格看 structure.rows[i].react。只返回固定类别，不返回 React 键后缀、实际事件函数、记录原文或业务值。

- hostKey 为 props（__reactProps$）或 eventHandlers（__reactEventHandlers$）。fiberKey 为 fiber（__reactFiber$）或 internalInstance（__reactInternalInstance$）。missing 表示该层没有对应键，multiple 表示有多套候选，unknown 表示未能判定。
- hostStatus、fiberStatus 区分 ok、missing、accessor、unavailable 和 ambiguous。只读自有数据属性，跳过访问器。多个候选或键后缀不一致时，不拼接不同渲染器的绑定。
- 通用结果另有 handlerStatus。ok 且 handlers 为 [] 表示该层没有观察到白名单内的函数，继续查看父层及 nativeEvents。accessor 表示有访问器被跳过，列表只含确认的函数。handlers 为 unknown 时看状态，不能推断页面没有事件。
- sideEffectBlocked 表示 V8 拒绝有潜在副作用的检查，evaluationFailed 表示执行未成功，inspectionFailed 表示节点或调试接口检查失败。不会关闭 throwOnSideEffect 重试。表格 host.hasRecord 为 false 时仍需检查 current 和 alternate，组件的 record 可以不在 tr 宿主属性上。
- 隔离回归使用 React 16.14.0 和 18.3.1 生产构建。运行 device-test.mjs 时分别将 REACT16_FIXTURE、REACT_FIXTURE 指向这两套 react 和 react-dom 所在的 node_modules。其他 React 版本或定制渲染器的内部结构可能不同。

## 表格结构只读诊断

登录后从 [下载远控扩展](/desktop/extension.zip) 获取当前部署的 ZIP。覆盖本机扩展目录、重新加载并重新配对，确认版本后再发命令。旧版本可能把请求当作普通 DOM 快照。使用当前仓库的 device-command.mjs，旧扩展没有返回表格结果时该命令会报错。

仅对获授权的活动标签页按需使用。先用 tabs 确认 tab 和 origin，再提供唯一匹配可见 table 或 tr 的选择器。table 和 origin 位于命令顶层，structure 里只放 selector。例子中的来源和编号须替换。

```json
{"action":"snapshot","tab":123,"origin":"https://example.org","table":true,"structure":{"selector":"main table"}}
```

需要单行定位时可使用下例。nth-child 按 DOM 顺序从 1 开始。支持原有的同源 iframe 和开放 Shadow DOM 分段选择器。不要在选择器中填业务标识。

```json
{"action":"snapshot","tab":123,"origin":"https://example.org","table":true,"structure":{"selector":"main table > tbody > tr:nth-child(1)"}}
```

结果在 structure 中。表格模式只返回固定类别、类型、布尔标记、层级和计数。无截图、操作帧、实际行键、属性原文、字段值、备注或函数源码。不能指定额外探测字段或执行脚本。不会点击、滚动、展开或调用事件处理器。

- parents 从近到远最多 10 层，parentsTruncated 标记父层截断。标签采用固定枚举。rows 的 section、children、cells 分别表示父容器、直接单元格标签和数量。rowCount 为本次采样行数，columnCount 为样本最大单元格数，不展开合并单元格。整表跳过表头、表尾和无可见布局的行，最多扫描 500 行、返回 40 行，每行列出前 64 个单元格标签。truncated 为真时仅代表样本。虚拟列表未挂载行、其他分页和被过滤行不参与。
- keyPresent 表示 data-row-key 存在。keyKind 分为 missing、shortDigits、longDigits（至少 16 位纯数字）及 other。missing 是缺键行数，duplicate 表示该行键在前面出现过，duplicates 表示样本中发现重复。sequence 用字符串逐行比较，zero 或 one 代表从 0 或 1 连续，neither 表示不符合，单行查询、未扫完或无样本时为 unknown。单行查询的 duplicates 为 null。
- rows[i].react.host 检查行的 React 宿主属性，current 和 alternate 检查最近 64 层中有 record 的组件及其另一分支。componentLevel 从行向上计数，sameRecord 比较对象引用，idsMatch 比较双方可核验的 id 和 memberId。null 表示缺少分支或无法确定，不能当作相等。alternate 可能是旧渲染或待提交渲染。React 私有结构可能随版本变化，已在 React 16.14.0 和 18.3.1 复测。
- 每个可用分支返回 hasRecord。id 和 memberId 仅返回 type、numberKind、matchesKey。安全整数、字符串和 bigint 可按字符串精确比较，非安全整数不做相等推断。固定字段 siteId、createdAt、isSensitive、isTop、isSpec、status 仅返回类型。仅检查自有数据属性，访问器不执行，按 missing 处理。
- eye 只识别固定的常见眼睛图标标记。levels[0] 是首个可见图标，向上到 tr 最多 10 层。nativeClick 表示该层存在原生 click 监听器，reactClick 表示该层 React 宿主有 onClick 函数。多个独立图标或检查不完整时 eye.truncated 为真。委托到行外的监听器不在范围内，监听器存在不证明其实际业务行为。

## 自动核对接口字段

读取业务代码中的接口路径和校验条件。只对获授权的页面诊断，示例路径和字段均为虚构。通过已有设备命令发送以下 JSON，替换实际标签页编号、来源和精确路径。旧扩展可能返回普通快照，缺少 id 时停止并提示升级。

```json
{"action":"snapshot","tab":123,"diagnose":{"op":"start","origin":"https://example.org","path":"/example","fields":{"query.kind":"string","body.item":"number","response.data.ok":"boolean"}}}
```

拿到 id 后重新获取控件快照并执行既有页面操作。每次诊断命令使旧操作帧失效。将下面两条命令中的 ID 替换为返回的 id。在观察与回收期限内读取，等待预期请求完成后停止，不要因未观察到请求而重复提交。

```json
{"action":"snapshot","tab":123,"diagnose":{"op":"read","id":"ID"}}
{"action":"snapshot","tab":123,"diagnose":{"op":"stop","id":"ID"}}
```

只观察当前活动标签页主文档的同源 Fetch 和 XHR。路径精确匹配，查询串不参与路径匹配。仅在原活动标签、同一来源、顶层文档和 loader 不变时，允许 history.pushState 和 history.replaceState 切换 SPA 路由。切换标签后再切回、刷新、替换文档、真实导航、跨站、普通锚点跳转、断开或回收期结束后均须重新 start。路由变化和 read 不续期。每路径最多 10 次匹配、24 个预期字段。query 为字符串，body 和 response 支持 JSON，数组元素用数字下标。仅比较指定路径的类型，不返回请求头、原文或字段值。支持 string、number、boolean、object、array、null。

count 为已观察到的请求数，pending 为尚未完成的数量。按行核验 method、status、ms 和 fields。missing 表示解析成功但找不到字段，unavailable 代表无法核验（例如非 JSON 或超过 65536 字符）。无匹配、未完成、重定向、失败、overflow 或无法核验时均不可判定通过。类型匹配本身无法判断字段值是否相等。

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

1.0.6 在同一标签页连续操作时复用调试连接，首次附加时检测视口尺寸是否稳定。切到其他操作目标、断开或无网络观察任务且空闲约 30 秒后释放。调试提示在连接期间可能保持显示。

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
zip -X ../Codex-Web-Remote-1.0.19.zip manifest.json worker.js actions.mjs schema.mjs control.html control.js icon*.png ICON-LICENSE.txt
```

扩展为独立开发的非官方项目。Codex 图标来自 [LobeHub Icons](https://unpkg.com/@lobehub/icons-static-png@latest/light/codex-color.png)，许可见 extension/ICON-LICENSE.txt。
