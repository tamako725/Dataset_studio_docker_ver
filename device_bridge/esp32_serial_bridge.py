from __future__ import annotations

import argparse
import getpass
import json
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import serial

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.sensors import parse_serial_line


def request_json(url: str, payload: dict, token: str | None, insecure: bool) -> dict:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    context = ssl._create_unverified_context() if insecure else None
    with urllib.request.urlopen(request, timeout=20, context=context) as response:
        return json.loads(response.read().decode("utf-8"))


def login(api_url: str, username: str, password: str, insecure: bool) -> str:
    body = urllib.parse.urlencode({"username": username, "password": password}).encode("utf-8")
    request = urllib.request.Request(f"{api_url}/token", data=body, method="POST")
    context = ssl._create_unverified_context() if insecure else None
    with urllib.request.urlopen(request, timeout=20, context=context) as response:
        return json.loads(response.read().decode("utf-8"))["access_token"]


def flush(api_url: str, device_id: str, packets: list[dict], token: str, insecure: bool) -> None:
    if not packets:
        return
    request_json(
        f"{api_url}/sensors/ingest",
        {"device_id": device_id, "sent_at_ms": int(time.time() * 1000), "packets": packets},
        token,
        insecure,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Dataset Studio ESP32 串口桥接")
    parser.add_argument("--port", default="COM17")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--device-id", default="esp32-com17")
    parser.add_argument("--api-url", default="http://127.0.0.1:8000/api")
    parser.add_argument("--username", default="admin")
    parser.add_argument("--password")
    parser.add_argument("--insecure", action="store_true", help="允许自签名 HTTPS 证书")
    parser.add_argument("--batch-size", type=int, default=25)
    parser.add_argument("--flush-seconds", type=float, default=0.5)
    args = parser.parse_args()

    password = args.password or getpass.getpass(f"Dataset Studio 用户 {args.username} 的密码: ")
    token = login(args.api_url.rstrip("/"), args.username, password, args.insecure)
    packets: list[dict] = []
    last_flush = time.monotonic()
    print(f"已登录，连接 {args.port} @ {args.baud}，设备标识 {args.device_id}")
    try:
        with serial.Serial(args.port, args.baud, timeout=0.2) as connection:
            while True:
                raw = connection.readline()
                if raw:
                    parsed = parse_serial_line(raw.decode("utf-8", errors="ignore"))
                    if parsed:
                        parsed["captured_at_ms"] = int(time.time() * 1000)
                        packets.append(parsed)
                due = time.monotonic() - last_flush >= args.flush_seconds
                if packets and (len(packets) >= args.batch_size or due):
                    try:
                        flush(args.api_url.rstrip("/"), args.device_id, packets, token, args.insecure)
                        print(f"\r已上传 {len(packets)} 条，最近流：{packets[-1]['stream']}   ", end="", flush=True)
                        packets.clear()
                        last_flush = time.monotonic()
                    except urllib.error.URLError as exc:
                        print(f"\n上传失败，保留当前批次等待重试：{exc}")
                        time.sleep(1)
    except KeyboardInterrupt:
        print("\n桥接已停止")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
