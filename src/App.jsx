import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { WebSerialBridge } from './webSerialBridge.js'

const categories = [
  { id: 'idle', code: 'S0', name: '无人 / 待机', hint: '空场景或安静待机', tone: '#7d8791' },
  { id: 'passive_person', code: 'S1', name: '有人未互动', hint: '出现、经过、普通停留', tone: '#547891' },
  { id: 'non_contact_interaction', code: 'S2', name: '非接触互动', hint: '靠近、注视、挥手、展示', tone: '#875fa1' },
  { id: 'speech_interaction', code: 'S3', name: '语音互动', hint: '呼唤、提问、指令、表达', tone: '#467e74' },
  { id: 'physical_contact', code: 'S4', name: '物理接触', hint: '抚摸、托举、拍打、移动', tone: '#b77650' },
  { id: 'environment_event', code: 'S5', name: '环境事件', hint: '声音、光线、物体变化', tone: '#6f7650' },
  { id: 'risk_or_unclear', code: 'S6', name: '风险 / 不可判定', hint: '摔落、遮挡、模糊、异常', tone: '#a84f55' },
]

const API_URL = import.meta.env.VITE_API_URL || '/api'
const modalityOptions = [
  { id: 'text', name: '文字', hint: '文本、指令或描述' },
  { id: 'image', name: '图像', hint: '拍照或单帧图像' },
  { id: 'audio', name: '语音', hint: '麦克风声音' },
  { id: 'video', name: '视频', hint: '连续画面' },
  { id: 'touch', name: '触觉', hint: 'ESP32 压力/接触' },
  { id: 'spatial', name: '空间姿态', hint: 'ESP32 IMU 姿态与运动' },
]
const datasetTypes = [
  { id: 'general', name: '通用多模态' },
  { id: 'touch_interaction', name: '触觉互动' },
  { id: 'spatial_motion', name: '空间姿态 / 运动' },
  { id: 'safety', name: '安全与异常' },
  { id: 'custom', name: '自定义任务' },
]
const touchAreaLabels = { head: '头部', hand: '手部', belly: '肚子', multiple: '多个部位', unknown: '未知' }
const touchChannelAreas = { 1: 'head', 2: 'hand', 3: 'belly' }
const sameModalities = (a = [], b = []) => [...a].sort().join('|') === [...b].sort().join('|')
const modalityName = (values = []) => values.map((value) => modalityOptions.find((option) => option.id === value)?.name || value).join(' + ')

const eventsByCategory = {
  idle: ['空房间静止', '背景轻微运动', '普通环境声音', '摄像头关闭', '长时间待机'],
  passive_person: ['普通坐立', '从画面经过', '低头看手机', '背对或侧对', '与他人交谈', '刚进入画面', '近处停留但未互动'],
  non_contact_interaction: ['平缓靠近', '快速靠近', '俯身注视', '持续注视', '挥手', '招手', '指向邦布', '指向环境目标', '展示物品', '友好逗弄'],
  speech_interaction: ['呼唤', '问候', '表扬', '提问', '普通指令', '急迫指令', '停止指令', '告别', '寻求安慰', '情绪表达', '环境人声'],
  physical_contact: ['轻摸头部', '轻碰身体', '持续抚摸', '抱住', '平稳托举', '安抚式触摸', '戳', '拍', '突然抓起', '晃动', '遮挡传感器', '推动或拖动'],
  environment_event: ['敲门', '物体掉落', '脚步声', '手机铃声', '音乐或电视人声', '突发巨响', '灯光变化', '门开关', '物体移动', '小动物经过', '屏幕或镜中人物'],
  risk_or_unclear: ['即将摔落', '严重碰撞', '卡住', '强行拉扯', '电机异常', '过热', '黑屏', '严重模糊', '过曝或欠曝', '部分遮挡', '完全遮挡', '音画矛盾'],
}

const metadataOptions = {
  environment: ['卧室', '客厅', '办公室', '走廊', '户外', '其他'],
  lighting: ['正常', '低照度', '强光', '逆光', '明暗变化'],
  person_count: ['0', '1', '多人'],
  user_distance: ['远', '中', '近', '不适用'],
  user_orientation: ['正面', '侧面', '背面', '不确定', '不适用'],
  gaze_to_robot: ['是', '否', '不确定', '不适用'],
  motion_speed: ['静止', '慢', '正常', '快', '不适用'],
  interaction_target: ['邦布', '其他对象', '不确定', '不适用'],
  contact_type: ['无', '温和', '突然', '不确定'],
  touch_area: ['head', 'hand', 'belly', 'multiple', 'unknown', 'not_applicable'],
  touch_pattern: ['none', 'tap', 'pat', 'hold', 'stroke', 'hug', 'poke', 'unknown'],
  body_posture: ['upright', 'tilted', 'lying', 'unknown', 'not_applicable'],
  spatial_state: ['stationary', 'moving', 'shaking', 'impact', 'fall_candidate', 'unknown'],
  motion_type: ['静止', '平移', '旋转', '抖动', '冲击', '不确定'],
  speech_intent: ['无', '呼唤', '问候', '提问', '指令', '停止', '情绪表达', '环境人声', '不确定'],
  speech_emotion: ['无', '中性', '开心', '悲伤', '生气', '恐惧', '惊讶', '不确定'],
  risk_type: ['无', '摔落', '碰撞', '卡住', '拉扯', '过热', '电机异常', '其他'],
  input_quality: ['良好', '模糊', '遮挡', '过曝', '欠曝', '黑屏', '音画矛盾'],
  temporal_type: ['照片', '短序列', '视频'],
  difficulty: ['普通', '边界', '困难'],
}

const sceneCues = ['no_user', 'user_present_no_interaction', 'user_appearing', 'environment_target', 'user_speaking', 'user_approaching', 'user_gesture_to_robot', 'gentle_touch', 'abrupt_touch', 'safety_risk', 'command_stop', 'unclear_scene']

