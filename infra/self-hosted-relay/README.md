# T3 Code 自建登录认证与 Relay 服务（Docker Compose 可复用版）

零外部依赖的 Node.js 24 自建认证与 Relay 控制面服务，完整兼容 T3 Code `RelayApi`，可部署到任意 Linux / 云服务器 / NAS / 内网主机复用：

- **账号认证**：用户名 + 密码（`scrypt` 加盐哈希 + SQLite 持久化 + Ed25519 JWT + 可轮换 Refresh Token + 端内自助修改密码）
- **Relay 控制面**：DPoP 令牌换取、Ed25519 双向环境绑定、在线状态探测、DPoP 引导凭证签发
- **灵活组网**：支持公网 IP:端口、EasyTier 虚拟内网、局域网 IP 或自有域名 HTTPS

## 一、快速部署（任意新服务器 3 步复用）

```bash
# 1. 复制整个 self-hosted-relay 目录到目标服务器并进入目录
cd self-hosted-relay

# 2. 复制并编辑环境配置（设置端口、初始账号密码；国内服务器可启用镜像源 NODE_IMAGE）
cp .env.example .env
vim .env

# 3. 构建并后台启动（含自动健康检查与日志轮转）
docker compose up -d --build
```

验证服务是否就绪：

```bash
curl http://127.0.0.1:${RELAY_PORT:-8787}/health
```

> **可选反代模式**：如果需要直接托管 80/443（自动 HTTPS）以及 `/releases/` 安装包下载页，可复制 `Caddyfile.example` 修改后执行：
> ```bash
> docker compose --profile caddy up -d --build
> ```

> **离线/多机复用镜像**：也可以在一台机器编好镜像后导出复用：
> ```bash
> docker compose build
> docker save t3-self-hosted-relay:latest | gzip > t3-self-hosted-relay.tar.gz
> # 在目标机器导入后直接启动（无需重新构建）：
> docker load < t3-self-hosted-relay.tar.gz
> docker compose up -d --no-build
> ```

## 二、常用账号与设备管理命令

```bash
# 创建新账号
docker compose exec t3-relay node src/cli.mjs user add <用户名> '<密码>' '[显示名]'

# 修改密码（会自动吊销该账号旧会话）
docker compose exec t3-relay node src/cli.mjs user passwd <用户名> '<新密码>'

# 查看账号列表 / 删除账号
docker compose exec t3-relay node src/cli.mjs user list
docker compose exec t3-relay node src/cli.mjs user rm <用户名>

# 查看已绑定的电脑列表
docker compose exec t3-relay node src/cli.mjs env list
```

## 三、客户端连接与绑定

### 1. 桌面端 / 手机端登录

打开 T3 Code → 点击 **登录 T3 Connect**：
1. 在 **服务器地址（IP:端口）** 填入你部署的地址（例如 `47.100.0.130:8787`、`10.222.222.10:8787` 或 `https://relay.example.com`）；
2. 输入上面创建的用户名和密码即可登录并记住该服务器地址，登录后可在账号页随时修改密码。

### 2. 电脑端绑定本机 T3 Server

在需要远程访问的电脑上执行：

```bash
export T3CODE_RELAY_URL=http://<你的服务器IP>:<端口>
t3 connect link --endpoint http://<本机局域网或EasyTier-IP>:3773
```

## 四、数据备份与迁移

所有账号、密码哈希、Ed25519 签名密钥和设备绑定关系都保存在 `${RELAY_DATA_DIR:-./data}/relay.sqlite`。迁移到新服务器时只需拷贝 `.env` 和 `data/` 目录，在新服务器执行 `docker compose up -d` 即可无缝接管。
