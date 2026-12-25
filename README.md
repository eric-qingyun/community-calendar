# 社区活动日历

面向社区的自托管活动网站。成员无需登录，就能查看日程、发布活动、报名和分享资料。手机默认打开日历的日视图，电脑默认打开月视图。

## 快速开始

准备 Node.js 24 和 npm。项目使用 Node.js 内置 SQLite，单机启动无需额外安装数据库，也无需 AI 密钥。

```sh
git clone https://github.com/eric-qingyun/community-calendar.git
cd community-calendar
npm ci
npm run build
npm start
```

打开 http://127.0.0.1:3487/ 查看全部社区，或访问 http://127.0.0.1:3487/demo 查看示例社区。运行 `npm test` 可执行自带测试。修改前端后请重新构建。

## 建立自己的社区

1. 点击顶部社区菜单里的「添加社区」，填写名称和未占用的网址后缀，例如 `book-club`。创建后可分享 `https://calendar.example.org/book-club`，请换成自己的域名。
2. 点击「添加活动」。选择手动填写，或配置分析接口后粘贴群接龙，检查表单和公开名单再发布。
3. 成员可以切换月、周、日、信息流和排行榜，按标签找活动。网页报名使用浏览器 Cookie 识别，清除 Cookie 或换设备会失去原报名身份。
4. 在活动页同步最新接龙、生成带二维码的海报，或分享录音和讲义链接。活动结束后可以评分。日历也支持导出分享图。

如需替换初始示例社区，请在首次启动前同步修改 server.mjs 的初始社区、src/main.jsx 的默认值和测试用例。修改初始值不会迁移已有数据。

## 部署与数据

| 环境变量 | 用途 |
| --- | --- |
| PORT | 默认 3487，服务监听 127.0.0.1 |
| DATA_DIR | 默认 ./data，保存 SQLite 数据库及活动数据，需可写并持久化 |
| CALENDAR_SECRET | 共享接口加密密钥，使用 openssl rand -hex 32 生成一次，独立备份，勿提交 |
| TRUST_NGINX | 仅在可信 HTTPS 反向代理后设置为 1，本地 HTTP 调试请取消设置 |

Linux 部署可参考 [systemd 服务](deploy/calendar.service) 和 [Nginx 示例](deploy/https.conf)。将构建出的 release/server.mjs 复制到 /opt/community-calendar/server.mjs，前端 dist 目录放在同一级。确认 Node 路径，创建仅管理员可读取的 /etc/community-calendar/service.env，根据需要写入 CALENDAR_SECRET。将服务文件安装到 /etc/systemd/system/calendar.service，执行 systemctl daemon-reload 和 systemctl enable --now calendar。替换 Nginx 示例中的域名和证书路径，配置 DNS 和 HTTPS，检查 nginx -t 后重载。代理须覆盖客户端传入的 IP 请求头。备份时停服复制整个数据目录，或使用 SQLite 在线备份。

## 公开上线前

- 默认采用开放协作模式。访客可修改、删除活动和管理共享接口。社区网址只筛选活动，不提供访问隔离。需要审核或私有社区时，请先增加权限控制。
- 名单、评论和资料链接公开可见。请征得参与者同意，删除联系方式及敏感内容。网页报名和接龙名单分别管理。
- 模板海报无需 AI。个人接口刷新后清除。个人调用失败时可能自动转到共享接口，活动内容可能发送给第三方。共享接口会消耗提供者额度，请使用单独限额的密钥。未启用共享时不要注入已有的 IMAGE_API_* 或 ANALYSIS_API_* 配置，以免被导入。
- 时间按北京时间计算。公开部署前请评估防滥用、备份及数据保留需求。

## Fork 与整合

可以在 GitHub 点击 Fork 保存到自己的账号，也可通过 Code → Download ZIP 下载源码。整合到已有代码库时，可将整个项目放入独立子目录，保留自己的 package.json 和锁文件，单独构建运行。前端使用根路径和 /api，建议通过独立子域名接入。若挂在子路径，还需调整静态资源、路由、API 和二维码链接。

## 许可证

[ISC](LICENSE)。允许复制、修改、分发及商业使用，请保留版权和许可声明。

## 数据管理和跨站迁移

任何访客都能打开顶部「数据管理」（手机为数据库图标），无需密码。可按社区或全站、日期范围导出。Excel 用于统计，迁移请选 ZIP。完整迁移需勾选名单和配图。ZIP 是明文文件，含公开活动、资料链接、评分、评论以及选中的名单和缓存配图。既有海报需在新站重新生成，以更新二维码。未迁移 API 配置、浏览器身份和已删除记录。原浏览器不能认领导入的报名、评分和评论，可通过编辑活动移除报名。

目标站选择原始 ZIP，检查预览，再确认导入。仅新增，已有 ID 或同社区同日同开始时间同名活动会跳过。社区名称与网址不匹配时整批拒绝。单批建议小于 30 MiB，最多 500 社区、5000 活动、50000 条参与及互动记录，超出时按社区和日期拆分。反向代理应仅对 /api/transfer 放宽到 32 MiB，见 deploy/https.conf。开放导入允许访客提交自填的历史评价和名单，请按社区需要配置网关限流或访问控制。

## 服务器本地自动备份（可选）

适用于 Linux、Python 3 和 systemd。将 deploy/backup.py 放入 /opt/community-calendar/deploy/，使用与示例服务相同的数据路径。自定义路径请在备份服务设置 DATA_DIR 和 BACKUP_DIR。在项目根目录执行以下命令。

```sh
sudo install -m644 deploy/community-calendar-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start community-calendar-backup.service
sudo systemctl enable --now community-calendar-backup.timer
sudo systemctl list-timers community-calendar-backup.timer
```

北京时间每天 03:15 在线备份 SQLite 并执行完整性检查。/var/backups/community-calendar 下按日、周、月分别保留最近 30、12、12 个周期的最后一份成功快照。快照仅 root 可读，未额外加密，包含服务端数据，禁止放入网站目录或 Git。单独安全保存服务密钥。恢复时先停站并保留当前整个数据目录，用核验过的快照替换 events.db，移开旧 WAL 和 SHM 文件，恢复目录和文件原有属主及权限，使用原密钥重启并检查。单机备份无法应对整机丢失。