function Icon({ name, size = 20 }) {
  const paths = {
    capture: <><circle cx="12" cy="12" r="3.3"/><path d="M4 8.2h3l1.3-2h7.4l1.3 2h3v9.3H4z"/></>,
    inbox: <><path d="M4 5h16v14H4z"/><path d="M4 14h4l2 2h4l2-2h4"/></>,
    label: <><path d="M5 4h9l5 5-9 9-5-5z"/><circle cx="10" cy="9" r="1"/></>,
    spark: <><path d="m12 3 1.4 4.1L17.5 8.5l-4.1 1.4L12 14l-1.4-4.1-4.1-1.4 4.1-1.4z"/><path d="m18 14 .8 2.2L21 17l-2.2.8L18 20l-.8-2.2L15 17l2.2-.8z"/></>,
    data: <><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></>,
    camera: <><path d="M4 8.5h3l1.5-2h7l1.5 2h3v10H4z"/><circle cx="12" cy="13.5" r="3.2"/></>,
    video: <><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></>,
    image: <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m4 17 5-4 3 3 3-2 5 4"/></>,
    check: <path d="m5 12 4 4 10-10"/>,
    chevron: <path d="m9 18 6-6-6-6"/>,
    play: <path d="m9 7 8 5-8 5z"/>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    lock: <><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></>,
    user: <><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></>,
  }
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function formatTime(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function authFetch(url, options = {}) {
  const token = localStorage.getItem('token')
  const headers = { ...options.headers }
  if (token) headers.Authorization = `Bearer ${token}`
  return fetch(url, { ...options, headers })
}

export default function App() {
  const [view, setView] = useState('capture')
  const [mode, setMode] = useState('spontaneous')
  const [selectedCategory, setSelectedCategory] = useState(null)
  const [primaryEvent, setPrimaryEvent] = useState('')
  const [secondaryCategories, setSecondaryCategories] = useState([])
  const [secondaryEvents, setSecondaryEvents] = useState([])
  const [items, setItems] = useState([])
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [cameraState, setCameraState] = useState('idle')
  const [cameraFacing, setCameraFacing] = useState('user')
  const [toast, setToast] = useState('')
  const [activeItem, setActiveItem] = useState(null)
  const [apiState, setApiState] = useState('loading')
  const [authState, setAuthState] = useState('checking')
  const [currentUser, setCurrentUser] = useState(null)
  const [storageInfo, setStorageInfo] = useState(null)
  const [datasets, setDatasets] = useState([])
  const [modalities, setModalities] = useState(['audio', 'image', 'video'])
  const [datasetId, setDatasetId] = useState('legacy')
  const [textContent, setTextContent] = useState('')
  const [showDatasetDialog, setShowDatasetDialog] = useState(false)
  const [datasetViewId, setDatasetViewId] = useState('')
  const [sensorDevices, setSensorDevices] = useState([])
  const [browserSerialStatus, setBrowserSerialStatus] = useState({ state: 'idle' })
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const elapsedRef = useRef(0)
  const captureSessionRef = useRef(null)
  const browserSerialBridgeRef = useRef(null)

  const pendingCount = items.filter((item) => !item.primary_category).length
  const selected = categories.find((item) => item.id === selectedCategory)
  const classified = items.filter((item) => item.primary_category)
  const sortedCategories = useMemo(() => {
    const total = classified.length
    return categories.map((cat) => {
      const count = classified.filter((item) => item.primary_category === cat.id).length
      return { ...cat, count, percentage: total > 0 ? Math.round(count / total * 100) : 0 }
    }).sort((a, b) => a.count - b.count)
  }, [items])

  useEffect(() => {
    const token = localStorage.getItem('token')
    if (token) {
      setAuthState('logged_in')
      refreshSamples()
      refreshDatasets()
      refreshSensorDevices()
    } else {
      setAuthState('logged_out')
    }
  }, [])

  async function login(username, password) {
    try {
      const response = await fetch(`${API_URL}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password }),
      })
      if (!response.ok) throw new Error('登录失败')
      const data = await response.json()
      localStorage.setItem('token', data.access_token)
      setCurrentUser({ username: data.username, role: data.role })
      setAuthState('logged_in')
      flash(`欢迎，${data.username}！`)
      refreshSamples()
      refreshDatasets()
      refreshSensorDevices()
      return true
    } catch {
      flash('用户名或密码错误')
      return false
    }
  }

  function logout() {
    localStorage.removeItem('token')
    setCurrentUser(null)
    setAuthState('logged_out')
    setItems([])
    flash('已退出登录')
  }

  async function register(username, password) {
    try {
      console.log('register API:', `${API_URL}/register`)
      const response = await fetch(`${API_URL}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      console.log('register response:', response.status)
      if (!response.ok) {
        const error = await response.json()
        console.log('register error:', error)
        flash(error.detail || '注册失败')
        return false
      }
      return login(username, password)
    } catch (e) {
      console.log('register exception:', e)
      flash('注册失败：后端服务不可用')
      return false
    }
  }

  async function refreshSamples() {
    try {
      const response = await authFetch(`${API_URL}/samples`)
      if (!response.ok) {
        if (response.status === 401) { logout(); return }
        throw new Error('API error')
      }
      setItems(await response.json())
      setApiState('ready')
    } catch {
      if (authState === 'logged_in') setApiState('offline')
    }
  }

  async function refreshStorage() {
    try {
      const response = await authFetch(`${API_URL}/storage`)
      if (response.ok) setStorageInfo(await response.json())
    } catch {
      setStorageInfo(null)
    }
  }

  async function refreshDatasets() {
    try {
      const response = await authFetch(`${API_URL}/datasets`)
      if (response.ok) setDatasets(await response.json())
    } catch {
      setDatasets([])
    }
  }

  async function refreshSensorDevices() {
    try {
      const response = await authFetch(`${API_URL}/sensors/devices`)
      if (response.ok) setSensorDevices(await response.json())
    } catch {
      setSensorDevices([])
    }
  }

  useEffect(() => {
    if (authState !== 'logged_in') return undefined
    const timer = window.setInterval(refreshSensorDevices, 3000)
    return () => window.clearInterval(timer)
  }, [authState])

  useEffect(() => {
    if (authState !== 'logged_in') return undefined
    const bridge = new WebSerialBridge({
      onStatus: setBrowserSerialStatus,
      upload: async (payload) => {
        const response = await authFetch(`${API_URL}/sensors/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!response.ok) throw new Error(response.status === 401 ? '登录已失效' : '传感器上传失败')
      },
    })
    browserSerialBridgeRef.current = bridge
    const timer = window.setTimeout(() => bridge.autoConnect(), 150)
    return () => {
      window.clearTimeout(timer)
      if (browserSerialBridgeRef.current === bridge) browserSerialBridgeRef.current = null
      void bridge.stop()
    }
  }, [authState])

  function connectBrowserSerial() {
    return browserSerialBridgeRef.current?.requestConnection()
  }

  async function startSensorSession(required = false) {
    const sensorModalities = modalities.filter((value) => value === 'touch' || value === 'spatial')
    if (!sensorModalities.length) return null
    let device = sensorDevices.find((item) => item.online)
    if (!device) {
      try {
        const response = await authFetch(`${API_URL}/sensors/devices`)
        if (response.ok) {
          const devices = await response.json()
          setSensorDevices(devices)
          device = devices.find((item) => item.online)
        }
      } catch {
        // The normal missing-device message below is more useful to the collector.
      }
    }
    if (!device) {
      flash(required ? 'ESP32 尚未自动识别，无法开始纯传感器采集' : 'ESP32 未识别；本条触觉/空间数据将置空')
      return null
    }
    const response = await authFetch(`${API_URL}/capture-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: device.device_id, modalities: sensorModalities }),
    })
    if (!response.ok) {
      flash('无法创建 ESP32 采集会话')
      return null
    }
    return response.json()
  }

  async function createDataset(values) {
    const response = await authFetch(`${API_URL}/datasets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    })
    if (!response.ok) {
      const error = await response.json().catch(() => ({}))
      flash(error.detail || '新建数据集失败')
      return false
    }
    const created = await response.json()
    await refreshDatasets()
    setModalities(created.modalities)
    setDatasetId(created.id)
    setShowDatasetDialog(false)
    flash(`数据集“${created.name}”已同步创建到 NAS`)
    return true
  }

  useEffect(() => {
    if (view === 'dataset' && authState === 'logged_in') {
      refreshSamples()
      refreshStorage()
      refreshDatasets()
    }
  }, [view, authState])

  const attachPreview = useCallback((node) => {
    videoRef.current = node
    if (!node || !streamRef.current) return
    node.srcObject = streamRef.current
    node.muted = true
    node.play().catch(() => {})
  }, [])

  useEffect(() => {
    if (cameraState === 'ready' && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current
      videoRef.current.play().catch(() => {})
    }
  }, [cameraState])

  useEffect(() => {
    if (!recording) return
    const timer = setInterval(() => setElapsed((value) => {
      elapsedRef.current = value + 1
      return value + 1
    }), 1000)
    return () => clearInterval(timer)
  }, [recording])

  useEffect(() => () => streamRef.current?.getTracks().forEach((track) => track.stop()), [])

  useEffect(() => {
    if (recording) return
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraState('idle')
  }, [modalities.join('|')])

  function flash(message) {
    setToast(message)
    window.setTimeout(() => setToast(''), 2400)
  }

  async function ensureCamera(requestedFacing = cameraFacing, forceRestart = false) {
    if (!forceRestart && streamRef.current?.getTracks().some((track) => track.readyState === 'live')) {
      if (videoRef.current && videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current
        videoRef.current.play().catch(() => {})
      }
      return streamRef.current
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    try {
      setCameraState('loading')
      const needsVideo = modalities.includes('video') || modalities.includes('image')
      const needsAudio = modalities.includes('audio')
      const stream = await navigator.mediaDevices.getUserMedia({
        video: needsVideo ? { facingMode: { ideal: requestedFacing } } : false,
        audio: needsAudio,
      })
      streamRef.current = stream
      const actualFacing = stream.getVideoTracks()[0]?.getSettings?.().facingMode
      if (needsVideo) setCameraFacing(actualFacing === 'environment' || actualFacing === 'user' ? actualFacing : requestedFacing)
      if (videoRef.current) videoRef.current.srcObject = stream
      setCameraState('ready')
      return stream
    } catch {
      setCameraState('blocked')
      flash('无法访问摄像头，当前使用预览模式')
      return null
    }
  }

  async function switchCamera() {
    if (recording) return flash('请先停止录制，再切换摄像头')
    const previousFacing = cameraFacing
    const nextFacing = cameraFacing === 'user' ? 'environment' : 'user'
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraState('loading')
    const stream = await ensureCamera(nextFacing, true)
    if (!stream) {
      setCameraFacing(previousFacing)
      await ensureCamera(previousFacing, true)
      flash(nextFacing === 'environment' ? '无法开启后置摄像头，已恢复前置摄像头' : '无法开启前置摄像头，已恢复后置摄像头')
    }
  }

  async function toggleRecording() {
    if (recording) {
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      setRecording(false)
      return
    }
    const captureSession = await startSensorSession()
    const stream = await ensureCamera()
    if (!stream) return
    setElapsed(0)
    elapsedRef.current = 0
    if (stream && window.MediaRecorder) {
      const recorder = new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = (event) => event.data.size && chunksRef.current.push(event.data)
      recorder.onstop = async () => {
        const isVideo = modalities.includes('video')
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || (isVideo ? 'video/webm' : 'audio/webm') })
        const kind = isVideo ? (modalities.includes('audio') ? '有声视频' : '无声视频') : '语音'
        await uploadCapture(blob, isVideo ? 'video.webm' : 'audio.webm', kind, formatTime(Math.max(elapsedRef.current, 1)), '', captureSession && { ...captureSession, ended_at_ms: Date.now() })
      }
      recorder.start(1000)
      recorderRef.current = recorder
    }
    setRecording(true)
  }

  async function takePhoto() {
    const stream = await ensureCamera()
    if (!stream || !videoRef.current) return flash('摄像头尚未准备好')
    const captureSession = await startSensorSession()
    if (captureSession) await new Promise((resolve) => window.setTimeout(resolve, 150))
    const canvas = document.createElement('canvas')
    canvas.width = videoRef.current.videoWidth || 1280
    canvas.height = videoRef.current.videoHeight || 720
    canvas.getContext('2d').drawImage(videoRef.current, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .92))
    await uploadCapture(blob, 'photo.jpg', '照片', '—', '', captureSession && { ...captureSession, ended_at_ms: Date.now() })
  }

  async function saveTextSample() {
    const captureSession = await startSensorSession()
    if (captureSession) await new Promise((resolve) => window.setTimeout(resolve, 150))
    await uploadCapture(null, '', '文字', '—', textContent, captureSession && { ...captureSession, ended_at_ms: Date.now() })
  }

  async function toggleSensorOnly() {
    if (recording) {
      const captureSession = captureSessionRef.current
      captureSessionRef.current = null
      setRecording(false)
      await uploadCapture(null, '', '传感器序列', formatTime(Math.max(elapsedRef.current, 1)), '', captureSession && { ...captureSession, ended_at_ms: Date.now() })
      return
    }
    const captureSession = await startSensorSession(true)
    if (!captureSession) return
    captureSessionRef.current = captureSession
    elapsedRef.current = 0
    setElapsed(0)
    setRecording(true)
  }

  async function uploadCapture(blob, filename, kind, duration, suppliedText = '', captureSession = null) {
    if (!datasetId) return flash('请先选择或新建一个匹配的数据集')
    if (!blob && !suppliedText.trim() && !captureSession) return
    const metadata = {
      capture_mode: mode === 'planned' ? 'planned' : 'spontaneous',
      classification_timing: mode === 'planned' ? 'before_capture' : 'deferred',
      primary_category: mode === 'planned' ? selectedCategory : null,
      primary_event: mode === 'planned' ? primaryEvent || null : null,
      secondary_categories: mode === 'planned' ? secondaryCategories : [],
      secondary_events: mode === 'planned' ? secondaryEvents : [],
      kind,
      duration,
      temporal_type: kind === '照片' ? '照片' : kind.includes('视频') ? '视频' : kind,
      dataset_id: datasetId,
      modalities,
      text_content: suppliedText.trim() || null,
      capture_session_id: captureSession?.id || null,
      capture_ended_at_ms: captureSession?.ended_at_ms || null,
    }
    const form = new FormData()
    if (blob) form.append('media', blob, filename)
    form.append('metadata', JSON.stringify(metadata))
    try {
      if (captureSession) await new Promise((resolve) => window.setTimeout(resolve, 700))
      const response = await authFetch(`${API_URL}/samples`, { method: 'POST', body: form })
      if (!response.ok) {
        const error = await response.json().catch(() => ({}))
        throw new Error(error.detail || 'upload failed')
      }
      await refreshSamples()
      await refreshDatasets()
      if (suppliedText) setTextContent('')
      flash(mode === 'spontaneous' ? `${kind}已保存至待分类` : `${kind}已按计划场景保存`)
    } catch (error) {
      flash(error.message === 'upload failed' ? '保存失败：请检查后端或 NAS' : error.message)
    }
  }

  function chooseSecondary(id) {
    setSecondaryCategories((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
  }

  function chooseSecondaryEvent(name) {
    setSecondaryEvents((current) => current.includes(name) ? current.filter((value) => value !== name) : [...current, name])
  }

  async function saveSample(itemId, values) {
    try {
      const response = await authFetch(`${API_URL}/samples/${itemId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) })
      if (!response.ok) throw new Error('save failed')
      await refreshSamples()
      setActiveItem(null)
      flash('数据已保存')
    } catch {
      flash('保存失败：后端服务不可用')
    }
  }

  async function deleteSample(item) {
    if (!window.confirm(`确定永久删除样本 ${item.id}？媒体文件、元数据和标签都会被删除。`)) return
    const previousItems = items
    setItems((current) => current.filter((sample) => sample.id !== item.id))
    try {
      const response = await authFetch(`${API_URL}/samples/${item.id}`, { method: 'DELETE' })
      if (response.status === 404) {
        await Promise.all([refreshSamples(), refreshStorage()])
        flash('样本已经不存在，列表已刷新')
        return
      }
      if (!response.ok) {
        const error = await response.json().catch(() => ({}))
        throw new Error(error.detail || 'delete failed')
      }
      await Promise.all([refreshSamples(), refreshStorage()])
      flash('样本已删除')
    } catch (error) {
      setItems(previousItems)
      flash(error.message === 'delete failed' ? '删除失败：请检查后端或 NAS 权限' : error.message)
    }
  }

  if (authState === 'checking') return <div className="login-loading"><div className="bangboo-silhouette small"/><span>正在验证...</span></div>
  if (authState === 'logged_out') return <><LoginPage onLogin={login} onRegister={register} />{toast && <div className="toast"><Icon name="check" size={18}/>{toast}</div>}</>

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => setView('capture')} aria-label="返回采集">
          <span className="brand-mark"><i/><i/></span>
          <span>邦布数据工坊</span>
        </button>
        <nav>
          <NavItem active={view === 'capture'} icon="capture" label="采集" onClick={() => setView('capture')} />
          <NavItem active={view === 'pending'} icon="inbox" label="待分类" count={pendingCount} onClick={() => setView('pending')} />
          <NavItem active={view === 'label'} icon="label" label="标注" count={items.filter((item) => item.primary_category && item.label_status !== 'labeled').length} onClick={() => setView('label')} />
          <NavItem active={view === 'prelabel'} icon="spark" label="预标注" onClick={() => setView('prelabel')} />
          <NavItem active={view === 'dataset'} icon="data" label="数据集" onClick={() => setView('dataset')} />
        </nav>
        <div className="sidebar-foot">
          <span className="status-dot" />
          <div><strong>{currentUser?.username || '用户'}</strong><small><button className="logout-link" onClick={logout}>退出登录</button></small></div>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <div className="crumb">邦布测试集 <span>/</span> {viewNames[view]}</div>
          <div className="top-tools">
            <button className="tool-button"><Icon name="camera" size={17}/> 主摄像头 <span className="caret">⌄</span></button>
          <span className="storage"><span className={`status-dot ${apiState === 'offline' ? 'offline' : ''}`}/> {apiState === 'offline' ? '后端未连接' : storageInfo?.storage_type || '数据存储'}</span>
          </div>
        </header>

        {view === 'capture' && <CaptureView {...{ mode, setMode, selectedCategory, setSelectedCategory, primaryEvent, setPrimaryEvent, secondaryCategories, chooseSecondary, secondaryEvents, chooseSecondaryEvent, selected, recording, elapsed, cameraState, cameraFacing, attachPreview, ensureCamera, switchCamera, toggleRecording, toggleSensorOnly, takePhoto, items, setActiveItem, setView, sortedCategories, classified, datasets, modalities, setModalities, datasetId, setDatasetId, textContent, setTextContent, saveTextSample, setShowDatasetDialog, sensorDevices, browserSerialStatus, connectBrowserSerial }} />}
        {view === 'pending' && <PendingView items={items.filter((item) => !item.primary_category)} onClassify={setActiveItem} />}
        {view === 'label' && <LabelView items={items.filter((item) => item.primary_category && item.label_status !== 'labeled')} flash={flash} onSaved={refreshSamples} />}
        {view === 'prelabel' && <PrelabelView />}
        {view === 'dataset' && <><DatasetCatalog datasets={datasets} selectedId={datasetViewId} onSelect={setDatasetViewId} onCreate={() => setShowDatasetDialog(true)} /><DatasetView items={items} datasetFilter={datasetViewId} onEdit={setActiveItem} onDelete={deleteSample} storageInfo={storageInfo} /></>}
      </main>

      {activeItem && <ClassifyDialog item={activeItem} onClose={() => setActiveItem(null)} onSave={saveSample} />}
      {showDatasetDialog && <DatasetDialog initialModalities={modalities} onClose={() => setShowDatasetDialog(false)} onCreate={createDataset} />}
      {toast && <div className="toast"><Icon name="check" size={18}/>{toast}</div>}
    </div>
  )
}

