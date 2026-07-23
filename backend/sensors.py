from __future__ import annotations

import math
import re
from typing import Any


PRESSURE_LINE_RE = re.compile(
    r"^(?:PRESSURE|STATE|BOOT)\s+t=(?P<t>\d+)\s+stable_mask=(?P<stable>\d+)\s+"
    r"raw_mask=(?P<raw>\d+)\s+1=(?P<c1>[01])\s+2=(?P<c2>[01])\s+3=(?P<c3>[01])"
)
IMU_LINE_RE = re.compile(
    r"^IMU\s+t=(?P<t>\d+)\s+roll=(?P<roll>-?\d+(?:\.\d+)?)\s+"
    r"pitch=(?P<pitch>-?\d+(?:\.\d+)?)\s+yaw=(?P<yaw>-?\d+(?:\.\d+)?)\s+"
    r"ax=(?P<ax>-?\d+(?:\.\d+)?)\s+ay=(?P<ay>-?\d+(?:\.\d+)?)\s+"
    r"az=(?P<az>-?\d+(?:\.\d+)?)\s+gx=(?P<gx>-?\d+(?:\.\d+)?)\s+"
    r"gy=(?P<gy>-?\d+(?:\.\d+)?)\s+gz=(?P<gz>-?\d+(?:\.\d+)?)"
)

TOUCH_CHANNEL_AREAS = {"1": "head", "2": "hand", "3": "belly"}
TOUCH_AREA_LABELS = {"head": "头部", "hand": "手部", "belly": "肚子"}


def parse_serial_line(line: str) -> dict[str, Any] | None:
    text = line.strip()
    pressure = PRESSURE_LINE_RE.match(text)
    if pressure:
        channels = {
            "1": pressure.group("c1") == "1",
            "2": pressure.group("c2") == "1",
            "3": pressure.group("c3") == "1",
        }
        active_areas = [TOUCH_CHANNEL_AREAS[key] for key, active in channels.items() if active]
        return {
            "stream": "touch",
            "device_time_ms": int(pressure.group("t")),
            "data": {
                "stable_mask": int(pressure.group("stable")),
                "raw_mask": int(pressure.group("raw")),
                "channels": channels,
                "channel_areas": TOUCH_CHANNEL_AREAS,
                "active_areas": active_areas,
            },
        }

    imu = IMU_LINE_RE.match(text)
    if imu:
        return {
            "stream": "spatial",
            "device_time_ms": int(imu.group("t")),
            "data": {
                key: float(imu.group(key))
                for key in ("roll", "pitch", "yaw", "ax", "ay", "az", "gx", "gy", "gz")
            },
        }
    return None


def summarize_touch(records: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not records:
        return None
    active_channels: set[str] = set()
    active_areas: set[str] = set()
    area_event_counts = {area: 0 for area in TOUCH_AREA_LABELS}
    previous_by_area = {area: False for area in TOUCH_AREA_LABELS}
    active_sample_count = 0
    max_simultaneous_channels = 0
    event_count = 0
    previous_active = False
    for record in records:
        channels = (record.get("data") or {}).get("channels") or {}
        current_active = any(bool(value) for value in channels.values())
        current_areas = {
            TOUCH_CHANNEL_AREAS[str(key)]
            for key, value in channels.items()
            if value and str(key) in TOUCH_CHANNEL_AREAS
        }
        if current_active:
            active_sample_count += 1
        max_simultaneous_channels = max(max_simultaneous_channels, len(current_areas))
        active_channels.update(str(key) for key, value in channels.items() if value)
        active_areas.update(current_areas)
        for area in area_event_counts:
            is_active = area in current_areas
            if is_active and not previous_by_area[area]:
                area_event_counts[area] += 1
            previous_by_area[area] = is_active
        if current_active and not previous_active:
            event_count += 1
        previous_active = current_active
    return {
        "sample_count": len(records),
        "event_count": event_count,
        "active_channels": sorted(active_channels),
        "channel_areas": TOUCH_CHANNEL_AREAS,
        "active_areas": sorted(active_areas),
        "active_area_labels": [TOUCH_AREA_LABELS[area] for area in sorted(active_areas)],
        "area_event_counts": area_event_counts,
        "active_sample_count": active_sample_count,
        "max_simultaneous_channels": max_simultaneous_channels,
        "started_at_ms": records[0].get("aligned_at_ms"),
        "ended_at_ms": records[-1].get("aligned_at_ms"),
    }


def _magnitude(data: dict[str, Any], keys: tuple[str, str, str]) -> float:
    values = [float(data.get(key) or 0.0) for key in keys]
    return math.sqrt(sum(value * value for value in values))


def _posture(roll: float, pitch: float) -> str:
    maximum = max(abs(roll), abs(pitch))
    if maximum <= 30:
        return "upright"
    if maximum <= 60:
        return "tilted"
    return "lying"


def summarize_spatial(records: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not records:
        return None
    values = [record.get("data") or {} for record in records]
    accel = [_magnitude(value, ("ax", "ay", "az")) for value in values]
    gyro = [_magnitude(value, ("gx", "gy", "gz")) for value in values]
    max_accel = max(accel, default=0.0)
    min_accel = min(accel, default=0.0)
    max_gyro = max(gyro, default=0.0)
    if min_accel < 0.3 and max_accel > 2.0:
        motion_state = "fall_candidate"
    elif max_accel > 2.0:
        motion_state = "impact"
    elif max_gyro > 80.0:
        motion_state = "shaking"
    elif max_gyro > 15.0:
        motion_state = "moving"
    else:
        motion_state = "stationary"
    last = values[-1]
    return {
        "sample_count": len(records),
        "started_at_ms": records[0].get("aligned_at_ms"),
        "ended_at_ms": records[-1].get("aligned_at_ms"),
        "start_orientation": {key: values[0].get(key) for key in ("roll", "pitch", "yaw")},
        "end_orientation": {key: last.get(key) for key in ("roll", "pitch", "yaw")},
        "max_accel_g": round(max_accel, 4),
        "min_accel_g": round(min_accel, 4),
        "max_gyro_dps": round(max_gyro, 4),
        "body_posture": _posture(float(last.get("roll") or 0), float(last.get("pitch") or 0)),
        "motion_state": motion_state,
        "position_xyz": None,
        "position_note": "IMU 不提供可靠的绝对空间坐标",
    }
