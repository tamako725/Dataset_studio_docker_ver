# ESP32 触觉与 IMU 数据采集接入

## 先说结论

板子已经烧录固件时，只需要 `pyserial`。不需要 Arduino IDE、Arduino CLI 或 ESP32 Board Core。

当前约 167 MB 的 Arduino 临时文件和可手动删除路径，见 [ESP32环境安装指南.md](./ESP32环境安装指南.md) 开头的“磁盘空间不足时可手动删除的内容”。

## 每次采集前启动两个终端

所有命令都先在项目目录中执行，因此命令本身不包含带空格的绝对路径。

### 终端 1：启动后端

```powershell
npm run backend
```

### 终端 2：启动网页

```powershell
npm run dev
```

后端启动后会自动扫描非蓝牙 USB 串口。只有读到符合 Dataset Studio 固件格式的触觉或 IMU 数据时，网页才显示“ESP32 已自动识别”。不需要再单独运行串口桥接终端。

如果自动扫描不可用，下面的独立桥接命令仍可作为故障排查备用，但日常采集不需要运行：

```powershell
python .\device_bridge\esp32_serial_bridge.py --port COM17 --baud 115200
```

备用桥接程序会要求输入 Dataset Studio 的已配置账号和密码。不要把生产账号或密码写进脚本、文档或提交记录。

如果以后换了串口，只修改 `COM17`。可用下面的单行命令查看端口：

```powershell
python -m serial.tools.list_ports
```

如果新电脑上没有 `pyserial`，只运行：

```powershell
python -m pip install -r .\requirements-device.txt
```

## 网页中的采集方式

1. 新建数据集，选择任务分类。
2. 多选所需模态，例如“视频 + 语音 + 触觉 + 空间姿态”。
3. 采集页看到“ESP32 已连接”后开始录制。
4. 录制结束后，平台自动按同一时间窗保存媒体、触觉和 IMU 数据。
5. 如果某个模态没有采到，对应字段保存为 `null`，不会当成“没有发生该事件”。

原始触觉与 IMU 数据以 JSONL 保存；样本元数据保存摘要和文件引用。IMU 摘要包含姿态、加速度、角速度和运动状态，不生成不可靠的绝对 XYZ 坐标。

## 后端部署在 NAS 时

NAS 容器不能直接读取 Windows 电脑的 COM17。请在 Windows 的 Chrome 或 Edge 中通过 HTTPS 打开 Dataset Studio：

1. 在采集页选择触觉或空间姿态模态。
2. 首次点击“授权 ESP32 串口”。
3. 在浏览器弹窗中选择 ESP32 USB 串口。
4. 页面保持打开时，浏览器会读取本机串口并上传到 NAS。
5. 该网站获得授权后，后续刷新会尝试自动重连，无需再次选择端口。

使用 NAS 网页端采集 ESP32 时，不要同时在这台 Windows 电脑上运行 `npm run backend`、备用串口桥接或串口监视器。同一个 COM 端口同一时间只能由一个程序读取；这些程序会使浏览器即使已获授权也无法打开端口。

Web Serial 需要 HTTPS 安全上下文。若页面提示浏览器不支持，请改用桌面版 Chrome/Edge，或使用下方的独立串口桥接命令作为备用。

## 常见问题

- 网页显示 ESP32 尚未识别：确认后端正在运行，并且没有其他串口监视器或备用桥接程序占用 COM17。
- 提示无法打开 COM17：关闭串口监视器、Arduino 工具或其他正在读取该端口的程序后重试。
- 网页反复显示未授权或串口打开失败：若正在使用 NAS 网页，先关闭 Windows 本地的 `npm run backend`，刷新页面并点击“重试连接”。
- 只想采图像或语音：可以照常采集，触觉和空间字段会是 `null`。
- 自动扫描只连接能够输出受支持触觉/IMU格式的 USB 串口，不会扫描本机的蓝牙虚拟串口。
