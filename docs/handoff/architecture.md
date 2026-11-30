# 架构与环境

本页内容均来自 `main`（提交 `f25ab27`）的代码和配置文件，以及 2026 年 11 月 30 日对线上环境的直接检查。个别来自以前记录的内容会单独注明。

## 1. 仓库与分支

- 仓库：[LilaXIE/Digital-Twin-Z-Core-Lab](https://github.com/LilaXIE/Digital-Twin-Z-Core-Lab)，公开仓库，是另一个仓库的 fork，默认分支 `main`。
- `main`：线上网页的来源。只通过 PR 合并进入。
- `feat/ai-ventilation-strategy`：Render 数据桥跟踪的分支。只用来发布，方法见 [run-test-release.md](run-test-release.md)。
- 其它 `feat/…`、`fix/…`、`perf/…` 分支：历次 PR 的来源，均已合并，可以在负责人同意后清理。
- `archive-influxdb`、`archive-mqtt`：早期方案的存档分支。
- 仓库里没有 GitHub Actions，测试需要在本地运行。

## 2. 代码结构

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 网页 | `web/` | Vite 构建的多页面站点。主页面是 `twin.html`；`index.html` 是默认入口；`overview.html`、`strategy.html`、`device.html` 是旧链接的跳转页 |
| 三维场景 | `web/src/twin/scene/` | Three.js 渲染、材质、光照、日照、标记、画质分档 |
| 界面 | `web/src/twin/ui/` | 外壳、主题面板、传感器详情、AI 页面、助手、设置、图表 |
| 数据层 | `web/src/twin/data/` | 数据桥客户端、演示数据、派生值、回放、预测数据整理 |
| 样式 | `web/src/twin/styles/` | 设计变量（`tokens.css`）、玻璃质感、动效、组件、分层（`elevation.css`）、助手 |
| 文案 | `web/src/twin/i18n.js` | 三种语言的全部文案 |
| 模型 | `web/public/models/` | 由 IFC 转换出的 Fragments 模型（建筑、机电、传感器）和开场用的平面线稿 |
| 模型源文件 | `models/ifc/` | IFC 源模型，转换命令 `npm run bim:convert` |
| 数据桥 | `scripts/influxdb-bridge.mjs` | 轮询 InfluxDB，WebSocket 广播；成员登录、插座控制、日程、留言、舒适度投票、审计日志；`/healthz` 健康检查 |
| 成员与权限 | `scripts/members.mjs` | 成员密钥校验和会话 |
| AI 新风策略 | `scripts/strategy/` | CO₂ 模型、人数估计、优化器、控制器、日程、标定、回测 |
| 室内环境预测 | `scripts/forecast/` | 历史下载、数据整理、五档模型、回测与训练、预测范围、数据桥内的预测服务 |
| 预测模型文件 | `data/forecast/model.json`、`data/forecast/backtest.json` | 训练好的模型和回测报告。数据桥启动时读取，缺失时只告警，其它功能照常 |
| 策略数据 | `data/strategy/` | 标定结果、日程；运行时还会写入审计日志、留言、投票、影子记录（均不提交） |
| 室外天气转发 | `api/open-meteo.js` | Vercel 函数，转发 Open-Meteo 的室外数据；本地开发时由 Vite 插件提供同一路径 |
| 测试 | `tests/` | 见 [run-test-release.md](run-test-release.md) |

网页地址参数（详见仓库根目录 `README.md`）：`?lang=zh|zh-Hant|en`、`?demo=1`（演示数据，页面上始终标明）、`?kiosk=1`（实验室大屏）、`?mode=internal`（工程工具）、`?quality=high|medium|low`、`?bridge=`、`?bridgePort=`。页内定位：`twin.html#environment`、`#energy`、`#devices`、`#ai`、`#sensor=设备名`、`#assistant`。

`?bridge=` 和 `?bridgePort=` 只在本机或内网地址上生效；在公网页面上，`?bridge=` 只接受构建时配置的数据桥主机和 `VITE_ZB202_BRIDGE_ALLOWED_HOSTS` 列出的主机（`web/src/shared/bridge-url.js`）。

## 3. 数据流

1. 传感器数据进入 InfluxDB。
2. 数据桥定时查询 InfluxDB，把读数、设备健康状态、统计、室外天气和太阳辐射通过 WebSocket 发给所有连接的网页。
3. 数据桥内的预测服务每 10 分钟计算一次预测，发出 `forecast` 消息，并把 CO₂ 预测交给策略服务。
4. 策略服务每 10 分钟计算一次新风推荐，发出 `recommendation` 消息，其中带有本次推荐所依据的假设清单。
5. 成员在网页上登录后可以控制插座（经 MQTT 下行）、编辑会议日程、切换控制模式、写留言；这些操作写入审计日志。访客只能查看和提交舒适度投票。
6. 室外历史曲线由网页直接请求 `api/open-meteo`（Vercel 函数），不经过数据桥。

## 4. 部署环境

| | 网页 | 数据桥 |
| --- | --- | --- |
| 平台 | Vercel，团队 `exl-studio`，项目 `zb202-digital-twin` | Render，免费套餐，Web 服务 `zb202-bridge`，新加坡区 |
| 地址 | https://zb202-digital-twin.vercel.app | `wss://zb202-bridge.onrender.com`，健康检查 `https://zb202-bridge.onrender.com/healthz` |
| 部署来源 | `main` 自动发正式版；其它分支自动发预览版 | 分支 `feat/ai-ventilation-strategy`（来自以前的记录；`render.yaml` 里没有写分支，这次的现象与记录相符） |
| 配置文件 | `vercel.json`、`.vercelignore` | `render.yaml`（Blueprint） |
| 构建 | `npm ci`，`npm run build`，输出 `dist/` | `npm ci --omit=dev`，启动 `npm run influx:bridge`，Node 24 |

需要知道的几点：

- **预览版连不上线上数据桥。** 数据桥只接受 `ZB202_BRIDGE_ALLOWED_ORIGINS` 列出的来源，目前只有正式网址。Vercel 预览地址要带 `?demo=1` 才有数据，看到的是演示数据。
- **预览版受 Vercel 登录保护。** 没有登录相应账号时打不开预览地址。
- **`.vercelignore` 排除了 `docs/`、`tests/`、`data/`、`models/`。** 只改这些目录的提交仍会触发一次 Vercel 构建，但产物不变。
- **Render 免费套餐会休眠和重启。** 约 15 分钟没有访客就休眠，唤醒约需 30 秒。每次重启或重新部署，磁盘上的运行时文件都会清空：审计日志、留言、舒适度投票、网页上录入的会议日程。`/healthz` 返回的 `startedAt` 是最近一次启动时间。
- **Vercel 自动部署有过没有触发的先例**（记录）。每次合并后都要核对，没有触发时用 `vercel deploy --prod` 手动发布。

## 5. 环境变量（只列名称）

真实的值只存在于本机 `.env` 和托管平台的设置里。模板见 `.env.example`，Render 的清单见 `render.yaml`。

### 数据桥：连接

| 变量 | 用途 |
| --- | --- |
| `ZB202_INFLUX_URL`、`ZB202_INFLUX_ORG`、`ZB202_INFLUX_BUCKET` | InfluxDB 地址、组织、存储桶 |
| `ZB202_INFLUX_TOKEN` | InfluxDB 令牌（密钥） |
| `ZB202_INFLUX_MEASUREMENT`、`ZB202_INFLUX_DEVICE_COLUMN` | 数据表和设备列 |
| `ZB202_INFLUX_POLL_INTERVAL_MS`、`ZB202_INFLUX_POLL_LOOKBACK`、`ZB202_INFLUX_HISTORY_RANGE`、`ZB202_INFLUX_QUERY_TIMEOUT_MS` | 轮询间隔、回看范围、历史范围、查询超时 |
| `ZB202_INFLUX_BRIDGE_PORT`、`ZB202_INFLUX_BRIDGE_HOST`、`PORT` | 监听端口和地址（Render 用 `PORT`） |
| `ZB202_WEATHER_INFLUX_BUCKET`、`ZB202_WEATHER_INFLUX_MEASUREMENT`、`ZB202_WEATHER_INFLUX_TOKEN` | 气象站数据源，可选；令牌是密钥 |
| `ZB202_SOLAR_INFLUX_BUCKET` | 太阳辐射写入的存储桶，可选 |

### 数据桥：访问控制

| 变量 | 用途 |
| --- | --- |
| `ZB202_BRIDGE_ALLOWED_ORIGINS` | 允许连接的网页来源 |
| `ZB202_BRIDGE_READ_ONLY` | 设为 `true` 时拒绝一切控制命令 |
| `ZB202_BRIDGE_REQUIRE_KEY` | 设为 `true` 时，没有配置密钥就拒绝控制命令 |
| `ZB202_BRIDGE_WRITE_KEY` | 控制命令的访问密钥（密钥） |
| `ZB202_MEMBER_KEYS` | 成员名单和各自的密钥（密钥） |
| `ZB202_SESSION_SECRET` | 成员会话签名用的随机串（密钥）；设置后登录状态在数据桥重启后仍然有效 |

### 数据桥：插座控制

| 变量 | 用途 |
| --- | --- |
| `ZB202_MQTT_URL`、`ZB202_MQTT_USERNAME`、`ZB202_MQTT_PASSWORD` | MQTT 下行；用户名和密码是密钥 |
| `ZB202_MQTT_DOWNLINK_DELAY_MS` | 下行间隔 |

### 数据桥：策略与预测

| 变量 | 用途 |
| --- | --- |
| `ZB202_STRATEGY_ENABLED` | 是否启用策略 |
| `ZB202_STRATEGY_MODE` | `L0` 只推荐，`L1` 影子模式（默认），`L2` 写入楼宇系统（需要设施管理部门授权，目前没有） |
| `ZB202_STRATEGY_OPTIMIZER` | `dp`（默认）或 `bisection` |
| `ZB202_STRATEGY_PLANT_COP` | 节能估算用的冷站 COP |
| `ZB202_STRATEGY_INFLUX_WRITE`、`ZB202_STRATEGY_INFLUX_BUCKET` | 是否把推荐写回 InfluxDB |
| `ZB202_STRATEGY_DATA_DIR` | 运行时文件的目录；指向持久磁盘可以避免重启丢记录 |
| `ZB202_FORECAST_ENABLED` | 设为 `false` 可关闭预测，其它功能不受影响 |

### 网页（构建时）

| 变量 | 用途 |
| --- | --- |
| `VITE_ZB202_BRIDGE_URL` | 线上数据桥地址，在 Vercel 项目里设置 |
| `VITE_ZB202_BRIDGE_ALLOWED_HOSTS` | `?bridge=` 允许指向的其它主机，可选 |

### 工具脚本

| 变量 | 用途 |
| --- | --- |
| `ZB202_BRIDGE_URL`、`ZB202_MEMBER_KEY` | 备份脚本用的数据桥地址和成员密钥（后者是密钥） |
| `MOCK_BRIDGE_PORT` | 模拟数据桥的端口 |

`.env.example` 与代码有几处不一致，接手后可以顺手修正：没有列出 `ZB202_FORECAST_ENABLED`、`ZB202_STRATEGY_DATA_DIR`、`ZB202_INFLUX_BRIDGE_HOST`、`VITE_ZB202_BRIDGE_ALLOWED_HOSTS`；`ZB202_STRATEGY_OPTIMIZER` 的注释仍写着默认是 `bisection`，而代码里的默认值已是 `dp`。

## 6. 预测与策略的要点

- **预测**：每 10 分钟一格，用过去 6 小时预测未来 24 小时，13 个提前量（10 分钟到 24 小时）。五档复杂度：保持当前值、典型日曲线、典型日加衰减偏差、岭回归、岭回归加提升树。每个量、每个提前量各自用滚动回测选一档，复杂的一档只有明显更好才会被选中。预测范围有 50%、80%、95% 三层，来自历史误差并随最近的命中情况调整。数据质量下降时自动退回更简单的档。
- **模型文件**：`data/forecast/model.json` 训练于 2026 年 11 月 25 日（PT）。重新训练用 `npm run forecast:fetch` 和 `npm run forecast:train`，需要 InfluxDB 令牌。
- **策略**：目标 CO₂ 750 ppm，限值 800 ppm；每 10 分钟重算；由 CO₂ 预测范围的上沿反推人数，再用动态规划求每 10 分钟一个阀位的最省能方案。方法和待定问题见 [AI 新风策略文档](../strategy/ai-recommendation-strategy.md)。该文档写于预测重建之前：它把动态规划列为「之后的 v2」，也没有新预测模型的内容，需要更新。
