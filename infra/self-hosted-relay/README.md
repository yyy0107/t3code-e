# T3 Code 自建登录认证与 Relay 服务（阿里云 + EasyTier 版）

零外部依赖的 Node.js（>= 22.5 / 24）自建认证与 Relay 控制面服务，完全替代 Clerk 与 T3 官方 `relay.t3.codes`：

- **账号认证**：用户名 + 密码（`scrypt` 加盐哈希 + SQLite 持久化 + Ed25519 JWT + 可轮换 Refresh Token）
- **Relay 控制面**：完整兼容 T3 Code `RelayApi`（DPoP 令牌换取、Ed25519 双向环境绑定、在线状态探测、DPoP 引导凭证签发）
- **EasyTier 组网直连**：电脑通过 `providerKind: "manual"` 注册各自的 EasyTier 虚拟内网地址，手机/网页认证后直接走 EasyTier 加密网格连接各台电脑，无需 Cloudflare Tunnel

## 一、部署到阿里云服务器

将整个 `infra/self-hosted-relay` 目录上传到阿里云（如 `/opt/t3-self-hosted-relay`）：

### 方式 A：Docker Compose（推荐）

```bash
cd /opt/t3-self-hosted-relay
# 编辑 docker-compose.yml，设置 RELAY_PUBLIC_URL（阿里云 EasyTier IP 或公网 IP，如 http://10.x.x.1:8787）
# 以及首次启动的 INIT_USERNAME / INIT_PASSWORD
docker compose up -d
```

### 方式 B：直接用 Node.js 22.5+ / 24 运行

```bash
cd /opt/t3-self-hosted-relay
# 1. 创建账号（无公开注册，仅管理员在服务端添加）
node src/cli.mjs user add yyy '你的强密码' 'YYY'

# 2. 启动服务（或配合 t3-self-hosted-relay.service 注册为 systemd 服务）
RELAY_PUBLIC_URL=http://<阿里云EasyTier或公网IP>:8787 PORT=8787 node src/server.mjs
```

> **安全建议**：由于没有域名 HTTPS，建议所有设备都通过 **EasyTier** 虚拟内网访问（例如 `RELAY_PUBLIC_URL=http://10.x.x.1:8787`），阿里云安全组无需对公网开放 8787 端口，整个链路天然走 EasyTier 端到端加密。

## 二、常用管理命令

```bash
node src/cli.mjs user add <用户名> <密码> [显示名]   # 创建账号
node src/cli.mjs user passwd <用户名> <新密码>        # 修改密码并吊销旧会话
node src/cli.mjs user list                           # 查看所有账号
node src/cli.mjs user rm <用户名>                    # 删除账号
node src/cli.mjs env list                            # 查看已绑定的电脑列表
```

## 三、在电脑端绑定 T3 Code Server

在每台加入 EasyTier 的电脑上执行：

```bash
# 1. 指向你的阿里云自建服务地址（可写入 .env）
export T3CODE_RELAY_URL=http://<阿里云EasyTier或公网IP>:8787

# 2. 用你在阿里云创建的账号登录并绑定本机 EasyTier 地址
# （假设本机 EasyTier IP 为 10.x.x.2，T3 Server 监听 3773 端口）
t3 connect link --endpoint http://10.x.x.2:3773
```

## 四、在手机 APK / 电脑 Web 端登录

- **构建时**：在 `.env` 中仅设置 `T3CODE_RELAY_URL=http://<阿里云EasyTier或公网IP>:8787`（**不要**设置 `T3CODE_CLERK_PUBLISHABLE_KEY`），客户端会自动进入「自建账号认证」模式。
- **运行时**：在手机 App / Web 的登录界面输入阿里云服务地址、用户名和密码即可登录；登录后自动拉取该账号下所有已绑定的电脑并一键连接。