const viewNames = { capture: '采集', pending: '待分类', label: '标注', prelabel: '预标注', dataset: '数据集' }

function NavItem({ active, icon, label, count, onClick }) {
  return <button className={`nav-item ${active ? 'active' : ''}`} onClick={onClick}><Icon name={icon}/><span>{label}</span>{count !== undefined && <b>{count}</b>}</button>
}

function LoginPage({ onLogin, onRegister }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState('login')

  async function handleSubmit(event) {
    event.preventDefault()
    if (!username || !password) return
    if (mode === 'register') {
      if (!confirmPassword) {
        return
      }
      if (password !== confirmPassword) {
        return
      }
    }
    setLoading(true)
    try {
      if (mode === 'login') {
        await onLogin(username, password)
      } else {
        const success = await onRegister(username, password)
        if (success) {
          setMode('login')
          setUsername('')
          setPassword('')
          setConfirmPassword('')
        }
      }
    } finally {
      setLoading(false)
    }
  }

  return <div className="login-page"><div className="login-card"><div className="brand-mark-large"><i/><i/></div><h1>邦布数据工坊</h1><p className="login-subtitle">{mode === 'login' ? '登录以访问数据集管理系统' : '创建新账号'}</p><div className="auth-tabs"><button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>登录</button><button className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>注册</button></div><form onSubmit={handleSubmit} className="login-form"><div className="form-group"><label><Icon name="user" size={15}/> 用户名</label><input type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="请输入用户名（至少3个字符）" autoFocus/></div><div className="form-group"><label><Icon name="lock" size={15}/> 密码</label><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="请输入密码（至少6个字符）"/></div>{mode === 'register' && <div className="form-group"><label><Icon name="lock" size={15}/> 确认密码</label><input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="请再次输入密码" className={password !== confirmPassword && confirmPassword ? 'error' : ''}/></div>}<button type="submit" disabled={loading || (mode === 'register' && password !== confirmPassword)} className="login-button">{loading ? (mode === 'login' ? '登录中...' : '注册中...') : (mode === 'login' ? '登 录' : '注 册')}</button></form><div className="login-hint"><small>{mode === 'login' ? '默认账号：admin / bangboo123' : '注册后可直接登录使用'}</small></div></div></div>
}

