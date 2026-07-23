from __future__ import annotations

import json
import os
import shutil
import threading
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jose import JWTError, jwt
from passlib.context import CryptContext
from pydantic import BaseModel, Field

from backend.serial_auto_collector import AutoSerialCollector
from backend.sensors import summarize_spatial, summarize_touch


APP_ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ.get("DATASET_STUDIO_DATA_ROOT", APP_ROOT / "dataset_data"))
PENDING_ROOT = DATA_ROOT / "input" / "pending_classification"
CLASSIFIED_ROOT = DATA_ROOT / "input" / "classified"
LABEL_ROOT = DATA_ROOT / "label"
DATASETS_ROOT = DATA_ROOT / "datasets"
SENSOR_ROOT = DATA_ROOT / "state" / "sensors"
CAPTURE_SESSION_ROOT = DATA_ROOT / "state" / "capture_sessions"
USERS_FILE = Path(os.environ.get("DATASET_STUDIO_USERS_FILE", APP_ROOT / "users.json"))
PRELABEL_SETTINGS_FILE = Path(os.environ.get("DATASET_STUDIO_PRELABEL_SETTINGS_FILE", DATA_ROOT / "state" / "prelabel-settings.json"))

for directory in (PENDING_ROOT, CLASSIFIED_ROOT, LABEL_ROOT, DATASETS_ROOT, SENSOR_ROOT, CAPTURE_SESSION_ROOT):
    directory.mkdir(parents=True, exist_ok=True)

SENSOR_WRITE_LOCK = threading.Lock()
SERIAL_COLLECTOR: AutoSerialCollector | None = None

def load_secret_key() -> str:
    direct_secret = os.environ.get("DATASET_STUDIO_SECRET_KEY")
    if direct_secret:
        return direct_secret
    secret_file = os.environ.get("DATASET_STUDIO_SECRET_KEY_FILE")
    if secret_file:
        path = Path(secret_file)
        try:
            secret = path.read_text(encoding="utf-8").strip()
        except OSError as exc:
            raise RuntimeError(f"无法读取 DATASET_STUDIO_SECRET_KEY_FILE: {path}") from exc
        if not secret:
            raise RuntimeError(f"密钥文件为空: {path}")
        return secret
    return "bangboo-dataset-studio-secret-key-change-in-production"

SECRET_KEY = load_secret_key()
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 1440

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/token")
app = FastAPI(title="邦布数据工坊 API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

LEGACY_DATASET_ID = "legacy"

def get_users() -> dict[str, dict]:
    if not USERS_FILE.exists():
        default_users = {"admin": {"username": "admin", "hashed_password": pwd_context.hash("bangboo123"), "role": "admin"}}
        write_json(USERS_FILE, default_users)
        return default_users
    return json.loads(USERS_FILE.read_text(encoding="utf-8"))

def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)

