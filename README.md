# dsh-updater — DSH 一键更新插件（设置页按钮版）

给 DeepSeek Harness（DSH）Web 界面加一个真正的「UI 内一键升级」，针对 **dev 检出**（比如 git 克隆下来的 `D:\dsh`）：

- **设置 → 插件 → 更新**：实体按钮面板，不经过模型 —— 点「检查更新」预览版本差异，点「确认并一键升级」执行
  `git pull --ff-only` → `pnpm install` → `npm run build`，面板实时轮询进度与日志。
- 宿主端只依赖 Node 内置模块（环回 HTTP 路由 + 一个可选的 agent 工具 `dsh_update`），
  浏览器端是手写的 ModuleLoader bundle，注册进 `settings.plugins.tab` 插槽。

## 安装（最终用户）

```powershell
dsh plugin --profile web add github:<你的GitHub名>/dsh-updater
```

然后**重启 dsh web** → 设置 → 插件 → 更新。

### 配置升级目标目录

默认目标目录是 `D:\dsh`（开发检出的常规位置）。如果你把 DSH 检出放在别处，在**你自己的** `cordis.patch.yml`
（`~/.dsh/profiles/web/cordis.patch.yml` 或 `~/.dsh/cordis.patch.yml`）里覆盖：

```yaml
- id: dsh-updater
  config:
    repo: C:\path\to\your\checkout
```

或者设置环境变量 `DSH_UPDATER_REPO`。

## 使用

1. 点「刷新状态」看检出目录与当前版本；
2. 点「检查更新」（需要能访问 GitHub —— Clash/代理开着、git 走稳定出口）；
   有更新会显示落后几个提交；
3. 点「确认并一键升级」→ 确认框 → 实时滚日志；
4. 完成后**手动重启 dsh web**（宿主代码/前端产物需重启进程才生效）。

## 环回 API（仅 127.0.0.1 可访问）

- `GET  /dsh-update/status`  — 版本 + 是否在更新
- `GET  /dsh-update/check`   — `git fetch` 后 ahead/behind 对比（不动工作区）
- `POST /dsh-update/start`   — `{"confirm":true}` 启动（返回 jobId）
- `GET  /dsh-update/poll?job=…` — 进度 + 日志尾部

另有可选 agent 工具 `dsh_update`（status/check/start/poll），`confirm=true` 硬门控，仅在用户明确同意后启动。

## 流水线（幂等，任一步失败即停）

0. `git config --global http.sslBackend openssl`（修掉 Windows schannel 的 `SEC_E_NO_CREDENTIALS`）
1. `git pull --ff-only`
2. `pnpm install`
3. `npm run build`

## 工作原理

补丁层插入 entry `dsh-updater`（host 端 `lib/index.js` + 浏览器端 `lib/client.js`）。宿主端注册
`/dsh-update/*` 前缀路由，仅允许环回地址；浏览器端按钮面板通过这些路由做 status/check/start/poll。
升级本身不自杀式重启宿主 —— 完成后请手动重启 dsh web。

## 兼容性

- 需要 DSH 0.1.0 系列（web profile，含 `settings.plugins.tab` 插槽 —— 即在 `ui-settings-plugins` 里）。
- 不依赖任何第三方运行时包（浏览器端只 `require("react")`）。

## License

MIT