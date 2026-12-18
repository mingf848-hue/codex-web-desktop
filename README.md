# Codex Web Desktop

给个人服务器使用的 Codex 网页工作台。用手机或电脑管理对话、查看项目文件和 Git 变更、上传附件、连接应用。后端在容器中启动 Codex CLI，使用部署者自己的 Codex 登录。非 OpenAI 官方项目。

## 用 Docker Compose 部署

准备 Docker Engine、Compose v2 或更新版、Git 和 OpenSSL。在服务器上运行以下命令。

```sh
git clone https://github.com/mingf848-hue/codex-web-desktop.git
cd codex-web-desktop
umask 077
printf 'WEB_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
docker compose up -d --build --wait
docker compose ps
```

1. 从服务器上的 `.env` 私下读取网页密码并妥善保存。仅首次部署时生成，更新时保留原文件。
2. 在本机部署时，打开 [本地工作台](http://localhost:17684/)。远程服务器默认只绑定回环地址，可在自己的电脑运行 `ssh -N -L 17684:127.0.0.1:17684 user@server` 后打开同一链接。
3. 输入网页密码。全新工作区会提示登录 Codex。点击「登录其他账号」，前往 OpenAI 授权页完成设备验证。按账号和组织要求启用设备登录。请勿将一次性验证码交给他人。
4. 登录后，左下角头像菜单可切换账号、修改外观、设置新对话默认值和退出网页。选择「插件」搜索应用，点击「＋」前往官方连接页面。请在浏览器中使用与工作台一致的 ChatGPT 账号，授权后返回刷新。可用应用、授权和实际工具访问取决于账号及组织设置。
5. 项目放在容器内 `/home/node` 的一级子目录。可用 `docker compose exec web git clone https://github.com/owner/repo.git /home/node/repo` 克隆自己的项目，刷新后在设置中选择。使用 `docker compose exec web sh` 可查看容器工作区。

## 配置与数据

| 配置项 | 用途 |
| --- | --- |
| WEB_PASSWORD | 必填，至少 16 字节，建议使用随机密码 |
| WEB_PORT | 宿主机端口，默认 17684。调整后一起更新 WEB_ORIGIN |
| WEB_ORIGIN | 浏览器访问的完整源，默认 http://localhost:17684。不要加路径或结尾斜杠 |

如使用自己的域名，在 `.env` 增加 `WEB_ORIGIN=https://codex.example.org`，执行 `docker compose up -d`。将整个域名通过 HTTPS 反向代理到 `127.0.0.1:17684`，保留 Origin 请求头，关闭流式响应缓冲。可用以下 Caddy 配置替换示例域名。

```caddyfile
codex.example.org {
    reverse_proxy 127.0.0.1:17684 {
        flush_interval -1
    }
}
```

- 仅面向单个可信使用者。所有浏览器共享容器、对话、项目、工具权限和 Codex 账号。能进入工作台的人可以让 Codex 执行命令。建议使用 SSH 隧道或私有网络。不要挂载宿主机根目录、Docker 套接字或无关密钥。
- Compose 的 workspace 卷保存工作目录和 Codex 登录。备份时按敏感数据处理。普通更新保留卷，删除卷会丢失数据。附件保留 12 小时，单文件上限 512 MB，要求可用空间至少保留 3 GiB。
- 网页登录有效期 24 小时，服务重启后需重新输入网页密码。退出网页会使当前会话失效，保留服务器上的 Codex 登录。草稿、固定对话和外观偏好存放在当前浏览器，公用设备请使用独立浏览器配置或隐私窗口。
- CLI 镜像初始版本为 0.179.0。应用目录依赖实验性的 Codex app-server 接口。无可用目录时仍可查看已安装插件和技能。用量重置时间按迪拜时间显示。
- 此版本包含独立网页及登录服务。无需旧版网页终端、特定云主机或外部密码网关。没有打包任何预登录账号。

## 更新与检查

```sh
git pull --ff-only
docker compose up -d --build --wait
docker compose logs --tail 50 web
```

更新前先让正在运行的任务完成。首次构建需要连接 Debian 和 npm 软件源，使用时需要能连接 OpenAI。遇到 403，核对 WEB_ORIGIN 与浏览器地址栏的协议、域名和端口。密码错误过多时请等待一分钟再试。

使用 Node.js 22 测试。浏览器回归在模拟数据上运行，无需真实账号。

```sh
cd desktop
npm ci
npm test
export CHROMIUM_PATH=/usr/bin/chromium
node workspace-browser.mjs
node queue-test.mjs
```

## 许可

项目采用 [ISC 许可](LICENSE)。图标相关许可见 [LobeHub](desktop/lobehub-LICENSE) 和 [Lucide](desktop/lucide-LICENSE)。第三方软件和服务适用各自的许可及条款。项目不附带 OpenAI 服务额度。