function CaptureView(props) {
  const { mode, setMode, selectedCategory, setSelectedCategory, primaryEvent, setPrimaryEvent, secondaryCategories, chooseSecondary, secondaryEvents, chooseSecondaryEvent, selected, recording, elapsed, cameraState, cameraFacing, attachPreview, ensureCamera, switchCamera, toggleRecording, toggleSensorOnly, takePhoto, items, setActiveItem, setView, sortedCategories, classified, datasets, modalities, setModalities, datasetId, setDatasetId, textContent, setTextContent, saveTextSample, setShowDatasetDialog, sensorDevices, browserSerialStatus, connectBrowserSerial } = props
  const compatibleDatasets = datasets.filter((dataset) => sameModalities(dataset.modalities, modalities))
  const chosenDataset = datasets.find((dataset) => dataset.id === datasetId)
  const usesCamera = modalities.includes('image') || modalities.includes('video')
  const canRecord = modalities.includes('video') || (modalities.includes('audio') && !modalities.includes('image'))
  const hasSensors = modalities.includes('touch') || modalities.includes('spatial')
  const sensorOnly = hasSensors && !usesCamera && !modalities.includes('audio') && !modalities.includes('text')
  const activeDevice = sensorDevices.find((device) => device.online)
  const browserSerialConnected = ['connected', 'upload_error'].includes(browserSerialStatus.state)
  const canAuthorizeSerial = ['permission_required', 'disconnected', 'error'].includes(browserSerialStatus.state)
  const serialFailed = browserSerialStatus.state === 'error'
  const serialDisconnected = browserSerialStatus.state === 'disconnected'
  const sensorTitle = activeDevice ? `ESP32 已识别 · ${activeDevice.device_id}` : browserSerialConnected ? 'ESP32 浏览器串口已连接' : browserSerialStatus.state === 'unsupported' ? '当前浏览器不能读取串口' : browserSerialStatus.state === 'connecting' || browserSerialStatus.state === 'scanning' ? '正在扫描本机 ESP32…' : serialFailed ? 'ESP32 串口打开失败' : serialDisconnected ? 'ESP32 串口已断开' : 'ESP32 尚未授权'
  const sensorDetail = activeDevice ? '触觉 / IMU 数据将在采集时间窗内自动对齐' : browserSerialConnected ? '正在向 NAS 后端上传，收到首批数据后会自动变为已识别' : serialFailed ? `${browserSerialStatus.message || '无法打开所选串口'}；请关闭本地 npm run backend、串口监视器或其他占用 COM 端口的程序后重试` : serialDisconnected ? `${browserSerialStatus.message || '设备连接已中断'}；请检查 USB 连接后重试` : browserSerialStatus.message || 'Docker 无法直接访问本机 COM17，请首次点击授权；以后将自动重连'
  const serialActionLabel = serialFailed || serialDisconnected ? '重试连接' : '授权 ESP32 串口'
  const toggleModality = (id) => {
    if (recording) return
    const next = modalities.includes(id) ? modalities.filter((value) => value !== id) : [...modalities, id]
    if (!next.length) return
    setModalities(next)
    const firstMatch = datasets.find((dataset) => sameModalities(dataset.modalities, next))
    setDatasetId(firstMatch?.id || '')
  }
  return <div className="capture-layout">
    <section className="capture-main">
      <div className="page-heading"><div><h1>记录此刻</h1><p>先确定输入模态与数据集，再开始采集。</p></div><div className="session-id">MULTIMODAL</div></div>

      <div className="capture-setup">
        <div className="setup-block"><div className="section-label"><span>1. 选择输入模态</span><small>可多选，缺失数据自动置空</small></div><div className="modality-grid">{modalityOptions.map((option) => <button key={option.id} className={modalities.includes(option.id) ? 'selected' : ''} onClick={() => toggleModality(option.id)} disabled={recording}><strong>{option.name}</strong><small>{option.hint}</small></button>)}</div></div>
        <div className="setup-block"><div className="section-label"><span>2. 选择匹配数据集</span><small>仅显示模态完全一致的数据集</small></div><div className="dataset-picker"><select value={datasetId} onChange={(event) => setDatasetId(event.target.value)}><option value="">请选择数据集</option>{compatibleDatasets.map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.name} ({dataset.sample_count || 0} 条)</option>)}</select><button onClick={() => setShowDatasetDialog(true)}>+新建数据集</button></div>{!compatibleDatasets.length && <p className="setup-warning">尚无“{modalityName(modalities)}”数据集，请新建后再采集。</p>}</div>
      </div>

      {hasSensors && <div className={`sensor-status ${activeDevice || browserSerialConnected ? 'online' : 'offline'}`}><span className="status-dot"/><div><strong>{sensorTitle}</strong><small>{sensorDetail}</small></div>{canAuthorizeSerial && <button type="button" onClick={connectBrowserSerial}>{serialActionLabel}</button>}</div>}

      {usesCamera && <div className={`camera-frame ${recording ? 'is-recording' : ''}`}>
        {cameraState === 'ready' ? <video className={cameraFacing === 'user' ? 'is-mirrored' : ''} ref={attachPreview} autoPlay muted playsInline /> : <div className="camera-placeholder" onClick={() => ensureCamera()}>
          <div className="bangboo-silhouette"><span className="ear left"/><span className="ear right"/><span className="face"><i/><i/></span><span className="body"/></div>
          <p>{cameraState === 'loading' ? '正在连接摄像头…' : cameraState === 'blocked' ? '摄像头不可用 · 点击重试' : '点击开启摄像头预览'}</p>
        </div>}
        <div className="camera-chrome"><span>{recording ? <><i className="rec-dot"/> REC · {formatTime(elapsed)}</> : 'LIVE PREVIEW'}</span><span>16:9 · 1080P</span></div>
        <div className="focus-corners"><i/><i/><i/><i/></div>
      </div>}

      {!usesCamera && modalities.includes('audio') && <div className={`audio-capture ${recording ? 'is-recording' : ''}`}><Icon name="spark" size={34}/><strong>{recording ? `语音录制中 · ${formatTime(elapsed)}` : '纯语音采集'}</strong><span>{recording ? '请保持清晰发音' : '点击下方按钮后开始录音'}</span></div>}

      {sensorOnly && <div className={`audio-capture ${recording ? 'is-recording' : ''}`}><Icon name="spark" size={34}/><strong>{recording ? `传感器采集中 · ${formatTime(elapsed)}` : '触觉 / IMU 序列采集'}</strong><span>{recording ? '完成动作后点击停止' : '点击下方按钮记录一段时间窗'}</span></div>}

      {modalities.includes('text') && <div className="text-capture"><label>文字内容<textarea value={textContent} onChange={(event) => setTextContent(event.target.value)} placeholder="输入对话、指令、描述或其他文本数据…"/></label><button disabled={!datasetId || !textContent.trim()} onClick={saveTextSample}>保存文字样本</button></div>}

      {(usesCamera || canRecord || sensorOnly) && <div className="capture-controls">
        {canRecord && <><button disabled={!datasetId} className={`record-button ${recording ? 'active' : ''}`} onClick={toggleRecording}><span>{recording ? '■' : ''}</span></button><div><strong>{recording ? '停止录制' : modalities.includes('video') ? '录制视频' : '录制语音'}</strong><small>{recording ? formatTime(elapsed) : modalityName(modalities)}</small></div><span className="control-divider"/></>}
        {modalities.includes('image') && <button disabled={!datasetId} className="photo-button" onClick={takePhoto}><Icon name="image" size={21}/> 拍照</button>}
        {sensorOnly && <button disabled={!datasetId} className={`photo-button ${recording ? 'active' : ''}`} onClick={toggleSensorOnly}>{recording ? '停止并保存' : '开始传感器采集'}</button>}
        {usesCamera && <button className="camera-switch-button" onClick={switchCamera} disabled={recording || cameraState === 'loading'}><span>↻</span>{cameraFacing === 'user' ? '切换后置' : '切换前置'}</button>}
      </div>}

      <div className="mode-section">
        <div className="mode-tabs">
          <button className={mode === 'spontaneous' ? 'active' : ''} onClick={() => setMode('spontaneous')}><span className="radio"/>直接开始，拍完再分类<small>适合随手记录意外出现的场景</small></button>
          <button className={mode === 'planned' ? 'active' : ''} onClick={() => setMode('planned')}><span className="radio"/>计划采集<small>提前设定本次采集目标</small></button>
        </div>
        {mode === 'planned' && <div className="scene-selector"><div className="section-label"><span>选择主场景</span><small>单选 · 必填</small><span className="section-hint">已采集 {classified.length} 条，按数量排序推荐</span></div><div className="category-list">{sortedCategories.map((category) => <button key={category.id} className={selectedCategory === category.id ? 'selected' : ''} onClick={() => { setSelectedCategory(category.id); setPrimaryEvent('') }}><span className="category-code" style={{ color: category.tone }}>{category.code}</span><span><strong>{category.name}</strong><small>{category.hint}</small></span><span className="category-count">{category.count} 条 ({category.percentage}%)</span><i/></button>)}</div>{selectedCategory && <><label className="primary-event-select">二级主场景<select value={primaryEvent} onChange={(e) => setPrimaryEvent(e.target.value)}><option value="">请选择具体事件</option>{eventsByCategory[selectedCategory].map((event) => <option key={event}>{event}</option>)}</select></label><div className="secondary-row"><span>附加一级场景（可多选）</span>{categories.filter((c) => c.id !== selectedCategory).map((category) => <button key={category.id} className={secondaryCategories.includes(category.id) ? 'selected' : ''} onClick={() => chooseSecondary(category.id)}>{category.name}</button>)}</div><div className="secondary-row"><span>附加二级事件（可多选）</span>{eventsByCategory[selectedCategory].filter((event) => event !== primaryEvent).map((event) => <button key={event} className={secondaryEvents.includes(event) ? 'selected' : ''} onClick={() => chooseSecondaryEvent(event)}>{event}</button>)}</div></>}</div>}
      </div>
    </section>

    <aside className="session-rail">
      <div className="rail-head"><h2>本次采集</h2><span className="live-state"><i/>就绪</span></div>
      <dl className="session-meta"><div><dt>数据集</dt><dd>{chosenDataset?.name || '未选择'}</dd></div><div><dt>输入模态</dt><dd>{modalityName(modalities)}</dd></div><div><dt>采集方式</dt><dd>{mode === 'spontaneous' ? '随手采集' : '计划采集'}</dd></div><div><dt>主场景</dt><dd className={!selected ? 'muted' : ''}>{mode === 'spontaneous' ? '采集后选择' : selected?.name || '暂未选择'}</dd></div></dl>
      <div className="recent-head"><h3>最近采集</h3><button onClick={() => setView('pending')}>查看全部</button></div>
      <div className="recent-list">{items.slice(0, 3).map((item) => <button className="recent-item" key={item.id} onClick={() => setActiveItem(item)}><span className="media-thumb"><Icon name={item.kind === '视频' ? 'play' : 'image'} size={18}/></span><span><strong>{item.id}</strong><small>{item.kind} · {displayTime(item.created_at)}</small></span><em className={item.primary_category ? 'done' : ''}>{item.primary_category ? '已归类' : '待分类'}</em></button>)}</div>
      <div className="rail-tip"><Icon name="clock"/><p><strong>不用急着判断</strong><br/>随手拍摄的内容会安全进入待分类列表。</p></div>
      <button className="complete-button" onClick={() => setView('pending')}>完成并分类 <Icon name="chevron" size={18}/></button>
    </aside>
  </div>
}

