# mc-afk-container

Express + mineflayer 多账号 Minecraft AFK 机器人。面板可以查看状态，并新增、修改、删除账号；配置保存在本地 JSON 文件中，普通重启后继续使用。

## 文件清单

| 文件 | 作用 | 用法 |
|---|---|---|
| `index.js` | 主程序：Express 面板与 API、本地配置持久化、mineflayer 多账号连接、自动重连和防挂机动作 | `npm start` 启动；面板在 `/`，状态接口在 `/api/status`，健康检查在 `/health` |
| `package.json` | Node 依赖与脚本：Express、mineflayer、minecraft-data | `npm install` 安装依赖；`npm start` 启动；`npm test` 运行测试 |
| `panel.test.js` | 面板 API 测试：账号校验、新增、改名、改连接字段、删除、本地文件持久化和空列表重启 | `npm test` |
| `Dockerfile` | 容器定义：Node 20、安装生产依赖、复制 `index.js` 并启动 | `docker build -t mc-afk . && docker run -p 3000:3000 mc-afk` |
| `.gitignore` | 忽略依赖、本地账号配置、微软授权缓存和日志，避免把运行数据提交到仓库 | Git 自动读取 |
| `README.md` | 本文件：功能、文件清单、配置和运行说明 | 阅读 |

## 面板账号管理

每个账号包含完整字段：

```js
{
  id: 'falixaaa',
  host: 'qawqaw.falixsrv.me',
  port: 25618,
  username: 'falixaaa',
  version: '1.21.11',
  auth: 'offline',
  ServerId: '3564044',
  ApiKey: '',
  AutoWake: false
}
```

- `id`：唯一标识，只能包含字母、数字、下划线和连字符。
- `host`：服务器域名或 IP，不要带协议、路径或端口。
- `port`：1–65535。
- `username`：`offline` 时填游戏名；`microsoft` 时填微软账号邮箱。
- `version`：例如 `1.21.11`、`1.20.4`，也可以填 `auto` 自动检测。实际支持范围取决于 mineflayer / minecraft-data；若部署环境的依赖尚不原生支持 `1.21.11`，程序会自动用兼容的 `1.21.4` 协议连接，面板配置仍保留 `1.21.11`。
- `auth`：`offline` 或 `microsoft`。微软账号首次连接时，面板卡片会显示设备授权地址和代码；授权缓存保存在本地数据目录的 `auth/` 下。
- `ServerId`：可选的 Falix 服务器 ID，例如 qawqaw 为 `3564044`。其他服务器可以留空，或填对应服务器的 ID。
- `AutoWake`：面板 ApiKey 下方的“关机自动启动”复选框。当前写死识别第三台 MineStrator 服务器（`id: 'minestrator'` 或 `ServerId: '526373'`）：勾选后，启动和每次重连前会调用 MineStrator API `PUT https://mine.sttr.io/server/{ServerId}/poweraction` 发送 `{"poweraction":"start"}`，鉴权为 ApiKey 做 base64 后放 `Authorization: Bearer ...`，同一 bot 5 分钟内最多发一次开机请求。Falix 账号不走这个开机接口，仍按 `ServerId + ApiKey` 读取主端口。
- `ApiKey`：可选的 Falix API 令牌。`ServerId` 和 `ApiKey` 都填时，启动和每次重连前会调用 Falix API 读取主端口，自动更新 `host/port` 后再连接；此时 `host/port` 可以先留空。只填其中一个或都留空时，按手动填写的 `host/port` 连接。面板状态接口不返回完整 `ApiKey`，只返回是否已配置；编辑时留空表示保留原令牌，勾选清除才会删除。

面板支持新增、修改、删除和手动重连。新增后立即连接；修改连接字段后立即断开旧连接并按新配置重连；只修改 `id` 时不会无故断开。删除后立即停止对应 bot。账号上限默认为 5，可用 `MAX_BOTS` 调整，最大 20。

> 测试阶段面板未加管理密码。知道面板地址的人都可以新增、修改和删除账号，正式长期使用前应增加鉴权。

## 配置持久化

启动时配置优先级：

1. 本地数据目录中的 `bots.json`
2. 环境变量 `MC_BOTS`（JSON 数组）
3. 旧版单账号环境变量 `MC_HOST` / `MC_PORT` / `MC_USER` / `MC_VERSION` / `MC_AUTH`
4. 代码中的默认两个 Falix 账号

本地文件不存在时，程序会用后面的配置生成 `bots.json`。文件存在但内容为 `[]` 时，表示明确没有账号，不会恢复默认账号。每次保存都会先备份为 `bots.json.bak`，再通过临时文件原子替换。

数据目录选择顺序：

1. `MC_DATA_DIR` 环境变量
2. 应用目录下的 `data/`
3. 系统临时目录下的 `mc-afk-data/`

Hostless 等平台的应用目录可能只读，此时自动使用临时目录。普通重启是否保留取决于平台是否保留同一容器文件系统；重新部署或重建容器后，本地配置和微软授权缓存可能丢失。

## 运行

```bash
npm install
npm start
```

默认监听 `PORT` 环境变量，未设置时使用 3000，并绑定 `0.0.0.0`。

## 测试

```bash
npm test
```

测试使用假 bot，不连接真实 Minecraft 服务器。
