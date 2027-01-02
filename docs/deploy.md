# 部署自己的社区活动日历

[返回项目首页](../README.md) · [数据备份与恢复](data.md)

以下步骤适用于使用 systemd 和 Nginx 的 Linux 主机。示例采用独立子域名、一个日历实例（管理进程和日历子进程）和本机 SQLite。准备好指向服务器的域名及 HTTPS 证书。请先在本地验证，再开放访问。

## 1. 构建应用

在含有 `package.json` 的项目根目录使用 Node.js 24 和 npm 执行以下命令。

```sh
node -v
npm ci
npm run build
npm test
```

使用示例服务时，部署需要 `dist/`、`release/server.mjs`、`package.json` 和 `deploy/`。若在其他机器构建，把这四项上传到服务器的临时目录，保持目录结构，进入该目录执行后续命令。运行时无需上传 `node_modules` 或本地数据库。

```sh
sudo install -d -m 755 /opt/community-calendar/deploy
sudo install -m 644 deploy/updater.mjs deploy/run-calendar.mjs /opt/community-calendar/deploy/
sudo install -m 644 package.json /opt/community-calendar/
sudo install -m 644 release/server.mjs /opt/community-calendar/server.mjs
sudo cp -R dist /opt/community-calendar/
sudo install -d -m 700 /etc/community-calendar
sudo touch /etc/community-calendar/service.env
sudo chmod 600 /etc/community-calendar/service.env
command -v node
```

部署后应有 `/opt/community-calendar/server.mjs` 和 `/opt/community-calendar/dist/index.html`。不要把 `server.mjs` 放在 `dist/` 内。

## 2. 设置服务

示例服务会启用[系统更新](updates.md)。所有访客都可以确认安装官方签名的兼容版本，更新影响当前实例所有社区。保留自定义代码或需要限制升级权限时，请把示例 ExecStart 的 `deploy/run-calendar.mjs` 改为 `server.mjs`，保留普通模式。

检查 [calendar.service](../deploy/calendar.service) 中的 `ExecStart`。默认使用 `/usr/bin/node`，若路径不同，换成系统服务能访问的 Node 24 绝对路径。服务启用了 `ProtectHome`，不能直接用个人家目录中的 Node。

```sh
sudo install -m 644 deploy/calendar.service /etc/systemd/system/calendar.service
sudo systemctl daemon-reload
sudo systemctl enable --now calendar.service
sudo systemctl status calendar.service --no-pager
curl -fsS -H 'X-Real-IP: 127.0.0.1' http://127.0.0.1:3487/api/providers
```

首次启动未配置共享生图接口时，最后一条命令应返回空数组。若启动失败，查看 `sudo journalctl -u calendar.service -n 50 --no-pager`。

| 环境变量 | 如何设置 |
| --- | --- |
| `PORT` | 默认 3487，服务只监听本机。修改时同步调整 Nginx 两处代理地址和检查命令。 |
| `DATA_DIR` | 直接启动默认使用工作目录中的 `data/`。示例 systemd 服务使用 `/var/lib/community-calendar`，由 systemd 管理。 |
| `TRUST_NGINX` | 示例服务已设置为 1，仅适用于可信 HTTPS 代理。普通本地 HTTP 启动时不要设置。 |
| `CALENDAR_SECRET` | 仅共享接口需要。固定的 64 位十六进制密钥，须单独保管。 |

示例服务从 `/etc/community-calendar/service.env` 读取配置，每行一个 `变量名=值`。未使用共享接口时该文件可留空。修改环境文件后执行 `sudo systemctl restart calendar.service`。本地 `npm start` 不会自动加载此文件或项目中的 `.env`。

## 3. 接入域名

