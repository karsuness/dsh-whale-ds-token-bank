# 鲸元银行

自动采集 DeepSeek Harness 会话的 Token 用量，按固定汇率换算为鲸元（JY），数据只保存在本机，不连接任何远程服务。

## 数据存储

账本是本机的一个 SQLite 文件：

```
$DSH_HOME/data/dsh-whale-ds-token-bank/ledger.sqlite
```

`DSH_HOME` 未设置时为 `~/.dsh`。也可以在插件配置里用 `dataDir` 指定其他目录。插件使用 DSH 内置的 `node:sqlite`，没有第三方依赖，也不需要账号或密码。

文件里有一张流水表和四张汇总表：

| 表 | 内容 |
| --- | --- |
| `dsh_whale_ds_token_bank_token_usage` | 每次模型调用一条流水 |
| `dsh_whale_ds_token_bank_account` | 累计 Token、累计鲸元、笔数、会话数 |
| `dsh_whale_ds_token_bank_daily_stat` | 按日汇总 |
| `dsh_whale_ds_token_bank_hourly_stat` | 按小时汇总 |
| `dsh_whale_ds_token_bank_model_stat` | 按模型汇总 |

每条流水和四张汇总表在同一个事务里写入。页面直接读汇总表，不做全表统计。金额以百万分之一为单位的整数保存，避免累加时出现浮点误差。

## 数据来源

监听 `ctx.on('session/event', (session, event) => ...)`，只处理 `event.type === 'assistant/message'`，这是唯一带 provider usage 的事件。

`TokenUsage` 的计数是互斥的：`inputTokens` 只含未缓存输入，缓存读写另计。输入总量 = `inputTokens + cacheReadTokens + cacheWriteTokens`。

不监听 `agent/assistant-stream`，因为同一份 usage 会在多个流式片段里重复出现。

## 去重

- 每个 `turn + step` 只记最后一条 `assistant/message`。
- `llm/retry-started` 会清掉该位置，同一步的重试另记一次。

## 换算规则

| 项 | 默认 |
| --- | --- |
| 输入 Token | 1,000,000 Token = 1 JY |
| 输出 Token | 1,000,000 Token = 1 JY |

## 工具动作

工具名：`dsh-whale-ds-token-bank`

| action | 用途 |
| --- | --- |
| `summary` | 累计 Token、累计鲸元、记录条数 |
| `recent` | 分页查看流水 |
| `status` | 采集状态、账本文件位置 |
| `record` | 自动采集不可用时手工补录 |

## 界面

侧边栏「鲸元银行」入口打开单列页面：券面（中央显示累计金额）、4 格统计、趋势图（当天按小时 / 本周 / 本月）、模型构成（每页 3 个）、记账明细（每页 10 条）。整列按窗口高度等比缩放，页面不滚动。

页面数据来自同源接口 `GET /api/dsh-whale-ds-token-bank/overview`，每 15 秒刷新一次。
