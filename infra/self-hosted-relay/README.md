# T3 Code 自建 Relay 服务（Docker Compose 可复用版）

零外部依赖的 Node.js 24 自建认证与 Relay 控制面服务，完整兼容 T3 Code `RelayApi`，可部署到任意 Linux / 云服务器 / NAS / 内网主机复用：

- **令牌认证与共享设备池**：无多用户账号概念，只需 **服务器地址（IP:端口）+ 访问令牌（`RELAY_TOKEN`）** 即可连接；同一 Relay 下的所有主机、移动设备、会话、日志与安装包共享管理（`scrypt` 加盐哈希 + SQLite 持久化 + Ed25519 JWT + 可轮换 Refresh Token）
- **Relay 控制面**：DPoP 令牌换取、Ed25519 双向环境绑定、在线状态探测、DPoP 引导凭证签发
- **管理控制台**：内置 `/admin/` Web 控制台，支持主机探测/解绑、移动设备与会话管理、审计日志检索与导出、安装包查看与历史清理、在线轮换访问令牌
- **灵活组网**：支持公网 IP:端口、EasyTier 虚拟内网、局域网 IP 或自有域名 HTTPS

## 一、快速部署（任意新服务器 3 步复用）

```bash
# 1. 复制整个 self-hosted-relay 目录到目标服务器并进入目录
cd self-hosted-relay

# 2. 复制并编辑环境配置（设置端口与 RELAY_TOKEN；国内服务器可启用镜像源 NODE_IMAGE）
cp .env.example .env
vim .env

# 3. 构建并后台启动（含自动健康检查与日志轮转）
docker compose up -d --build
```

验证服务是否就绪：

```bash
curl http://127.0.0.1:${RELAY_PORT:-8787}/health
```

> 若 `.env` 中 `RELAY_TOKEN` 留空，首次启动会自动生成 24 位随机令牌并打印在容器日志中（`docker compose logs t3-relay`）。令牌写入数据库后，后续重启不会覆盖已修改的令牌。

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

## 二、常用管理命令

```bash
# 修改服务器访问令牌（至少 6 位，自动吊销所有旧会话）
docker compose exec t3-relay node src/cli.mjs token set '<新访问令牌>'

# 查看已绑定的电脑列表
docker compose exec t3-relay node src/cli.mjs env list

# 查看最近审计日志
docker compose exec t3-relay node src/cli.mjs logs all 50
```

## 三、客户端连接与绑定

### 1. 桌面端 / 手机端 / Web 控制台连接

打开 T3 Code → 点击 **连接 Relay**（或浏览器打开 `http://<服务器IP>:<端口>/admin/`）：
1. 在 **服务器地址（IP:端口）** 填入你部署的地址（例如 `47.100.0.130:8787`、`10.222.222.10:8787` 或 `https://relay.example.com`）；
2. 输入服务器访问令牌（`RELAY_TOKEN`）即可接入共享设备池。

### 2. 电脑端绑定本机 T3 Server

在需要远程访问的电脑上执行：

```bash
export T3CODE_RELAY_URL=http://<你的服务器IP>:<端口>
t3 connect link --endpoint http://<本机局域网或EasyTier-IP>:3773
```

## 四、数据备份与迁移

所有访问令牌哈希、Ed25519 签名密钥、设备绑定关系和审计日志都保存在 `${RELAY_DATA_DIR:-./data}/relay.sqlite`。迁移到新服务器时只需拷贝 `.env` 和 `data/` 目录，在新服务器执行 `docker compose up -d` 即可无缝接管。
