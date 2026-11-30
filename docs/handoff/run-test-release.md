# 运行、测试、发布

本页的命令都在 2026 年 11 月 30 日用 `main`（`f25ab27`）的一份全新克隆实际运行过，环境是 Windows、Node 24、npm。没有运行过的会注明。

## 1. 本地运行

需要 Node.js 20.19 以上（Render 上用的是 24）。

```sh
npm install
cp .env.example .env    # Windows PowerShell：Copy-Item .env.example .env
npm run dev
```

- 在 `.env` 里填入 InfluxDB 的连接信息和令牌。令牌向项目负责人索取，不要写进任何会提交的文件。
- `npm run dev` 同时启动网页开发服务器（默认 5173 端口）和本机数据桥（默认 8787 端口）。如果 8787 端口上已经有数据桥在运行，会直接复用。
- 打开 `http://127.0.0.1:5173/twin.html`。
- Windows 也可以双击 `start-zb202.bat`，macOS 双击 `start-zb202.command`。

没有 InfluxDB 令牌时有两种办法看页面：

- **演示模式**：`http://127.0.0.1:5173/twin.html?demo=1`，使用虚拟数据，页面上始终标明是演示数据。
- **模拟数据桥**：另开一个终端运行 `npm run bridge:mock`（8788 端口），然后打开 `twin.html?bridgePort=8788`。

本地页面连接线上数据桥：`twin.html?bridge=wss://zb202-bridge.onrender.com` 在本机地址上可用，但线上数据桥只接受正式网址这一个来源，浏览器发起的连接会被拒绝。要在本地看真实数据，请在本机启动数据桥。

本机已有数据桥在 8787 端口运行时，如果需要再起一个做验证，换一个端口，并把 `ZB202_STRATEGY_DATA_DIR` 指到一个临时目录，避免两个进程写同一批文件。

## 2. 测试

| 命令 | 内容 | 11 月 30 日结果 |
| --- | --- | --- |
| `npm run test:strategy` | 策略、标定、CO₂ 质量、数据报告、成员权限、预测，共 9 个测试文件 | 49 项通过，0 失败 |
| `npm run test:ui` | 房间历史、房间状态、数据桥地址、预测数据整理，共 4 个测试文件 | 15 项通过，0 失败 |
| `npm run check:i18n` | 三种语言文案齐全，繁体里没有简体字 | 通过 |
| `npm run build` | 构建到 `dist/` | 成功（有一条「单个文件超过 700 kB」的提示，属已知情况） |
| `npm run test:bridge` | 对正在运行的数据桥做只读检查 | 这次没有运行：需要先有一个带令牌的本机数据桥 |
| `npm run test:resilience` | 用隔离的模拟服务测试数据库故障与恢复 | 这次没有运行 |
| `npm run strategy:backtest -- --days 14` | 用 InfluxDB 历史回放策略（加 `--synthetic` 可离线运行） | 这次没有运行 |

仓库里没有持续集成，以上检查要在提交 PR 前手动运行。界面改动还需要在浏览器里看：简体、繁体、英文，浅色和深色，桌面宽度和手机宽度。

## 3. 重新训练预测模型

```sh
npm run forecast:fetch    # 按天下载历史数据到 data/forecast/cache/（不提交）
npm run forecast:train    # 滚动回测并训练，写入 data/forecast/model.json 和 backtest.json
```

需要 InfluxDB 令牌。训练后把 `model.json` 和 `backtest.json` 一起提交，数据桥上线后才会用到新模型。这两条命令这次没有运行。

## 4. 发布

发布分两段：网页由 Vercel 发布，数据桥由 Render 发布。两段都改了的时候，先发网页，紧接着发数据桥。

### 4.1 发布前

1. 在功能分支上完成改动，运行第 2 节的检查。
2. 推送分支。Vercel 会自动生成预览版；预览地址要带 `?demo=1`，并且需要登录 Vercel 才能打开。
3. 把预览给项目负责人看，得到同意。
4. 提交前做一次密钥检查，确认没有令牌、密码、成员密钥进入提交。

### 4.2 发布网页

1. 开 PR 合并到 `main`，使用普通合并，不要 squash，不要强制推送。
2. 在 GitHub 上查看合并提交的 Vercel 状态，应显示部署完成。
3. 打开 https://zb202-digital-twin.vercel.app/twin 核对。
4. 如果自动部署没有触发，从一份与 `main` 一致的检出运行 `vercel deploy --prod`（需要已登录 Vercel 命令行）。

### 4.3 发布数据桥

只在数据桥相关的代码或文件有变化时才需要：`scripts/`、`data/forecast/`、`data/strategy/`、`package.json`、`package-lock.json`、`render.yaml`。只改网页或文档时不要发布数据桥，因为每次发布都会清空记录。

1. **备份记录**（或由负责人明确决定不备份）。在自己的终端里运行，成员密钥不要粘贴到聊天里：

   ```powershell
   $env:ZB202_MEMBER_KEY = Read-Host "成员密钥"
   node docs/handoff/tools/backup-bridge-records.mjs
   Remove-Item Env:ZB202_MEMBER_KEY
   ```

   需要 Node 22 以上。默认保存到「文档」文件夹下的 `zb202-bridge-backups`。脚本的三个限制：
   - 用成员密钥登录会在审计日志里加一行登录记录，除此之外不写任何东西。
   - 数据桥对外只给审计日志最近 50 条、舒适度投票最近 48 小时。更早的只在 Render 磁盘上，要完整备份只能从 Render 后台的 Shell 复制 `audit-log.jsonl`、`feedback.jsonl`、`notes.json`、`calendar.json`。
   - 备份不能自动恢复。重新部署后，日程和留言可以在页面上手动重新录入；审计日志和投票只能留作存档。

2. **把数据桥分支快进到 `main`**：

   ```sh
   git fetch origin
   git push origin origin/main:refs/heads/feat/ai-ventilation-strategy
   ```

   这是快进推送。如果被拒绝，说明该分支上有 `main` 没有的提交，先查清原因，不要加 `--force`。

3. **核对**：
   - `https://zb202-bridge.onrender.com/healthz` 的 `startedAt` 是新的时间，`connected` 为 `true`。免费套餐构建和启动需要几分钟。
   - 启动约 1 分钟后，线上 AI 页面出现预测卡片；推荐值和假设清单正常。
   - 三种语言、浅色和深色各看一眼。

4. **按需恢复**：从备份文件把日程和留言手动录回去。

### 4.4 出问题时

- 预测服务有问题：在 Render 的环境变量里设 `ZB202_FORECAST_ENABLED=false`，数据桥其它功能不受影响。
- 新风优化方法要退回旧方法：设 `ZB202_STRATEGY_OPTIMIZER=bisection`。
- 需要拒绝一切控制命令：设 `ZB202_BRIDGE_READ_ONLY=true`。
- 网页要回退：在 Vercel 后台把上一个正式部署重新设为当前版本，或用新的 PR 撤销改动。不要用强制推送改写 `main`。

在 Render 上改环境变量并应用，服务会重新部署，同样会清空记录（这一条是 Render 的通常行为，本项目里没有实测过）。