function PendingView({ items, onClassify }) {
  return <section className="list-page"><div className="page-heading"><div><h1>待分类</h1><p>为随手拍摄的数据补充主场景、二级事件和多轴元数据。</p></div><span className="large-count">{items.length}</span></div>{items.length ? <div className="data-list"><div className="list-header"><span>媒体</span><span>样本编号</span><span>采集时间</span><span>时长</span><span>状态</span><span/></div>{items.map((item) => <button className="data-row" key={item.id} onClick={() => onClassify(item)}><span className="table-thumb"><Icon name={item.kind === '视频' ? 'video' : 'image'}/></span><span><strong>{item.id}</strong><small>{item.kind}</small></span><span>{displayTime(item.created_at)}</span><span>{item.duration}</span><span><em>待分类</em></span><span><Icon name="chevron" size={18}/></span></button>)}</div> : <EmptyState text="没有待分类的数据"/>}</section>
}

function LabelView({ items, flash, onSaved }) {
  const [cue, setCue] = useState('user_present_no_interaction')
  const [action, setAction] = useState('M4')
  const [note, setNote] = useState('')
  const current = items[0]
  useEffect(() => { if (current) { setCue(current.scene_cue || 'user_present_no_interaction'); setAction(current.action_class || 'M4'); setNote(current.annotation_note || '') } }, [current?.id])
  async function submit(event) { event.preventDefault(); const response = await authFetch(`${API_URL}/samples/${current.id}`, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ scene_cue: cue, action_class: action, annotation_note: note, label_status: 'labeled' }) }); if (response.ok) { flash('标注已保存'); await onSaved() } else flash('标注保存失败') }
  return <section className="label-page"><div className="page-heading"><div><h1>数据标注</h1><p>确认多轴元数据后，标注 scene cue 与行为通道；当前版本不标 E/U/I。</p></div><span className="label-progress">{items.length ? `1 / ${items.length}` : '0 / 0'}</span></div>{current ? <div className="label-workspace"><div className="label-media"><MediaPreview item={current}/><div className="media-caption"><strong>{current.id}</strong><span>{current.kind} · {current.duration}</span></div><div className="metadata-summary"><strong>{categoryName(current.primary_category)}</strong><span>{current.primary_event || '未选择二级事件'}</span><small>{summaryMetadata(current)}</small></div></div><form className="label-form" onSubmit={submit}><label>Scene cue<select value={cue} onChange={(e) => setCue(e.target.value)}>{sceneCues.map((value) => <option key={value}>{value}</option>)}</select></label><fieldset><legend>Action class</legend><div className="segmented">{['M1','M2','M3','M4'].map((value) => <button type="button" className={action === value ? 'active' : ''} onClick={() => setAction(value)} key={value}>{value}</button>)}</div></fieldset><label>标注备注<textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选：记录边界情况或复议原因"/></label><button className="save-label">保存并进入下一条 <Icon name="chevron" size={18}/></button></form></div> : <EmptyState text="当前没有待标注数据"/>}</section>
}

function persistedPrelabelResult(sample) {
  if (sample.prelabel_status === 'auto_accepted') return { status: 'auto_accepted', confidence: sample.prelabel_confidence, output: sample.prelabel_output || sample, errors: sample.prelabel_errors || [] }
  if (sample.prelabel_status === 'review_required') return { status: 'needs_review', confidence: sample.prelabel_confidence, output: sample.prelabel_output || sample, errors: sample.prelabel_errors || [], message: sample.prelabel_review_reason }
  return null
}

