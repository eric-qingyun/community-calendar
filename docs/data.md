# 导出、迁移和备份

[返回项目首页](../README.md) · [部署指南](deploy.md)

| 目的 | 选择 | 可以保留什么 |
| --- | --- | --- |
| 两个站点持续共用活动 | [双向同步](sync.md) | 活动、名单、资料链接、评分和评论，包含更新和删除。仍需独立备份 |
| 汇总活动、做统计 | 导出 Excel | 每场活动一行，包含时间、地点、标签、评分数和评论数等，可选参与人 |
| 从一个站点迁到另一个站点 | 导出 ZIP | 活动详情、资料链接、评分、评论，可选名单、网页报名和缓存配图 |
| 服务器故障后恢复本站 | SQLite 快照 | 备份时整个数据库，包括站内关联记录、站点连接凭据和加密的共享接口配置。密钥需另存 |

## 从公共站点迁到自己的站点

1. 在原站点顶部打开「数据管理」（手机上是数据库图标），选择「导出数据」。在社区页面打开时默认选择当前社区。只迁移自己的社区时，请核对社区名称，避免误选「全部社区」。
2. 选择「全部时间」或自定义日期。需要报名记录时勾选「参与人名单与网页报名」，需要配图时勾选对应选项。点击 **「导出 ZIP」**，保留原文件。
3. 打开自己的新站点，进入「数据管理」→「导入数据」，选择刚导出的 ZIP。无需事先创建同名社区。检查新增社区、活动数量及重复、冲突数量，确认后点击「确认导入」。
4. 刷新页面，检查社区、活动详情及名单。用新网站的域名重新生成海报，原图上的二维码仍指向旧站。资料只迁移链接，请自行确认外部文件的访问权限。

**别选错文件**：GitHub 下载的源码 ZIP 用来安装网站，日历导出的 ZIP 才能导入活动。Excel 用于查看和统计，默认含平均评分和评分数，未评分时均分留空。ZIP 包含每次打分以及平均分，导入时以原始打分为准。需要在网页或小程序里展示最新活动时，可以直接[订阅活动数据](feed.md)。

## 导入规则与限制

- 仅新增。目标站已存在相同编号，或同社区、同日期、同起止时间、同地点且同名的活动时，导入会跳过该条。预览中可以展开冲突清单。原包内部不同编号的历史重名活动会分别保留。重复导入不会覆盖原活动，也不会为已导入的活动补充名单。社区名称和网址与现有记录冲突时，整批导入会取消。
- 新版 ZIP 保留活动来源、备用链接编号、恢复时间和已撤回互动的标记。标记不含已删除的正文或昵称，勾选名单后才导出网页报名的撤回标记。旧包缺失的历史无法自动补全，迁移前请先让旧站同步并保存独立快照。旧版 ZIP 可导入，但无法完全判断来源，导入预览会提示核对。已有持续同步连接时，优先等待站点同步。
- ZIP 不含服务器配置、接口密钥、浏览器身份或已删除的活动。原浏览器不会自动认领导入的报名、评分和评论。需要移除参与人时可通过活动的「编辑」操作。
- 建议单批小于 30 MiB，最多 500 个社区、5,000 场活动、50,000 条参与及互动记录。文件过大可按社区、日期分批导出，或取消配图。反向代理的 `/api/transfer` 请求限制建议设为 32 MiB。
- 任何访客都可以导入和导出。文件没有加密，发起人及评论昵称会随 ZIP 导出。请先征得相关人员同意，避免公开分享备份包。仅导入可信来源的记录，导入的名单和评论会公开显示。

## 服务器本地定时备份

适用于按[部署指南](deploy.md)运行的 Linux 主机，需要 Python 3、systemd 和支持硬链接的本地文件系统。安装后每天北京时间 03:15 执行，先校验 SQLite 完整性，再更新快照。保留最近 30 天、12 周、12 个月各周期的最后一个成功快照。

在包含 `deploy/` 的项目目录执行以下命令。先确认数据库已生成，路径为 `/var/lib/community-calendar/events.db`。若使用了其他位置，先在备份服务的 `[Service]` 下分别配置 `Environment=DATA_DIR=实际数据目录` 和 `Environment=BACKUP_DIR=实际备份目录`。

```sh
sudo install -d -m 755 /opt/community-calendar/deploy
sudo install -m 644 deploy/backup.py /opt/community-calendar/deploy/backup.py
sudo install -m 644 deploy/community-calendar-backup.service deploy/community-calendar-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start community-calendar-backup.service
sudo ls -lh /var/backups/community-calendar/daily/
sudo systemctl enable --now community-calendar-backup.timer
sudo systemctl list-timers community-calendar-backup.timer
```

如未生成备份，运行 `sudo journalctl -u community-calendar-backup.service -n 50 --no-pager`。默认备份在 `/var/backups/community-calendar/`，按 `daily`、`weekly`、`monthly` 分目录存放。文件仅 root 可读，未额外加密。不要把它们放在公开目录或提交到 Git。单机备份无法防止整机或磁盘丢失。

## 恢复前检查

1. 在隔离环境验证快照副本，检查 SQLite 完整性、社区数量和活动内容。保留原来的服务配置与 `CALENDAR_SECRET`，否则无法解密共享接口。
2. 恢复生产环境前，停止日历服务并另外保存当前整个数据目录。把快照的独立副本作为新的 `events.db`，不要复用旧数据库的 `-wal` 和 `-shm` 文件。
3. 确认服务可读写数据目录和数据库，恢复原权限并重启。检查网页、活动、报名和共享接口。需要回退时先停服，再还原之前保留的整个数据目录。