def create_access_token(data: dict, expires_delta: timedelta | None = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now() + expires_delta
    else:
        expire = datetime.now() + timedelta(minutes=15)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def user_from_token(token: str) -> dict:
    credentials_exception = HTTPException(status_code=401, detail="无法验证凭据", headers={"WWW-Authenticate": "Bearer"})
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception
    users = get_users()
    user = users.get(username)
    if user is None:
        raise credentials_exception
    return user

async def get_current_user(token: Annotated[str, Depends(oauth2_scheme)]) -> dict:
    return user_from_token(token)

class Token(BaseModel):
    access_token: str
    token_type: str
    username: str
    role: str

class TokenData(BaseModel):
    username: str | None = None

class UserCreate(BaseModel):
    username: str
    password: str

class DatasetCreate(BaseModel):
    name: str
    modalities: list[str]
    description: str = ""
    dataset_type: str = "general"

VALID_MODALITIES = {"text", "image", "audio", "video", "touch", "spatial"}
VALID_DATASET_TYPES = {"general", "touch_interaction", "spatial_motion", "safety", "custom"}

def normalize_modalities(values: list[str]) -> list[str]:
    normalized = sorted({value.strip().lower() for value in values if value.strip()})
    if not normalized or any(value not in VALID_MODALITIES for value in normalized):
        raise HTTPException(400, "模态必须从 text、image、audio、video、touch、spatial 中选择")
    return normalized


class SensorPacket(BaseModel):
    stream: str
    device_time_ms: int | None = None
    captured_at_ms: int
    data: dict[str, Any] = Field(default_factory=dict)


class SensorBatch(BaseModel):
    device_id: str
    sent_at_ms: int
    packets: list[SensorPacket]


class CaptureSessionCreate(BaseModel):
    device_id: str = "esp32-com17"
    modalities: list[str] = Field(default_factory=lambda: ["touch", "spatial"])

def ensure_dataset_folders(root: Path) -> None:
    for directory in (root / "input" / "pending_classification", root / "input" / "classified", root / "label"):
        directory.mkdir(parents=True, exist_ok=True)

def dataset_records() -> list[dict[str, Any]]:
    records = [{
        "id": LEGACY_DATASET_ID,
        "name": "历史综合数据集",
        "description": "升级前保存在数据根目录中的图片和音视频样本",
        "modalities": ["audio", "image", "video"],
        "dataset_type": "general",
        "created_at": None,
        "legacy": True,
        "storage_path": ".",
    }]
    if DATASETS_ROOT.exists():
        for directory in DATASETS_ROOT.iterdir():
            manifest = directory / "dataset.json"
            if not directory.is_dir() or not manifest.is_file():
                continue
            try:
                record = json.loads(manifest.read_text(encoding="utf-8"))
                if record.get("id") == directory.name:
                    record.setdefault("dataset_type", "general")
                    records.append(record)
            except (OSError, json.JSONDecodeError):
                continue
    return records

def dataset_record(dataset_id: str) -> dict[str, Any]:
    record = next((item for item in dataset_records() if item["id"] == dataset_id), None)
    if not record:
        raise HTTPException(404, "数据集不存在")
    return record

def dataset_root(dataset_id: str) -> Path:
    dataset_record(dataset_id)
    return DATA_ROOT if dataset_id == LEGACY_DATASET_ID else DATASETS_ROOT / dataset_id


def mark_dataset_updated(dataset_id: str, sample_id: str | None = None, change: str = "sample_saved") -> None:
    if dataset_id == LEGACY_DATASET_ID:
        return
    manifest = DATASETS_ROOT / dataset_id / "dataset.json"
    if not manifest.is_file():
        return
    try:
        record = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    record["updated_at"] = now_iso()
    record["last_change"] = change
    if sample_id:
        record["last_sample_id"] = sample_id
    write_json(manifest, record)

def status_root(dataset_id: str, classified: bool) -> Path:
    return dataset_root(dataset_id) / "input" / ("classified" if classified else "pending_classification")

def label_root(dataset_id: str) -> Path:
    return dataset_root(dataset_id) / "label"

def sample_location(sample_id: str) -> tuple[Path, str] | None:
    for dataset in dataset_records():
        root = DATA_ROOT if dataset["id"] == LEGACY_DATASET_ID else DATASETS_ROOT / dataset["id"]
        for classified in (False, True):
            candidate = root / "input" / ("classified" if classified else "pending_classification") / sample_id
            if candidate.is_dir():
                return candidate, dataset["id"]
    return None

def remove_tree_with_retries(path: Path, attempts: int = 6) -> None:
    last_error: OSError | None = None
    for attempt in range(attempts):
        try:
            shutil.rmtree(path)
            return
        except FileNotFoundError:
            return
        except OSError as exc:
            last_error = exc
            if not path.exists():
                return
            time.sleep(0.2 * (attempt + 1))
    raise HTTPException(500, f"删除失败，请稍后重试：{last_error}")


class SampleUpdate(BaseModel):
    primary_category: str | None = None
    primary_event: str | None = None
    secondary_categories: list[str] = Field(default_factory=list)
    secondary_events: list[str] = Field(default_factory=list)
    environment: str | None = None
    lighting: str | None = None
    person_count: str | None = None
    user_distance: str | None = None
    user_orientation: str | None = None
    gaze_to_robot: str | None = None
    motion_type: str | None = None
    motion_speed: str | None = None
    interaction_target: str | None = None
    contact_type: str | None = None
    touch_area: str | None = None
    touch_pattern: str | None = None
    body_posture: str | None = None
    spatial_state: str | None = None
    speech_intent: str | None = None
    speech_emotion: str | None = None
    risk_type: str | None = None
    input_quality: str | None = None
    temporal_type: str | None = None
    difficulty: str | None = None
    scene_cue: str | None = None
    action_class: str | None = None
    annotation_note: str | None = None
    label_status: str | None = None


CLASSIFICATION_FIELDS = (
    "primary_category", "primary_event", "secondary_categories", "secondary_events",
    "environment", "lighting", "person_count", "user_distance", "user_orientation",
    "gaze_to_robot", "motion_type", "motion_speed", "interaction_target", "contact_type",
    "touch_area", "touch_pattern", "body_posture", "spatial_state",
    "speech_intent", "speech_emotion", "risk_type", "input_quality", "temporal_type",
    "difficulty",
)
LABEL_FIELDS = ("scene_cue", "action_class", "annotation_note")
CANONICAL_SAMPLE_KEYS = (
    "id", "dataset_id", "created_at", "updated_at", "capture_mode", "classification_timing",
    "classification_status", "label_status", "label_source", "prelabel_status",
    "prelabel_review_reason", "prelabel_confidence", "kind", "duration", "media_file",
    "prelabel_output", "prelabel_errors", "prelabel_usage", "prelabel_completed_at",
    "media_type", "modalities", "has_video", "has_audio", "text_content", "speech_text",
    "available_modalities", "modality_presence", "has_touch", "has_spatial",
    "touch_data", "spatial_data", "capture_session_id", "device_id",
    "capture_started_at_ms", "capture_ended_at_ms",
    *CLASSIFICATION_FIELDS, *LABEL_FIELDS, "extra_metadata",
)


def has_annotation_value(value: Any) -> bool:
    if isinstance(value, (list, dict)):
        return bool(value)
    return value is not None and value != ""


def preserve_existing_annotations(raw_output: dict[str, Any], sample: dict[str, Any]) -> dict[str, Any]:
    """Overlay non-empty saved annotations so model output can only fill gaps."""
    combined = dict(raw_output)
    for key in (*CLASSIFICATION_FIELDS, *LABEL_FIELDS):
        if has_annotation_value(sample.get(key)):
            combined[key] = sample[key]
    return combined


def fill_missing_annotations(payload: dict[str, Any], output: dict[str, Any], fields: tuple[str, ...]) -> list[str]:
    """Copy model values only into fields that have no saved user value."""
    filled: list[str] = []
    for key in fields:
        if not has_annotation_value(payload.get(key)) and has_annotation_value(output.get(key)):
            payload[key] = output[key]
            filled.append(key)
    return filled


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def read_metadata(directory: Path) -> dict[str, Any]:
    path = directory / "metadata.json"
    if not path.exists():
        raise HTTPException(500, f"样本元数据缺失: {directory.name}")
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def safe_device_id(value: str) -> str:
    normalized = "".join(character for character in value.strip() if character.isalnum() or character in "-_")
    if not normalized or len(normalized) > 80:
        raise HTTPException(400, "设备标识无效")
    return normalized


def capture_session_path(session_id: str) -> Path:
    return CAPTURE_SESSION_ROOT / f"{session_id}.json"


def load_capture_session(session_id: str) -> dict[str, Any]:
    path = capture_session_path(session_id)
    if not path.is_file():
        raise HTTPException(400, "采集会话不存在或已失效")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(500, "采集会话记录损坏") from exc


def sensor_records(device_id: str, stream: str, started_at_ms: int, ended_at_ms: int) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    device_root = SENSOR_ROOT / safe_device_id(device_id)
    if not device_root.is_dir():
        return records
    for path in device_root.glob(f"*/{stream}.jsonl"):
        try:
            with path.open("r", encoding="utf-8") as source:
                for line in source:
                    try:
                        record = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    aligned = record.get("aligned_at_ms")
                    if isinstance(aligned, int) and started_at_ms <= aligned <= ended_at_ms:
                        records.append(record)
        except OSError:
            continue
    return sorted(records, key=lambda item: item.get("aligned_at_ms", 0))


def attach_sensor_capture(directory: Path, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = payload.get("capture_session_id")
    if not session_id:
        payload["touch_data"] = payload.get("touch_data") if isinstance(payload.get("touch_data"), dict) else None
        payload["spatial_data"] = payload.get("spatial_data") if isinstance(payload.get("spatial_data"), dict) else None
        return payload
    session = load_capture_session(str(session_id))
    if session.get("username") != payload.get("created_by"):
        raise HTTPException(403, "不能使用其他用户的采集会话")
    started_at_ms = int(session["started_at_ms"])
    ended_at_ms = int(payload.get("capture_ended_at_ms") or int(time.time() * 1000))
    if ended_at_ms < started_at_ms:
        raise HTTPException(400, "采集结束时间早于开始时间")
    device_id = safe_device_id(str(session["device_id"]))
    payload["device_id"] = device_id
    payload["capture_started_at_ms"] = started_at_ms
    payload["capture_ended_at_ms"] = ended_at_ms
    declared = set(payload.get("modalities") or [])
    for stream, filename, summarizer in (
        ("touch", "touch.jsonl", summarize_touch),
        ("spatial", "spatial.jsonl", summarize_spatial),
    ):
        records = sensor_records(device_id, stream, started_at_ms, ended_at_ms) if stream in declared else []
        if records:
            with (directory / filename).open("w", encoding="utf-8") as output:
                for record in records:
                    output.write(json.dumps(record, ensure_ascii=False) + "\n")
            payload[f"{stream}_data"] = {"file": filename, "summary": summarizer(records)}
        else:
            payload[f"{stream}_data"] = None
    session.update({"status": "completed", "ended_at_ms": ended_at_ms, "sample_id": payload["id"]})
    write_json(capture_session_path(str(session_id)), session)
    return payload


def normalize_sample_payload(payload: dict[str, Any], dataset_id: str | None = None) -> dict[str, Any]:
    source = dict(payload)
    existing_extra = source.get("extra_metadata")
    extra = dict(existing_extra) if isinstance(existing_extra, dict) else {}
    for key, value in source.items():
        if key not in CANONICAL_SAMPLE_KEYS and key != "media_url":
            extra[key] = value

    modalities = source.get("modalities")
    if not isinstance(modalities, list):
        modalities = []
    modalities = sorted({str(value).strip().lower() for value in modalities if str(value).strip()})
    media_type = source.get("media_type")
    kind = source.get("kind")
    media_file = source.get("media_file")
    touch_data = source.get("touch_data") if isinstance(source.get("touch_data"), dict) else None
    spatial_data = source.get("spatial_data") if isinstance(source.get("spatial_data"), dict) else None
    available = {
        str(value).strip().lower()
        for value in (source.get("available_modalities") or [])
        if str(value).strip().lower() in VALID_MODALITIES
    }
    if str(source.get("text_content") or "").strip():
        available.add("text")
    if media_file and str(media_type or "").startswith("image/"):
        available.add("image")
    if media_file and str(media_type or "").startswith("audio/"):
        available.add("audio")
    if media_file and str(media_type or "").startswith("video/"):
        available.add("video")
        if "audio" in modalities:
            available.add("audio")
    if touch_data:
        available.add("touch")
    if spatial_data:
        available.add("spatial")
    available_modalities = sorted(available)
    modality_presence = {value: (True if value in available else None) for value in modalities}
    has_video = True if "video" in available else None
    has_audio = True if "audio" in available else None
    has_touch = True if "touch" in available else None
    has_spatial = True if "spatial" in available else None

    defaults: dict[str, Any] = {key: None for key in CANONICAL_SAMPLE_KEYS}
    defaults.update({
        "dataset_id": dataset_id or source.get("dataset_id") or LEGACY_DATASET_ID,
        "classification_status": "classified" if source.get("primary_category") else "pending",
        "label_status": "unlabeled",
        "prelabel_status": source.get("prelabel_status") or "not_requested",
        "secondary_categories": [],
        "secondary_events": [],
        "modalities": modalities,
        "available_modalities": available_modalities,
        "modality_presence": modality_presence,
        "has_video": has_video,
        "has_audio": has_audio,
        "has_touch": has_touch,
        "has_spatial": has_spatial,
        "touch_data": touch_data,
        "spatial_data": spatial_data,
        "kind": kind,
        "extra_metadata": extra,
    })
    for key in CANONICAL_SAMPLE_KEYS:
        if key in source and key != "extra_metadata":
            defaults[key] = source[key]
    defaults["dataset_id"] = dataset_id or defaults["dataset_id"] or LEGACY_DATASET_ID
    defaults["modalities"] = modalities
    defaults["has_video"] = has_video
    defaults["has_audio"] = has_audio
    defaults["has_touch"] = has_touch
    defaults["has_spatial"] = has_spatial
    defaults["touch_data"] = touch_data
    defaults["spatial_data"] = spatial_data
    defaults["available_modalities"] = available_modalities
    defaults["modality_presence"] = modality_presence
    defaults["extra_metadata"] = extra
    defaults["secondary_categories"] = list(defaults.get("secondary_categories") or [])
    defaults["secondary_events"] = list(defaults.get("secondary_events") or [])

    if not defaults.get("primary_category"):
        defaults["classification_status"] = "pending"
        defaults["scene_cue"] = None
        defaults["action_class"] = None
        defaults["annotation_note"] = None
        defaults["label_status"] = "unlabeled"
        defaults["label_source"] = None
    else:
        defaults["classification_status"] = "classified"
        if defaults.get("scene_cue") and defaults.get("action_class"):
            defaults["label_status"] = "labeled"
        elif defaults.get("label_status") != "labeled":
            defaults["label_status"] = "unlabeled"
    return defaults


def label_payload(sample: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": sample["id"],
        "dataset_id": sample.get("dataset_id") or LEGACY_DATASET_ID,
        "scene_cue": sample.get("scene_cue"),
        "action_class": sample.get("action_class"),
        "annotation_note": sample.get("annotation_note") or "",
        "label_status": "labeled",
        "label_source": sample.get("label_source"),
        "updated_at": sample.get("updated_at"),
    }


def migrate_existing_metadata() -> dict[str, int]:
    scanned = 0
    changed = 0
    for dataset in dataset_records():
        root = DATA_ROOT if dataset["id"] == LEGACY_DATASET_ID else DATASETS_ROOT / dataset["id"]
        for folder in (root / "input" / "pending_classification", root / "input" / "classified"):
            if not folder.is_dir():
                continue
            for directory in folder.iterdir():
                path = directory / "metadata.json"
                if not directory.is_dir() or not path.is_file():
                    continue
                scanned += 1
                original = json.loads(path.read_text(encoding="utf-8"))
                normalized = normalize_sample_payload(original, dataset["id"])
                if original != normalized:
                    write_json(path, normalized)
                    changed += 1
    return {"scanned": scanned, "changed": changed}


def read_prelabel_settings() -> dict[str, Any]:
    defaults = {"enabled": True, "confidence_threshold": 0.90, "updated_at": None}
    if not PRELABEL_SETTINGS_FILE.is_file():
        return defaults
    try:
        stored = json.loads(PRELABEL_SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return defaults
    return {**defaults, **stored}


def write_prelabel_settings(settings: dict[str, Any]) -> dict[str, Any]:
    normalized = read_prelabel_settings()
    normalized.update(settings)
    write_json(PRELABEL_SETTINGS_FILE, normalized)
    return normalized


def serialize(directory: Path, dataset_id: str | None = None) -> dict[str, Any]:
    metadata = normalize_sample_payload(read_metadata(directory), dataset_id)
    metadata.setdefault("dataset_id", dataset_id or LEGACY_DATASET_ID)
    metadata.setdefault("modalities", ["video", "audio"] if (metadata.get("media_type") or "").startswith("video") else ["image"])
    media_name = metadata.get("media_file")
    metadata["media_url"] = f"/api/samples/{metadata['id']}/media" if media_name else None
    return metadata


def serialized_samples(root: Path, dataset_id: str = LEGACY_DATASET_ID) -> list[dict[str, Any]]:
    samples: list[dict[str, Any]] = []
    for directory in root.iterdir():
        if not directory.is_dir() or not (directory / "metadata.json").is_file():
            continue
        try:
            samples.append(serialize(directory, dataset_id))
        except (FileNotFoundError, json.JSONDecodeError):
            continue
    return samples


def all_samples(status: str | None = None) -> list[dict[str, Any]]:
    samples: list[dict[str, Any]] = []
    for dataset in dataset_records():
        root = DATA_ROOT if dataset["id"] == LEGACY_DATASET_ID else DATASETS_ROOT / dataset["id"]
        if status in (None, "pending"):
            samples.extend(serialized_samples(root / "input" / "pending_classification", dataset["id"]))
        if status in (None, "classified"):
            samples.extend(serialized_samples(root / "input" / "classified", dataset["id"]))
    return samples


@app.post("/api/token", response_model=Token)
async def login_for_access_token(form_data: Annotated[OAuth2PasswordRequestForm, Depends()]) -> Token:
    users = get_users()
    user = users.get(form_data.username)
    if not user or not verify_password(form_data.password, user["hashed_password"]):
        raise HTTPException(status_code=401, detail="用户名或密码错误", headers={"WWW-Authenticate": "Bearer"})
    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(data={"sub": user["username"]}, expires_delta=access_token_expires)
    return Token(access_token=access_token, token_type="bearer", username=user["username"], role=user["role"])


@app.post("/api/register")
async def register_user(user: UserCreate) -> dict[str, str]:
    users = get_users()
    if user.username in users:
        raise HTTPException(status_code=400, detail="用户名已存在")
    if len(user.username) < 3:
        raise HTTPException(status_code=400, detail="用户名至少需要3个字符")
    if len(user.password) < 6:
        raise HTTPException(status_code=400, detail="密码至少需要6个字符")
    users[user.username] = {"username": user.username, "hashed_password": pwd_context.hash(user.password), "role": "user"}
    write_json(USERS_FILE, users)
    return {"message": "注册成功，请登录"}


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "data_root": str(DATA_ROOT)}


def store_sensor_batch(batch: SensorBatch, uploader: str) -> dict[str, Any]:
    device_id = safe_device_id(batch.device_id)
    if len(batch.packets) > 2000:
        raise HTTPException(400, "单批传感器数据过多")
    received_at_ms = int(time.time() * 1000)
    clock_offset_ms = received_at_ms - int(batch.sent_at_ms)
    accepted = 0
    latest: dict[str, Any] = {}
    with SENSOR_WRITE_LOCK:
        for packet in batch.packets:
            if packet.stream not in {"touch", "spatial"}:
                continue
            aligned_at_ms = int(packet.captured_at_ms) + clock_offset_ms
            record = {
                "device_id": device_id,
                "stream": packet.stream,
                "device_time_ms": packet.device_time_ms,
                "captured_at_ms": int(packet.captured_at_ms),
                "aligned_at_ms": aligned_at_ms,
                "received_at_ms": received_at_ms,
                "data": packet.data,
            }
            day = datetime.fromtimestamp(aligned_at_ms / 1000).astimezone().date().isoformat()
            path = SENSOR_ROOT / device_id / day / f"{packet.stream}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as output:
                output.write(json.dumps(record, ensure_ascii=False) + "\n")
            latest[packet.stream] = record
            accepted += 1
        status = {
            "device_id": device_id,
            "last_seen_at_ms": received_at_ms,
            "last_seen_at": now_iso(),
            "last_uploader": uploader,
            "latest": latest,
        }
        write_json(SENSOR_ROOT / device_id / "status.json", status)
    return {"accepted": accepted, "device_id": device_id, "clock_offset_ms": clock_offset_ms}


@app.post("/api/sensors/ingest")
def ingest_sensors(batch: SensorBatch, current_user: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    return store_sensor_batch(batch, current_user["username"])


def receive_auto_serial_packets(port: str, packets: list[dict[str, Any]]) -> None:
    now_ms = int(time.time() * 1000)
    batch = SensorBatch(
        device_id=f"esp32-{port.lower()}",
        sent_at_ms=now_ms,
        packets=packets,
    )
    store_sensor_batch(batch, "serial-auto")


@app.on_event("startup")
def start_auto_serial_collector() -> None:
    global SERIAL_COLLECTOR
    enabled = os.getenv("DATASET_STUDIO_SERIAL_AUTO", "1").strip().lower() not in {"0", "false", "no", "off"}
    if not enabled:
        return
    if SERIAL_COLLECTOR and SERIAL_COLLECTOR.thread and SERIAL_COLLECTOR.thread.is_alive():
        return
    SERIAL_COLLECTOR = AutoSerialCollector(receive_auto_serial_packets)
    SERIAL_COLLECTOR.start()


@app.on_event("shutdown")
def stop_auto_serial_collector() -> None:
    global SERIAL_COLLECTOR
    if SERIAL_COLLECTOR:
        SERIAL_COLLECTOR.stop()
        SERIAL_COLLECTOR = None


@app.get("/api/sensors/devices")
def sensor_devices(_: Annotated[dict, Depends(get_current_user)]) -> list[dict[str, Any]]:
    now_ms = int(time.time() * 1000)
    devices: list[dict[str, Any]] = []
    for path in SENSOR_ROOT.glob("*/status.json"):
        try:
            status = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        age_ms = max(0, now_ms - int(status.get("last_seen_at_ms") or 0))
        status["age_ms"] = age_ms
        status["online"] = age_ms <= 5000
        devices.append(status)
    return sorted(devices, key=lambda item: item.get("last_seen_at_ms", 0), reverse=True)


@app.post("/api/capture-sessions", status_code=201)
def create_capture_session(
    payload: CaptureSessionCreate,
    current_user: Annotated[dict, Depends(get_current_user)],
) -> dict[str, Any]:
    modalities = normalize_modalities(payload.modalities)
    sensor_modalities = [value for value in modalities if value in {"touch", "spatial"}]
    if not sensor_modalities:
        raise HTTPException(400, "采集会话至少需要 touch 或 spatial 模态")
    session_id = "CS-" + datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
    session = {
        "id": session_id,
        "device_id": safe_device_id(payload.device_id),
        "modalities": sensor_modalities,
        "username": current_user["username"],
        "status": "recording",
        "started_at_ms": int(time.time() * 1000),
        "created_at": now_iso(),
    }
    write_json(capture_session_path(session_id), session)
    return session


@app.get("/api/storage")
def storage_status(_: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    samples = all_samples()
    pending_count = sum(1 for metadata in samples if not metadata.get("primary_category"))
    classified_metadata = [metadata for metadata in samples if metadata.get("primary_category")]
    labeled_count = sum(1 for metadata in classified_metadata if metadata.get("label_status") == "labeled")
    unlabeled_count = len(classified_metadata) - labeled_count
    return {
        "data_root": str(DATA_ROOT),
        "storage_type": os.environ.get("DATASET_STUDIO_STORAGE_LABEL") or "本地存储",
        "writable": os.access(DATA_ROOT, os.W_OK),
        "folders": {
            "pending_classification": pending_count,
            "classified_unlabeled": unlabeled_count,
            "classified_labeled": labeled_count,
        },
    }


@app.get("/api/datasets")
def list_datasets(_: Annotated[dict, Depends(get_current_user)]) -> list[dict[str, Any]]:
    samples = all_samples()
    result = []
    for dataset in dataset_records():
        record = dict(dataset)
        record["sample_count"] = sum(1 for sample in samples if sample.get("dataset_id") == dataset["id"])
        result.append(record)
    return result


@app.post("/api/datasets", status_code=201)
def create_dataset(payload: DatasetCreate, _: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    name = payload.name.strip()
    if not name:
        raise HTTPException(400, "数据集名称不能为空")
    if len(name) > 80:
        raise HTTPException(400, "数据集名称不能超过 80 个字符")
    modalities = normalize_modalities(payload.modalities)
    dataset_type = payload.dataset_type.strip().lower()
    if dataset_type not in VALID_DATASET_TYPES:
        raise HTTPException(400, "不支持的数据集类型")
    dataset_id = datetime.now().strftime("DS-%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
    root = DATASETS_ROOT / dataset_id
    root.mkdir(parents=True, exist_ok=False)
    ensure_dataset_folders(root)
    record = {
        "id": dataset_id,
        "name": name,
        "description": payload.description.strip(),
        "modalities": modalities,
        "dataset_type": dataset_type,
        "created_at": now_iso(),
        "updated_at": now_iso(),
        "legacy": False,
        "storage_path": f"datasets/{dataset_id}",
    }
    write_json(root / "dataset.json", record)
    return {**record, "sample_count": 0}


@app.get("/api/samples")
def list_samples(
    _: Annotated[dict, Depends(get_current_user)],
    status: str | None = None,
    dataset_id: str | None = None,
) -> list[dict[str, Any]]:
    samples = all_samples(status)
    if dataset_id:
        dataset_record(dataset_id)
        samples = [sample for sample in samples if sample.get("dataset_id") == dataset_id]
    return sorted(samples, key=lambda item: item.get("created_at", ""), reverse=True)


@app.post("/api/samples")
async def create_sample(
    media: UploadFile | None = File(None),
    metadata: str = Form("{}"),
    current_user: Annotated[dict, Depends(get_current_user)] = None,
) -> dict[str, Any]:
    try:
        supplied = json.loads(metadata)
    except json.JSONDecodeError as exc:
        raise HTTPException(400, "metadata 不是有效 JSON") from exc

    target_dataset_id = supplied.get("dataset_id") or LEGACY_DATASET_ID
    target_dataset = dataset_record(target_dataset_id)
    modalities = normalize_modalities(supplied.get("modalities") or [])
    if modalities != normalize_modalities(target_dataset["modalities"]):
        raise HTTPException(400, "采集模态与所选数据集不一致")
    if media is None and not str(supplied.get("text_content", "")).strip() and not supplied.get("capture_session_id"):
        raise HTTPException(400, "必须提交媒体文件或文字内容")

    sample_id = datetime.now().strftime("BB-%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
    classified = bool(supplied.get("primary_category"))
    directory = status_root(target_dataset_id, classified) / sample_id
    directory.mkdir(parents=True, exist_ok=False)
    media_name = None
    media_type = None
    if media is not None:
        suffix = Path(media.filename or "capture.bin").suffix.lower() or ".bin"
        media_name = f"media{suffix}"
        media_type = media.content_type or "application/octet-stream"
        with (directory / media_name).open("wb") as output:
            shutil.copyfileobj(media.file, output)

    payload = {
        **supplied,
        "id": sample_id,
        "created_at": now_iso(),
        "updated_at": now_iso(),
        "created_by": current_user["username"],
        "classification_status": "classified" if classified else "pending",
        "label_status": "unlabeled",
        "media_file": media_name,
        "media_type": media_type,
        "dataset_id": target_dataset_id,
        "modalities": modalities,
    }
    try:
        payload = attach_sensor_capture(directory, payload)
        payload = normalize_sample_payload(payload, target_dataset_id)
        write_json(directory / "metadata.json", payload)
        mark_dataset_updated(target_dataset_id, sample_id)
    except Exception:
        remove_tree_with_retries(directory)
        raise
    return serialize(directory, target_dataset_id)


@app.get("/api/samples/{sample_id}")
def get_sample(sample_id: str, _: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    location = sample_location(sample_id)
    if not location:
        raise HTTPException(404, "样本不存在")
    directory, dataset_id = location
    return serialize(directory, dataset_id)


@app.get("/api/samples/{sample_id}/media")
def get_media(
    sample_id: str,
    access_token: str | None = None,
    authorization: Annotated[str | None, Header()] = None,
) -> FileResponse:
    token = access_token
    if not token and authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="无法验证凭据", headers={"WWW-Authenticate": "Bearer"})
    user_from_token(token)
    location = sample_location(sample_id)
    if not location:
        raise HTTPException(404, "样本不存在")
    directory, _ = location
    metadata = read_metadata(directory)
    media_path = directory / metadata["media_file"]
    if not media_path.is_file():
        raise HTTPException(404, "媒体文件不存在")
    return FileResponse(
        media_path,
        media_type=metadata.get("media_type"),
        filename=media_path.name,
        content_disposition_type="inline",
        headers={"Cache-Control": "private, no-store"},
    )


@app.patch("/api/samples/{sample_id}")
def update_sample(sample_id: str, update: SampleUpdate, _: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    location = sample_location(sample_id)
    if not location:
        raise HTTPException(404, "样本不存在")
    directory, dataset_id = location
    payload = read_metadata(directory)
    changes = update.model_dump(exclude_unset=True)
    payload.update(changes)
    payload["updated_at"] = now_iso()

    should_classify = bool(payload.get("primary_category"))
    if should_classify:
        payload["classification_status"] = "classified"
        if directory.parent.name == "pending_classification":
            target = status_root(dataset_id, True) / sample_id
            shutil.move(str(directory), str(target))
            directory = target
    else:
        payload["classification_status"] = "pending"
        if directory.parent.name == "classified":
            target = status_root(dataset_id, False) / sample_id
            shutil.move(str(directory), str(target))
            directory = target

    payload = normalize_sample_payload(payload, dataset_id)
    write_json(directory / "metadata.json", payload)
    mark_dataset_updated(dataset_id, sample_id)
    if payload.get("scene_cue") and payload.get("action_class"):
        label = {
            "id": sample_id,
            "scene_cue": payload["scene_cue"],
            "action_class": payload["action_class"],
            "annotation_note": payload.get("annotation_note", ""),
            "label_status": payload.get("label_status", "labeled"),
            "updated_at": payload["updated_at"],
        }
        write_json(label_root(dataset_id) / f"{sample_id}.json", label)
    return serialize(directory, dataset_id)


@app.delete("/api/samples/{sample_id}")
def delete_sample(sample_id: str, _: Annotated[dict, Depends(get_current_user)]) -> dict[str, bool]:
    location = sample_location(sample_id)
    if not location:
        raise HTTPException(404, "样本不存在")
    directory, dataset_id = location
    remove_tree_with_retries(directory)
    label_path = label_root(dataset_id) / f"{sample_id}.json"
    if label_path.exists():
        try:
            label_path.unlink()
        except FileNotFoundError:
            pass
    mark_dataset_updated(dataset_id, change="sample_deleted")
    return {"deleted": True}


try:
    from annotation.prelabel import load_provider_settings, media_inputs, call_model, validate_output, empty_output, extract_speech
    PRELABEL_AVAILABLE = True
except ImportError:
    PRELABEL_AVAILABLE = False


@app.get("/api/prelabel/config")
def prelabel_config(_: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    if not PRELABEL_AVAILABLE:
        return {"available": False, "message": "预标注模块未安装"}
    settings = load_provider_settings(APP_ROOT)
    return {
        "available": True,
        "configured": settings.configured,
        "model": settings.model,
        "max_frames": settings.max_frames,
        **read_prelabel_settings(),
    }


def _process_prelabel_sample(sample_id: str) -> dict[str, Any]:
    location = sample_location(sample_id)
    if not location:
        raise HTTPException(404, "样本不存在")
    directory, dataset_id = location
    metadata = normalize_sample_payload(read_metadata(directory), dataset_id)
    settings = load_provider_settings(APP_ROOT)
    if not settings.configured:
        raise HTTPException(400, "预标注 API Key 未配置")

    images, frame_numbers = media_inputs(directory, metadata, settings.max_frames)
    speech_text = extract_speech(directory, metadata)
    if speech_text:
        metadata["speech_text"] = speech_text
        modalities = list(metadata.get("modalities") or [])
        if "speech" not in modalities:
            modalities.append("speech")
        metadata["modalities"] = modalities

    raw_output, usage = call_model(settings, metadata, images, frame_numbers)
    # User-entered values are authoritative. Overlay them before validation so a
    # generated second-level event cannot be saved under an incompatible locked
    # first-level category.
    candidate_output = preserve_existing_annotations(raw_output, metadata)
    output, errors, effective_confidence = validate_output(candidate_output)
    threshold = float(read_prelabel_settings().get("confidence_threshold", 0.90))
    payload = metadata.copy()
    payload["updated_at"] = now_iso()
    payload["prelabel_confidence"] = effective_confidence
    payload["prelabel_output"] = output
    payload["prelabel_errors"] = errors
    payload["prelabel_usage"] = usage
    payload["prelabel_completed_at"] = now_iso()

    if errors:
        payload["prelabel_status"] = "review_required"
        payload["prelabel_review_reason"] = "schema_invalid:" + ",".join(errors)
        write_json(directory / "metadata.json", normalize_sample_payload(payload, dataset_id))
        mark_dataset_updated(dataset_id, sample_id, "prelabel_review")
        return {
            "status": "needs_review",
            "sample_id": sample_id,
            "confidence": effective_confidence,
            "output": output,
            "errors": errors,
            "usage": usage,
        }

    fill_missing_annotations(payload, output, CLASSIFICATION_FIELDS)
    payload["classification_status"] = "classified" if payload.get("primary_category") else "pending"

    auto_accept = effective_confidence is not None and effective_confidence >= threshold
    if auto_accept:
        fill_missing_annotations(payload, output, LABEL_FIELDS)
        payload["label_status"] = "labeled"
        payload["label_source"] = "model"
        payload["prelabel_status"] = "auto_accepted"
        payload["prelabel_review_reason"] = None
    else:
        # Do not erase partial annotations already saved by a user. Model label
        # fields are not accepted when the result is below the threshold.
        payload["label_status"] = "labeled" if payload.get("scene_cue") and payload.get("action_class") else "unlabeled"
        if payload["label_status"] != "labeled" and not any(has_annotation_value(payload.get(key)) for key in LABEL_FIELDS):
            payload["label_source"] = None
        payload["prelabel_status"] = "review_required"
        payload["prelabel_review_reason"] = "low_confidence"

    payload = normalize_sample_payload(payload, dataset_id)
    if payload.get("primary_category") and directory.parent.name == "pending_classification":
        target = status_root(dataset_id, True) / sample_id
        shutil.move(str(directory), str(target))
        directory = target
    write_json(directory / "metadata.json", payload)
    mark_dataset_updated(dataset_id, sample_id, "prelabel_saved")

    label_path = label_root(dataset_id) / f"{sample_id}.json"
    if auto_accept:
        write_json(label_path, label_payload(payload))
    elif label_path.exists():
        label_path.unlink()

    return {
        "status": "auto_accepted" if auto_accept else "needs_review",
        "sample_id": sample_id,
        "confidence": effective_confidence,
        "output": output,
        "errors": errors,
        "usage": usage,
    }


@app.post("/api/prelabel/sample/{sample_id}")
def prelabel_sample(sample_id: str, _: Annotated[dict, Depends(get_current_user)]) -> dict[str, Any]:
    if not PRELABEL_AVAILABLE:
        raise HTTPException(503, "预标注模块未安装")
    try:
        return _process_prelabel_sample(sample_id)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
