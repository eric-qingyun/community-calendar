# 订阅公开活动

在「数据管理 → 导出数据」选择社区，展开「订阅活动数据 · 开放 API」，复制网址或预览 JSON。订阅适合在网页或小程序中展示活动，由使用方定时拉取。无需登录、密钥或双向配对。要在两套日历上共同编辑，请使用[双向同步](sync.md)。

## 请求方式

对日历站点的 `/api/v1/events` 发送 GET 请求。支持跨域读取，使用普通 GET 即可，请勿携带 Cookie 或授权头。

| 参数 | 说明 |
| --- | --- |
| community | 社区网址末段，如示例站的 `demo`。省略时返回全部社区。 |
| from | 开始日期，格式为 YYYY-MM-DD，默认北京当天。 |
| to | 结束日期，默认开始日期后第 29 天。两端均包含，最多 366 天。 |
| page | 从 1 开始的正整数。每页至多 100 场，按日期、开始时间、活动编号依次升序。 |

想持续查看未来活动，保留不带日期的订阅地址即可。只查某段时间可用 `/api/v1/events?community=demo&from=2027-01-01&to=2027-01-31`。每个 IP 每分钟最多请求 120 次，建议每 5 分钟刷新一次。访问量高时可在自己的服务端缓存结果。

## 接入示例

将下方网址换成复制的订阅地址。在支持 fetch 的环境里运行，其他客户端可使用对应的 HTTP 请求工具。

```js
async function readCalendar(subscription) {
  const events = new Map()
  let url = subscription
  while (url) {
    const res = await fetch(url, { credentials: 'omit' })
    if (!res.ok) throw new Error('日历请求失败 ' + res.status)
    const data = await res.json()
    for (const event of data.events) {
      events.set(event.id, {
        ...event,
        url: new URL(event.path, subscription).href
      })
    }
    url = data.next && new URL(data.next, subscription).href
  }
  return [...events.values()]
}

readCalendar('https://calendar.example.org/api/v1/events?community=demo')
  .then(events => console.log(events))
  .catch(console.error)
```

返回对象包括 `timeZone`（Asia/Shanghai）、`from`、`to`、`page`、`events` 和下一页相对地址 `next`。最后一页的 `next` 为 null。没有活动时 `events` 为空数组。

每场活动包含编号 `id`、社区标识 `community`、社区名 `communityName`、标题 `title`、日期 `day`、开始与结束时间 `start` / `end`（北京时间 HH:mm）、地点 `location`、标签数组 `tags`、简介 `description`、详情页路径 `path` 和评分汇总 `rating`。均分 `rating.average` 按 5 分制保留一位小数。无人打分时均分为 null，评分数 `rating.count` 为 0。

- 每轮从原订阅地址开始，全部页面成功后再替换对应范围的缓存。已删除或移出该范围的活动会从结果中消失。翻页期间有变更时，下次刷新可校正。
- 日期或页码错误返回 400，社区不存在返回 404，写入返回 405，超过频率返回 429。失败时保留上次成功的数据，稍后重试。
- 本接口只提供公开字段，不返回报名名单、发起人字段、评论内容、接口配置或浏览器身份。活动简介由访客填写，仍可能含个人信息。请使用纯文本展示，勿直接插入 HTML。