function PrelabelView() {
  const [config, setConfig] = useState(null)
  const [samples, setSamples] = useState([])
  const [selectedSample, setSelectedSample] = useState(null)
  const [running, setRunning] = useState(new Set())
  const [results, setResults] = useState({})
  const [batchRunning, setBatchRunning] = useState(false)

  useEffect(() => {
    async function load() {
      try {
        const [configRes, samplesRes] = await Promise.all([
          authFetch(`${API_URL}/prelabel/config`),
          authFetch(`${API_URL}/samples`),
        ])
        if (configRes.ok) setConfig(await configRes.json())
        if (samplesRes.ok) setSamples(await samplesRes.json())
      } catch {
        setConfig({ available: false })
        setSamples([])
      }
    }
    load()
  }, [])

  async function runPrelabel(sampleId) {
    if (running.has(sampleId)) return
    setRunning((prev) => new Set([...prev, sampleId]))
    try {
      const response = await authFetch(`${API_URL}/prelabel/sample/${sampleId}`, { method: 'POST' })
      if (!response.ok) {
        const error = await response.json().catch(() => ({}))
        throw new Error(error.detail || '预标注失败')
      }
      const result = await response.json()
      setResults((prev) => ({ ...prev, [sampleId]: result }))
      const refreshed = await authFetch(`${API_URL}/samples/${sampleId}`)
      if (refreshed.ok) {
        const refreshedSample = await refreshed.json()
        setSamples((prev) => prev.map((sample) => sample.id === sampleId ? refreshedSample : sample))
      }
    } catch (error) {
      setResults((prev) => ({ ...prev, [sampleId]: { status: 'error', message: error.message } }))
    } finally {
      setRunning((prev) => { const next = new Set(prev); next.delete(sampleId); return next })
    }
  }

  async function runBatchPrelabel() {
    if (batchRunning) return
    setBatchRunning(true)
    const targets = samples.filter((sample) => {
      const result = results[sample.id] || persistedPrelabelResult(sample)
      return sample.label_status !== 'labeled' && !running.has(sample.id) && result?.status !== 'needs_review' && result?.status !== 'auto_accepted'
    })
    for (const sample of targets) {
      await runPrelabel(sample.id)
    }
    setBatchRunning(false)
  }

  if (!config) return <div className="login-loading"><div className="bangboo-silhouette small"/><span>正在验证…</span></div>
  if (!config.available) return <section className="list-page"><div className="page-heading"><div><h1>预标注</h1><p>后端预标注模块未安装或不可用。</p></div></div><div className="empty-state"><Icon name="spark" size={30}/><strong>预标注模块不可用</strong><span>请确保 annotation/prelabel.py 模块存在且后端服务已正确启动</span></div></section>
  if (!config.configured) return <section className="list-page"><div className="page-heading"><div><h1>预标注</h1><p>大模型 API Key 尚未配置，请在 annotation/prelabel_config.json 中填写。</p></div></div><div className="empty-state"><Icon name="spark" size={30}/><strong>API Key 未配置</strong><span>当前模型：{config.model}</span></div></section>

  const resultForSample = (sample) => results[sample.id] || persistedPrelabelResult(sample)
  const outstanding = samples.filter((sample) => sample.label_status !== 'labeled')
  const pending = outstanding.filter((sample) => resultForSample(sample)?.status !== 'needs_review')
  const reviewSamples = outstanding.filter((sample) => resultForSample(sample)?.status === 'needs_review')
  const threshold = config.confidence_threshold ?? 0.90
  const autoAccepted = samples.filter((sample) => resultForSample(sample)?.status === 'auto_accepted').length
  const needsReview = reviewSamples.length
  const errors = outstanding.filter((sample) => resultForSample(sample)?.status === 'error').length
  const selectedResult = selectedSample ? resultForSample(selectedSample) : null

  return <section className="list-page">
    <div className="page-heading">
      <div>
        <h1>预标注</h1>
        <p>使用大模型一次完成待分类数据的场景分类、多轴元数据和正式标注；低置信度结果保留分类并进入人工复核。</p>
      </div>
      <div className="heading-actions">
        <span className="label-progress">{running.size} / {pending.length}</span>
        <button className="save-label" onClick={runBatchPrelabel} disabled={batchRunning || pending.length === 0}>
          {batchRunning ? '批量预标注中…' : '开始批量预标注'} <Icon name="spark" size={18}/>
        </button>
      </div>
    </div>
    <div className="dataset-folders three">
      <button><Icon name="inbox"/><span><strong>待预标注</strong><small>尚未提交给模型</small></span><b>{pending.length}</b></button>
      <button><Icon name="check"/><span><strong>自动接受</strong><small>置信度 ≥ {(threshold * 100).toFixed(0)}%</small></span><b>{autoAccepted}</b></button>
      <button><Icon name="label"/><span><strong>需复核</strong><small>置信度不足或验证失败</small></span><b>{needsReview}</b></button>
    </div>
    {outstanding.length === 0 ? <div className="empty-state"><Icon name="check" size={30}/><strong>没有待预标注的数据</strong><span>所有数据已完成标注或已预标注</span></div> : <>
      <div className="data-list">
        <div className="list-header">
          <span>媒体</span>
          <span>样本编号</span>
          <span>主场景</span>
          <span>状态</span>
          <span>置信度</span>
          <span/>
        </div>
        {outstanding.map((sample) => {
          const result = resultForSample(sample)
          return <button key={sample.id} className="data-row" onClick={() => result?.status === 'needs_review' && setSelectedSample(sample)}>
            <span className="table-thumb"><Icon name={sample.kind?.includes('视频') ? 'video' : sample.kind === '语音' ? 'spark' : 'image'}/></span>
            <span><strong>{sample.id}</strong><small>{sample.kind}</small></span>
            <span>{categoryName(result?.output?.primary_category || sample.primary_category)}</span>
            <span>
              {running.has(sample.id) && <em className="running">运行中</em>}
              {result?.status === 'auto_accepted' && <em className="classified-status done">自动接受</em>}
              {result?.status === 'needs_review' && <em className="classified-status">需复核</em>}
              {result?.status === 'error' && <em className="error">{result.message}</em>}
              {!running.has(sample.id) && !result && <em>待预标注</em>}
            </span>
            <span>{result?.confidence != null ? `${(result.confidence * 100).toFixed(0)}%` : '—'}</span>
            <span><Icon name="chevron" size={18}/></span>
          </button>
        })}
      </div>
      {errors > 0 && <div className="empty-state" style={{ borderColor: '#d35850', background: '#fff5f4' }}><Icon name="clock" size={30}/><strong>{errors} 个样本预标注失败</strong><span>请检查网络连接或 API Key 配置</span></div>}
    </>}
    {selectedSample && <div className="dialog-backdrop" onClick={() => setSelectedSample(null)}>
      <div className="dialog wide-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head"><div><small>预标注结果</small><h2>{selectedSample.id}</h2></div><button onClick={() => setSelectedSample(null)}>×</button></div>
        <MediaPreview item={selectedSample} compact/>
        {selectedResult?.output && <>
          <h3 className="form-section-title">预测结果</h3>
          <div className="metadata-grid">
            <label>主场景<select defaultValue={selectedResult.output.primary_category}><option value="">未选择</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <label>二级事件<select defaultValue={selectedResult.output.primary_event}><option value="">未选择</option>{PRIMARY_EVENTS[selectedResult.output.primary_category]?.map((e) => <option key={e}>{e}</option>)}</select></label>
            <label>scene_cue<select defaultValue={selectedResult.output.scene_cue}><option value="">未选择</option>{sceneCues.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>action_class<select defaultValue={selectedResult.output.action_class}><option value="">未选择</option>{['M1','M2','M3','M4'].map((a) => <option key={a}>{a}</option>)}</select></label>
          </div>
          <div className="metadata-grid top-gap">
            <label>环境<select defaultValue={selectedResult.output.environment}><option value="">未填写</option>{metadataOptions.environment.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>光照<select defaultValue={selectedResult.output.lighting}><option value="">未填写</option>{metadataOptions.lighting.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>人数<select defaultValue={selectedResult.output.person_count}><option value="">未填写</option>{metadataOptions.person_count.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>用户距离<select defaultValue={selectedResult.output.user_distance}><option value="">未填写</option>{metadataOptions.user_distance.map((o) => <option key={o}>{o}</option>)}</select></label>
          </div>
          <div className="metadata-grid top-gap">
            <label>用户朝向<select defaultValue={selectedResult.output.user_orientation}><option value="">未填写</option>{metadataOptions.user_orientation.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>是否注视<select defaultValue={selectedResult.output.gaze_to_robot}><option value="">未填写</option>{metadataOptions.gaze_to_robot.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>动作速度<select defaultValue={selectedResult.output.motion_speed}><option value="">未填写</option>{metadataOptions.motion_speed.map((o) => <option key={o}>{o}</option>)}</select></label>
            <label>互动目标<select defaultValue={selectedResult.output.interaction_target}><option value="">未填写</option>{metadataOptions.interaction_target.map((o) => <option key={o}>{o}</option>)}</select></label>
          </div>
          <div><strong>原因：</strong><small>{selectedResult.output.reason || selectedSample.prelabel_review_reason || '历史结果未保存模型说明'}</small></div>
          {selectedResult.errors?.length > 0 && <div className="errors" style={{ color: '#d35850', marginTop: '12px' }}><strong>验证错误：</strong>{selectedResult.errors.join(', ')}</div>}
        </>}
        <div className="dialog-actions">
          <button onClick={() => setSelectedSample(null)}>关闭</button>
        </div>
      </div>
    </div>}
  </section>
}

function DatasetDialog({ initialModalities, onClose, onCreate }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [modalities, setModalities] = useState(() => initialModalities.length ? initialModalities : ['image'])
  const [datasetType, setDatasetType] = useState('general')
  const [saving, setSaving] = useState(false)
  async function submit(event) {
    event.preventDefault()
    if (!name.trim() || !modalities.length) return
    setSaving(true)
    try { await onCreate({ name, description, modalities, dataset_type: datasetType }) } finally { setSaving(false) }
  }
  const toggleModality = (id) => setModalities((current) => current.includes(id) ? (current.length > 1 ? current.filter((value) => value !== id) : current) : [...current, id])
  return <div className="dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><form className="dialog dataset-dialog" onSubmit={submit}><div className="dialog-head"><div><small>NAS DATASET</small><h2>新建数据集</h2></div><button type="button" onClick={onClose}>×</button></div><label>数据集名称<input value={name} onChange={(event) => setName(event.target.value)} maxLength="80" placeholder="例如：触觉与姿态互动 v1" autoFocus/></label><label>数据集分类<select value={datasetType} onChange={(event) => setDatasetType(event.target.value)}>{datasetTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}</select></label><label>用途说明<textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="可选：记录采集目标、边界和版本"/></label><fieldset><legend>输入模态（可多选）</legend><p>数据集建立后，采集页只会在模态组合完全匹配时显示它；某条样本未采到的模态会置空。</p><div className="modality-grid">{modalityOptions.map((option) => <button type="button" key={option.id} className={modalities.includes(option.id) ? 'selected' : ''} onClick={() => toggleModality(option.id)}><strong>{option.name}</strong><small>{option.hint}</small></button>)}</div></fieldset><div className="dialog-actions"><button type="button" onClick={onClose}>取消</button><button disabled={saving || !name.trim()}>{saving ? '正在创建…' : '创建并同步到 NAS'}</button></div></form></div>
}

function DatasetCatalog({ datasets, selectedId, onSelect, onCreate }) {
  return <section className="dataset-catalog-section"><div><h1>数据集</h1><p>先按任务类型归档，再按模态组合采集；点击数据集可筛选下方样本。</p></div><button className="new-dataset-button" onClick={onCreate}>+新建数据集</button><div className="dataset-catalog">{datasets.map((dataset) => <button key={dataset.id} className={selectedId === dataset.id ? 'active' : ''} onClick={() => onSelect(selectedId === dataset.id ? '' : dataset.id)}><span><strong>{dataset.name}</strong><small>{datasetTypes.find((type) => type.id === dataset.dataset_type)?.name || '通用多模态'} · {modalityName(dataset.modalities)} · {dataset.storage_path}</small></span><b>{dataset.sample_count || 0}</b></button>)}</div></section>
}

function DatasetView({ items, datasetFilter, onEdit, onDelete, storageInfo }) {
  const [folder, setFolder] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [cueFilter, setCueFilter] = useState('')
  const [actionFilter, setActionFilter] = useState('')
  const classified = items.filter((item) => item.primary_category)
  const unlabeled = classified.filter((item) => item.label_status !== 'labeled')
  const labeled = classified.filter((item) => item.label_status === 'labeled')
  const visible = items.filter((item) => {
    if (datasetFilter && item.dataset_id !== datasetFilter) return false
    if (folder === 'pending' && item.primary_category) return false
    if (folder === 'unlabeled' && (!item.primary_category || item.label_status === 'labeled')) return false
    if (folder === 'labeled' && item.label_status !== 'labeled') return false
    if (categoryFilter && item.primary_category !== categoryFilter) return false
    if (cueFilter && item.scene_cue !== cueFilter) return false
    if (actionFilter && item.action_class !== actionFilter) return false
    return true
  })
  const grouped = useMemo(() => categories.map((category) => ({ ...category, count: classified.filter((item) => item.primary_category === category.id).length })), [items])
  const folders = storageInfo?.folders || {}
  const clearDimensions = () => { setCategoryFilter(''); setCueFilter(''); setActionFilter('') }
  const hasDimensionFilter = categoryFilter || cueFilter || actionFilter
  const title = folder === 'pending' ? '未分类样本' : folder === 'unlabeled' ? '已分类未打标' : folder === 'labeled' ? '已分类已打标' : '全部样本'
  return <section className="list-page"><div className="page-heading"><div><h1>数据集存储</h1><p>状态、主场景和标签是逻辑视图；NAS 中每个原始样本只保存一份。</p></div><button className="large-count count-button" onClick={() => { setFolder('all'); clearDimensions() }} title="查看全部样本">{items.length}</button></div><div className="storage-panel"><div><span className={`status-dot ${storageInfo?.writable === false ? 'offline' : ''}`}/><strong>{storageInfo?.storage_type || '正在读取存储状态…'}</strong><code>{storageInfo?.data_root || '—'}</code></div><small>网页不会直接连接 SMB，所有查看、修改和删除操作都由后端在该目录执行。</small></div><div className="dataset-folders three"><button className={folder === 'pending' ? 'active' : ''} onClick={() => { setFolder('pending'); clearDimensions() }}><Icon name="inbox"/><span><strong>未分类</strong><small>input/pending_classification</small></span><b>{folders.pending_classification ?? items.length - classified.length}</b></button><button className={folder === 'unlabeled' ? 'active' : ''} onClick={() => { setFolder('unlabeled'); clearDimensions() }}><Icon name="check"/><span><strong>已分类未打标</strong><small>input/classified · unlabeled</small></span><b>{folders.classified_unlabeled ?? unlabeled.length}</b></button><button className={folder === 'labeled' ? 'active' : ''} onClick={() => { setFolder('labeled'); clearDimensions() }}><Icon name="label"/><span><strong>已分类已打标</strong><small>input/classified · labeled</small></span><b>{folders.classified_labeled ?? labeled.length}</b></button></div><h2 className="filter-heading">主场景筛选 <small>点击 S0–S6 查看对应样本</small></h2><div className="coverage-list">{grouped.map((category) => <button className={categoryFilter === category.id ? 'active' : ''} key={category.id} onClick={() => { setFolder('all'); setCategoryFilter(categoryFilter === category.id ? '' : category.id); setCueFilter(''); setActionFilter('') }}><span className="category-code" style={{ color: category.tone }}>{category.code}</span><strong>{category.name}</strong><span className="coverage-track"><i style={{ width: `${Math.max(4, category.count / Math.max(classified.length, 1) * 100)}%`, background: category.tone }}/></span><b>{category.count}</b></button>)}</div><div className="annotation-filters"><div><h2>Scene cue <small>12 枚举</small></h2><div className="filter-chips">{sceneCues.map((cue) => <button className={cueFilter === cue ? 'active' : ''} key={cue} onClick={() => { setFolder('labeled'); setCueFilter(cueFilter === cue ? '' : cue) }}>{cue}<b>{labeled.filter((item) => item.scene_cue === cue).length}</b></button>)}</div></div><div><h2>Action class <small>行为通道</small></h2><div className="filter-chips">{['M1','M2','M3','M4'].map((action) => <button className={actionFilter === action ? 'active' : ''} key={action} onClick={() => { setFolder('labeled'); setActionFilter(actionFilter === action ? '' : action) }}>{action}<b>{labeled.filter((item) => item.action_class === action).length}</b></button>)}</div></div></div><div className="result-heading"><h2 className="subheading">{title}{categoryFilter ? ` · ${categoryName(categoryFilter)}` : ''}{cueFilter ? ` · ${cueFilter}` : ''}{actionFilter ? ` · ${actionFilter}` : ''}</h2>{hasDimensionFilter && <button onClick={clearDimensions}>清除维度筛选</button>}</div><div className="data-list classified-list"><div className="list-header"><span>媒体</span><span>样本编号</span><span>主场景</span><span>标签</span><span>采集时间</span><span>状态</span><span/></div>{visible.map((item) => <div className="data-row dataset-row" key={item.id} onClick={() => onEdit(item)} role="button" tabIndex="0" onKeyDown={(event) => event.key === 'Enter' && onEdit(item)}><span className="table-thumb"><Icon name={item.kind === '视频' ? 'video' : 'image'}/></span><span><strong>{item.id}</strong><small>{item.kind} · {item.primary_event || '未选二级场景'}</small></span><span>{categoryName(item.primary_category)}</span><span>{item.scene_cue || '—'} / {item.action_class || '—'}</span><span>{displayTime(item.updated_at)}</span><span><em className="classified-status">{!item.primary_category ? '未分类' : item.label_status === 'labeled' ? '已打标' : '未打标'}</em></span><span className="dataset-actions"><button onClick={(event) => { event.stopPropagation(); onDelete(item) }}>删除</button><Icon name="chevron" size={18}/></span></div>)}</div>{!visible.length && <EmptyState text="当前筛选下没有样本"/>}</section>
}

function ClassifyDialog({ item, onClose, onSave }) {
  const [values, setValues] = useState(() => ({ primary_category: item.primary_category || '', primary_event: item.primary_event || '', secondary_categories: item.secondary_categories || [], secondary_events: item.secondary_events || [], environment: item.environment || '', lighting: item.lighting || '', person_count: item.person_count || '', user_distance: item.user_distance || '', user_orientation: item.user_orientation || '', gaze_to_robot: item.gaze_to_robot || '', motion_type: item.motion_type || '', motion_speed: item.motion_speed || '', interaction_target: item.interaction_target || '', contact_type: item.contact_type || '', touch_area: item.touch_area || inferredTouchArea(item), touch_pattern: item.touch_pattern || '', body_posture: item.body_posture || item.spatial_data?.summary?.body_posture || '', spatial_state: item.spatial_state || item.spatial_data?.summary?.motion_state || '', speech_intent: item.speech_intent || '', speech_emotion: item.speech_emotion || '', risk_type: item.risk_type || '', input_quality: item.input_quality || '', temporal_type: item.temporal_type || (item.kind === '照片' ? '照片' : item.kind === '传感器序列' ? '短序列' : '视频'), difficulty: item.difficulty || '普通' }))
  const update = (key, value) => setValues((current) => ({ ...current, [key]: value }))
  const toggle = (key, value) => update(key, values[key].includes(value) ? values[key].filter((v) => v !== value) : [...values[key], value])
  return <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="dialog wide-dialog"><div className="dialog-head"><div><small>{item.id}</small><h2>{item.primary_category ? '修改分类与元数据' : '这段数据主要发生了什么？'}</h2></div><button onClick={onClose}>×</button></div><MediaPreview item={item} compact/><h3 className="form-section-title">一级主场景</h3><div className="dialog-categories">{categories.map((category) => <button key={category.id} className={values.primary_category === category.id ? 'selected' : ''} onClick={() => { update('primary_category', category.id); update('primary_event', ''); update('secondary_events', []) }}><span className="category-code" style={{ color: category.tone }}>{category.code}</span><span><strong>{category.name}</strong><small>{category.hint}</small></span><i/></button>)}</div>{values.primary_category && <><div className="metadata-grid top-gap"><label>二级主场景<select value={values.primary_event} onChange={(e) => update('primary_event', e.target.value)}><option value="">请选择</option>{eventsByCategory[values.primary_category].map((event) => <option key={event}>{event}</option>)}</select></label></div><ChoiceGroup label="附加一级场景" values={categories.filter((c) => c.id !== values.primary_category).map((c) => ({value:c.id,label:c.name}))} selected={values.secondary_categories} onToggle={(value) => toggle('secondary_categories', value)}/><ChoiceGroup label="附加二级事件" values={eventsByCategory[values.primary_category].filter((event) => event !== values.primary_event).map((event) => ({value:event,label:event}))} selected={values.secondary_events} onToggle={(value) => toggle('secondary_events', value)}/></>}<h3 className="form-section-title">多轴元数据</h3><MetadataFields values={values} update={update}/><div className="dialog-actions"><button onClick={onClose}>稍后处理</button><button disabled={!values.primary_category || !values.primary_event} onClick={() => onSave(item.id, values)}>保存数据 <Icon name="chevron" size={17}/></button></div></div></div>
}

function MetadataFields({ values, update }) { return <div className="metadata-grid">{Object.entries(metadataOptions).map(([key, options]) => <label key={key}>{metadataLabels[key]}<select value={values[key] || ''} onChange={(e) => update(key, e.target.value)}><option value="">未填写</option>{options.map((option) => <option key={option}>{option}</option>)}</select></label>)}</div> }
const metadataLabels = { environment:'环境', lighting:'光照', person_count:'人数', user_distance:'用户距离', user_orientation:'用户朝向', gaze_to_robot:'是否注视邦布', motion_type:'运动类型', motion_speed:'动作速度', interaction_target:'互动目标', contact_type:'接触类型', touch_area:'触摸区域', touch_pattern:'触摸方式', body_posture:'机体姿态', spatial_state:'空间运动状态', speech_intent:'语音意图', speech_emotion:'语音情绪', risk_type:'风险类型', input_quality:'输入质量', temporal_type:'时序类型', difficulty:'样本难度' }
function ChoiceGroup({ label, values, selected, onToggle }) { return <div className="choice-group"><span>{label}（可多选）</span><div>{values.map((item) => <button key={item.value} className={selected.includes(item.value) ? 'selected' : ''} onClick={() => onToggle(item.value)}>{item.label}</button>)}</div></div> }
function SensorEvidence({ item }) {
  const declared = item.modalities || []
  if (!declared.includes('touch') && !declared.includes('spatial')) return null
  const touch = item.touch_data?.summary
  const spatial = item.spatial_data?.summary
  return <div className="sensor-evidence">
    {declared.includes('touch') && <div><strong>触觉</strong><span>{touch ? `${touch.event_count} 次接触 · ${resolvedTouchAreas(touch).map((area) => touchAreaLabels[area] || area).join('、') || '未触发'}` : '未采集（null）'}</span></div>}
    {declared.includes('spatial') && <div><strong>IMU 空间姿态</strong><span>{spatial ? `${spatial.body_posture} · ${spatial.motion_state} · 最大加速度 ${spatial.max_accel_g} g` : '未采集（null）'}</span></div>}
  </div>
}
function MediaPreview({ item, compact=false }) { const token = localStorage.getItem('token'); const separator = item.media_url?.includes('?') ? '&' : '?'; const url = item.media_url && token ? `${item.media_url}${separator}access_token=${encodeURIComponent(token)}` : item.media_url || ''; const isVideo = item.media_type?.startsWith('video') || item.kind?.includes('视频'); const isAudio = item.media_type?.startsWith('audio') || item.kind === '语音'; return <><div className={compact ? 'dialog-media' : 'media-canvas'}>{item.text_content && !url ? <div className="text-preview">{item.text_content}</div> : url ? isVideo ? <video key={url} src={url} controls preload="auto" playsInline onError={(event) => { event.currentTarget.dataset.failed = 'true' }}/> : isAudio ? <div className="audio-preview"><Icon name="spark" size={30}/><audio key={url} src={url} controls preload="metadata"/></div> : <img key={url} src={url} alt={item.id}/> : <Icon name={isVideo ? 'video' : isAudio ? 'spark' : 'image'} size={28}/>}</div><SensorEvidence item={item}/></> }
function displayTime(value) { if (!value) return '刚刚'; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }) }
function resolvedTouchAreas(summary) { return summary?.active_areas?.length ? summary.active_areas : (summary?.active_channels || []).map((channel) => touchChannelAreas[channel]).filter(Boolean) }
function inferredTouchArea(item) { const areas = resolvedTouchAreas(item.touch_data?.summary); return areas.length > 1 ? 'multiple' : areas[0] || '' }
function categoryName(id) { return categories.find((category) => category.id === id)?.name || '未分类' }
function summaryMetadata(item) { return Object.entries(metadataLabels).map(([key,label]) => item[key] ? `${label}: ${item[key]}` : null).filter(Boolean).join(' · ') || '多轴元数据尚未完善' }
function EmptyState({ text }) { return <div className="empty-state"><Icon name="inbox" size={30}/><strong>{text}</strong><span>新的数据会显示在这里</span></div> }
