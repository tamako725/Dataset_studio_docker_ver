from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Callable
from typing import Any

from backend.sensors import parse_serial_line


LOGGER = logging.getLogger("dataset-studio.serial")
PacketCallback = Callable[[str, list[dict[str, Any]]], None]


class AutoSerialCollector:
    """Discover USB serial sensors and forward only recognized Dataset Studio packets."""

    def __init__(self, callback: PacketCallback, baud: int = 115200) -> None:
        self.callback = callback
        self.baud = baud
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        self.active_port: str | None = None
        self.last_error: str | None = None

    def start(self) -> None:
        if self.thread and self.thread.is_alive():
            return
        self.stop_event.clear()
        self.thread = threading.Thread(target=self._run, name="dataset-studio-serial", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=2)

    def _candidate_ports(self) -> list[str]:
        configured = os.getenv("DATASET_STUDIO_SERIAL_PORT", "").strip()
        if configured:
            return [configured]
        from serial.tools import list_ports

        candidates = []
        for info in list_ports.comports():
            description = str(info.description or "").lower()
            hwid = str(info.hwid or "").lower()
            is_usb = "usb" in description or "usb" in hwid or bool(info.vid)
            is_bluetooth = "bthenum" in hwid or "bluetooth" in description or "蓝牙" in description
            if is_usb and not is_bluetooth:
                candidates.append(info.device)
        return candidates

    def _run(self) -> None:
        try:
            import serial
        except ImportError:
            self.last_error = "pyserial_not_installed"
            LOGGER.warning("Automatic serial collection disabled: pyserial is not installed")
            return

        while not self.stop_event.is_set():
            candidates = self._candidate_ports()
            if not candidates:
                self.stop_event.wait(2)
                continue
            for port in candidates:
                if self.stop_event.is_set():
                    break
                try:
                    self._consume_port(serial, port)
                except (OSError, serial.SerialException) as exc:
                    self.last_error = f"{port}: {exc}"
                    self.active_port = None
                except Exception as exc:
                    self.last_error = f"{port}: collector_error: {exc}"
                    self.active_port = None
                    LOGGER.exception("Automatic serial collector failed on %s", port)
            self.stop_event.wait(1)

    def _consume_port(self, serial_module: Any, port: str) -> None:
        with serial_module.Serial(port, self.baud, timeout=0.25) as connection:
            try:
                connection.dtr = False
                connection.rts = False
            except (OSError, serial_module.SerialException):
                pass
            discovery_deadline = time.monotonic() + 4
            last_packet_at = time.monotonic()
            last_flush_at = time.monotonic()
            recognized = False
            packets: list[dict[str, Any]] = []

            while not self.stop_event.is_set():
                raw = connection.readline()
                if raw:
                    parsed = parse_serial_line(raw.decode("utf-8", errors="ignore"))
                    if parsed:
                        if not recognized:
                            LOGGER.info("Recognized Dataset Studio ESP32 sensor on %s", port)
                        recognized = True
                        self.active_port = port
                        self.last_error = None
                        last_packet_at = time.monotonic()
                        parsed["captured_at_ms"] = int(time.time() * 1000)
                        packets.append(parsed)

                now = time.monotonic()
                if not recognized and now >= discovery_deadline:
                    return
                if recognized and now - last_packet_at >= 5:
                    return
                if packets and (len(packets) >= 25 or now - last_flush_at >= 0.5):
                    self.callback(port, packets)
                    packets = []
                    last_flush_at = now

            if packets:
                self.callback(port, packets)