1. 在服务器复制 [Nginx 示例](../deploy/https.conf)，把所有 `calendar.example.org` 换成自己的域名，核对两处 Host 和证书、私钥路径。将配置放入 Nginx 实际加载的站点目录。已有同域名站点时先检查冲突。
2. 保留 `/api/transfer` 单独的 32 MiB 请求限制。代理必须覆盖客户端发送的 `X-Real-IP`，并将完整路径转发给 Node。浏览器使用的 HTTPS 域名应与代理传给 Node 的 Host 一致。
3. 运行 `sudo nginx -t`，通过后执行 `sudo systemctl reload nginx`。在浏览器访问自己的 HTTPS 首页，打开社区菜单，确认活动列表加载正常。在自己的测试社区试发活动并用另一台设备验证二维码。
4. 分享社区专属网址时，直接复制创建社区后浏览器中的地址。示例社区 `/demo` 会保留，可以另建真实社区，无需修改源码。

## 可选的跨域名双向同步

两边按上面的方式部署后，即可在网页的「数据管理 → 双向同步」配对，无需提前配置对方 IP、共享数据库、交换服务密钥或在浏览器手动填令牌。反向代理须保留 Authorization，勿缓存同步接口的响应。任何访客都能确认配对和变更范围，请先阅读[连接步骤和数据边界](sync.md)。

若需在受控网络中预置对端，另可在源码目录运行 `node scripts/pair.mjs <A站根网址> <B站根网址> all`，最后一项也可以是以英文逗号分隔的社区后缀。两份文件在 `data/sync-pair/` 中，分别交给对应站点，受限保存。不要在网页对同一对站点重复配对。给服务进程设置 `CALENDAR_SYNC_FILE` 指向本站可读的那一份 JSON 配置后重启。使用示例的 DynamicUser 时，可在 systemd 的服务覆盖配置中使用以下设置，由 systemd 读取仅 root 可读的文件。

```ini
[Service]
LoadCredential=sync.json:/etc/community-calendar/sync.json
Environment=CALENDAR_SYNC_FILE=%d/sync.json
```

预置连接按双方允许范围的交集交换数据，访客可在各站修改本站范围，超出配置上限的社区不会同步。预置连接需由部署者删除。文件只含站点间的专用凭据及设置，需单独备份，不能提交到仓库。

## 可选的 AI 接口

手动发布活动和生成模板海报都不需要 AI 接口。要启用 AI，准备支持对应 OpenAI 兼容请求的公网 HTTPS 接口，使用默认 443 端口和域名，不能直接使用 IP 地址。

- **个人使用**。在「API」选择「分析 API」或「生图 API」，点击「添加个人 API」。填写地址、实际可用的模型名和密钥。根地址或 `/v1` 会补全为 `/v1/chat/completions` 或 `/v1/images/generations`。模型可以用逗号或换行分隔。可以逐个测试，测试会消耗服务商额度。
- **社区共享**。首次启用时运行 `openssl rand -hex 32` 生成密钥，用 `sudoedit /etc/community-calendar/service.env` 写入一行 `CALENDAR_SECRET=生成的密钥`，重启服务后添加共享接口。请保存原密钥，更换或丢失后旧配置将无法解密。不要把密钥提交到 Git。
- **数据去向**。个人设置刷新后清空，请求会经部署站点的服务器转发。个人接口失败时会尝试共享接口。活动正文或配图所需的部分内容可能发送给其他服务商，请勿填写敏感信息。
- **开放权限**。访客可以使用、修改或删除共享接口。模型名称与共享者名称公开。请使用单独限额的 API 密钥，若不接受该权限模式，请勿添加共享接口。旧版 `IMAGE_API_URL`、`IMAGE_API_KEY`、`IMAGE_MODELS` 及对应的 `ANALYSIS_` 配置可能被自动导入，请检查服务环境。

## 更新站点

请先[备份数据库](data.md)和服务密钥。首次启用、网页确认更新、手动更新和故障恢复详见[系统更新指南](updates.md)。使用普通模式时，重新构建并替换程序文件后重启本站服务，保持数据目录不变。
