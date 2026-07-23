# 邦布数据工坊（Dataset Studio）

面向小团队的多模态数据采集、分类、标注和数据集管理平台。前端使用 React + Vite，后端使用 FastAPI；生产环境通过 Docker Compose、Nginx 和 HTTPS 部署。

本目录是建议上传的仓库根目录。它包含 2026-07-22 构建对应的发布版源码；上层 `dataset-studio` 目录还包含本地运行产物、旧版本文件和历史发布包，不应整体上传。

## 主要功能

- 图片、语音、视频等多模态数据采集
- 随手采集和计划采集
- 主场景、附加场景及多轴元数据分类
- `scene_cue` 与 `action_class` 人工标注
- 数据集创建、筛选、修改和删除
- ESP32 串口采集桥接
- 可选的大模型预标注
- 多用户登录和 NAS 数据目录挂载

## 目录结构

```text
annotation/       预标注逻辑及无密钥配置样例
backend/          FastAPI 后端
deploy/nas/       Docker Compose、Nginx 和镜像构建文件
device_bridge/    ESP32 串口桥接程序
src/              React 前端源码
dataset_data/     本地或 NAS 业务数据（不提交）
PRIVATE-STATE/    用户、签名密钥和模型密钥（不提交）
```

## 本地开发

要求：

- Node.js 24
- Python 3.12

安装前端依赖并启动：

```bash
npm ci
npm run dev
```

另开终端安装后端依赖并启动：

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r deploy/nas/requirements.txt
npm run backend:dev
```

Windows PowerShell 激活虚拟环境时使用：

```powershell
.\.venv\Scripts\Activate.ps1
```

开发前端默认访问 `http://127.0.0.1:5173`，并将 `/api` 转发到 `http://127.0.0.1:8000`。未设置 `DATASET_STUDIO_DATA_ROOT` 时，后端使用仓库内的 `dataset_data` 作为本地数据目录。

## Docker 部署

当前 Docker 文件与已部署版本保持一致。部署前需要在仓库根目录准备以下本地文件：

```text
deploy/nas/certs/server-chain.pem
deploy/nas/certs/server-key.pem
PRIVATE-STATE/secret.txt
PRIVATE-STATE/prelabel-api-key.txt       # 不启用预标注时可以留空
dataset_data/
```

这些文件都已被 `.gitignore` 排除，不会进入仓库。TLS 文件要求见 [`deploy/nas/certs/README.md`](deploy/nas/certs/README.md)。

在仓库根目录运行：

```bash
docker compose --project-directory . \
  -f deploy/nas/docker-compose.yml \
  up -d --build
```

默认 HTTPS 端口为 `8443`。健康检查：

```bash
curl -k https://127.0.0.1:8443/api/health
```

业务数据和私有状态通过 Compose 分别挂载到容器内的 `/data` 和 `/state`。不要把现有 `dataset_data` 或 `PRIVATE-STATE` 复制进 Git。

### 生产环境安全

后端保留了仅供首次本地启动使用的开发回退账号和签名键。现有生产环境必须继续挂载已经配置好的 `PRIVATE-STATE`；新环境则应在允许局域网或公网访问之前完成独立签名密钥和管理员凭据的初始化。不要让使用回退凭据的实例对外提供服务。

## 预标注配置

仓库只提供无密钥样例：

```bash
cp annotation/prelabel_config.example.json annotation/prelabel_config.json
```

生产部署优先使用 Compose 已配置的 `PRELABEL_API_KEY_FILE`，把密钥写入 `PRIVATE-STATE/prelabel-api-key.txt`。不要在源码、Compose 文件或提交记录中填写真实 API Key。

## 环境变量

后端常用变量：

| 变量 | 用途 |
| --- | --- |
| `DATASET_STUDIO_DATA_ROOT` | 数据根目录 |
| `DATASET_STUDIO_USERS_FILE` | 用户状态文件 |
| `DATASET_STUDIO_SECRET_KEY` | JWT 签名密钥 |
| `DATASET_STUDIO_SECRET_KEY_FILE` | JWT 签名密钥文件 |
| `DATASET_STUDIO_PRELABEL_CONFIG` | 预标注配置文件 |
| `PRELABEL_API_KEY` | 预标注 API Key |
| `PRELABEL_API_KEY_FILE` | 预标注 API Key 文件 |

前端 HTTPS 预览可使用：

- `DATASET_STUDIO_HTTPS_KEY`
- `DATASET_STUDIO_HTTPS_CERT`

## 上传前检查

从本目录初始化 Git 后，确认以下内容没有出现在待提交列表中：

```bash
git status --short
git check-ignore -v \
  dataset_data \
  PRIVATE-STATE/secret.txt \
  annotation/prelabel_config.json \
  deploy/nas/certs/server-key.pem
```

特别注意：

- `dataset_data/`：采集数据，禁止提交。
- `PRIVATE-STATE/`：用户状态、JWT 密钥和模型密钥，禁止提交。
- `annotation/prelabel_config.json`：可能包含真实模型 API Key，禁止提交。
- `deploy/nas/certs/`：部署证书和私钥，禁止提交。
- `.env`、`.env.local`：机器相关配置，禁止提交。
- `dist/`、`node_modules/`、缓存和日志：由构建或运行生成，不提交。

如果任何真实密钥曾进入提交历史，应先在对应平台轮换密钥，再清理历史；只删除工作区文件并不能使旧密钥失效。

## 使用与升级资料

- [`ESP32数据采集接入指南.md`](ESP32数据采集接入指南.md)
- [`NAS增量升级覆盖清单-20260720.md`](NAS增量升级覆盖清单-20260720.md)

多人正式环境应只运行一个后端实例，避免并发编辑同一条样本。升级生产环境前请备份业务数据和 `PRIVATE-STATE`，并先在非生产目录验证。
