/**
 * PhoneLink – Shared Client Utilities (common.js)
 * WebRTC signaling, Socket.io helpers, session management, theme sync, toasts
 */

const socket = io({ transports: ['websocket', 'polling'], upgrade: true });

const PhoneBridge = {
  sessionId: null,
  role: null,         
  rtcConn: null,      
  dataChannel: null,  
  rtcReady: false,
  heartbeatInterval: null,
  rtt: 0,

  getSessionFromURL() {
    const p = new URLSearchParams(window.location.search);
    return p.get('session');
  },

  async createSession() {
    const res = await fetch('/api/session/create');
    const data = await res.json();
    this.sessionId = data.sessionId;
    return data.sessionId;
  },

  joinAsLaptop(sessionId) {
    this.sessionId = sessionId;
    this.role = 'laptop';
    socket.emit('laptop-join', sessionId);
    this.startHeartbeat();
  },

  joinAsPhone(sessionId) {
    this.sessionId = sessionId;
    this.role = 'phone';
    socket.emit('phone-join', sessionId);
    this.startHeartbeat();
  },

  startHeartbeat() {
    let sentAt = 0;
    this.heartbeatInterval = setInterval(() => {
      sentAt = Date.now();
      socket.emit('heartbeat');
    }, 3000);
    socket.on('heartbeat-ack', () => {
      this.rtt = Date.now() - sentAt;
      document.dispatchEvent(new CustomEvent('rtt-update', { detail: this.rtt }));
    });
  },

  async getQR(sessionId, mode = 'presentation') {
    const res = await fetch(`/api/qr-url/${sessionId}/${mode}`);
    const data = await res.json();
    const fullUrl = window.location.origin + data.relativeUrl;
    
    // Generate QR in browser
    const qrCanvas = document.createElement('canvas');
    await new Promise(r => QRCode.toCanvas(qrCanvas, fullUrl, { width: 300, margin: 2, color: { dark: '#000000', light: '#ffffff' }}, r));
    
    return {
      qr: qrCanvas.toDataURL(),
      url: fullUrl
    };
  },

  async setupWebRTC(isInitiator = false) {
    const config = {
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    };
    this.rtcConn = new RTCPeerConnection(config);

    this.rtcConn.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('rtc-ice', { candidate: e.candidate });
      }
    };

    this.rtcConn.onconnectionstatechange = () => {
      const state = this.rtcConn.connectionState;
      document.dispatchEvent(new CustomEvent('rtc-state', { detail: state }));
      if (state === 'connected') {
        this.rtcReady = true;
        socket.emit('rtc-connected');
      }
    };

    if (isInitiator) {
      this.dataChannel = this.rtcConn.createDataChannel('input', {
        ordered: false,
        maxRetransmits: 0
      });
      this._bindDataChannel(this.dataChannel);
      const offer = await this.rtcConn.createOffer();
      await this.rtcConn.setLocalDescription(offer);
      socket.emit('rtc-offer', { sdp: offer });
    } else {
      this.rtcConn.ondatachannel = (e) => {
        this.dataChannel = e.channel;
        this._bindDataChannel(this.dataChannel);
      };
    }

    socket.on('rtc-offer', async (data) => {
      if (!this.rtcConn) return;
      await this.rtcConn.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const answer = await this.rtcConn.createAnswer();
      await this.rtcConn.setLocalDescription(answer);
      socket.emit('rtc-answer', { sdp: answer });
    });

    socket.on('rtc-answer', async (data) => {
      if (!this.rtcConn) return;
      await this.rtcConn.setRemoteDescription(new RTCSessionDescription(data.sdp));
    });

    socket.on('rtc-ice', async (data) => {
      if (!this.rtcConn) return;
      try {
        await this.rtcConn.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (e) { }
    });
  },

  _bindDataChannel(ch) {
    ch.binaryType = 'arraybuffer';
    ch.onopen = () => {
      this.rtcReady = true;
      document.dispatchEvent(new CustomEvent('datachannel-open'));
    };
    ch.onclose = () => {
      this.rtcReady = false;
      document.dispatchEvent(new CustomEvent('datachannel-close'));
    };
    ch.onmessage = (e) => {
      document.dispatchEvent(new CustomEvent('datachannel-message', { detail: e.data }));
    };
  },

  sendRTC(data) {
    if (this.rtcReady && this.dataChannel && this.dataChannel.readyState === 'open') {
      this.dataChannel.send(data);
      return true;
    }
    return false;
  },

  sendKey(key, modifiers = []) {
    const payload = { key, modifiers, ts: Date.now() };
    if (!this.sendRTC(JSON.stringify({ type: 'key', ...payload }))) {
      socket.emit('key-input', payload);
    }
  },

  sendText(text) {
    const payload = { text, ts: Date.now() };
    if (!this.sendRTC(JSON.stringify({ type: 'text', ...payload }))) {
      socket.emit('text-input', payload);
    }
  },

  sendMouseMove(dx, dy) {
    const buf = new Float32Array([dx, dy]);
    const sentRtc = this.sendRTC(buf.buffer);
    if (!sentRtc) {
      socket.emit('mouse-move', { dx, dy });
    }
    return sentRtc;
  },

  sendMouseClick(button = 'left') {
    const payload = { button, ts: Date.now() };
    if (!this.sendRTC(JSON.stringify({ type: 'click', ...payload }))) {
      socket.emit('mouse-click', payload);
    }
  },

  sendMouseScroll(dx, dy) {
    const payload = { dx, dy };
    if (!this.sendRTC(JSON.stringify({ type: 'scroll', ...payload }))) {
      socket.emit('mouse-scroll', payload);
    }
  },

  sendWhiteboard(event) {
    const json = JSON.stringify({ type: 'wb', event });
    if (!this.sendRTC(json)) {
      socket.emit('wb-event', event);
    }
  },

  sendLaserPointer(data) {
    socket.emit('laser-pointer', { ...data, ts: Date.now() });
  }
};

const ThemeManager = {
  current: 'dark-galaxy',
  themes: [
    'dark-galaxy', 'aurora-glass', 'sunset-glass', 'minimal-mono',
    'cosmic-purple', 'ocean-depths', 'forest-mint', 'cyber-punk',
    'solar-flare', 'velvet-plum', 'neon-tokyo', 'synthwave',
    'deep-space', 'arctic-frost', 'magma-red', 'golden-hour',
    'dusty-rose', 'emerald-city', 'vaporwave', 'stealth-mode',
    'retro-arcade', 'amethyst', 'blood-moon', 'toxic-green'
  ],
  labels: {
    'dark-galaxy': 'Dark Galaxy',
    'aurora-glass': 'Aurora Glass',
    'sunset-glass': 'Sunset Glass',
    'minimal-mono': 'Minimal Mono',
    'cosmic-purple': 'Cosmic Purple',
    'ocean-depths': 'Ocean Depths',
    'forest-mint': 'Forest Mint',
    'cyber-punk': 'Cyber Punk',
    'solar-flare': 'Solar Flare',
    'velvet-plum': 'Velvet Plum',
    'neon-tokyo': 'Neon Tokyo',
    'synthwave': 'Synthwave',
    'deep-space': 'Deep Space',
    'arctic-frost': 'Arctic Frost',
    'magma-red': 'Magma Red',
    'golden-hour': 'Golden Hour',
    'dusty-rose': 'Dusty Rose',
    'emerald-city': 'Emerald City',
    'vaporwave': 'Vaporwave',
    'stealth-mode': 'Stealth Mode',
    'retro-arcade': 'Retro Arcade',
    'amethyst': 'Amethyst',
    'blood-moon': 'Blood Moon',
    'toxic-green': 'Toxic Green'
  },
  aliases: { dark: 'dark-galaxy', neon: 'aurora-glass', glass: 'sunset-glass', mono: 'minimal-mono' },

  init() {
    const saved = localStorage.getItem('pb-theme') || localStorage.getItem('theme') || 'dark-galaxy';
    this.apply(saved);

    socket.on('theme-change', (data) => {
      this.apply(data.theme, false);
    });
  },

  apply(theme, broadcast = true) {
    theme = this.aliases[theme] || theme || 'dark-galaxy';
    if (!this.themes.includes(theme)) theme = 'dark-galaxy';
    this.current = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pb-theme', theme);
    localStorage.setItem('theme', theme);
    document.querySelectorAll('.theme-chip').forEach(el => {
      el.classList.toggle('active', el.dataset.theme === theme);
    });
    if (broadcast) {
      socket.emit('theme-change', { theme });
    }
  }
};

const Toast = {
  container: null,

  init() {
    this.container = document.createElement('div');
    this.container.className = 'toast-container';
    document.body.appendChild(this.container);
  },

  show(message, type = 'info', duration = 3000) {
    if (!this.container) this.init();
    const icons = { success: '✓', error: '✕', info: 'ℹ', warning: '⚠' };
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span>${icons[type] || ''}</span><span>${message}</span>`;
    this.container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      toast.style.transition = 'all .3s';
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }
};

function addRipple(e) {
  const btn = e.currentTarget;
  const rect = btn.getBoundingClientRect();
  const ripple = document.createElement('span');
  ripple.className = 'ripple';
  const size = Math.max(rect.width, rect.height);
  ripple.style.width = ripple.style.height = size + 'px';
  ripple.style.left = (e.clientX || e.touches?.[0]?.clientX || rect.left + rect.width/2) - rect.left - size/2 + 'px';
  ripple.style.top = (e.clientY || e.touches?.[0]?.clientY || rect.top + rect.height/2) - rect.top - size/2 + 'px';
  btn.appendChild(ripple);
  setTimeout(() => ripple.remove(), 600);
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.btn').forEach(btn => {
    btn.addEventListener('pointerdown', addRipple);
  });

  document.addEventListener('pointermove', (e) => {
    const btn = e.target.closest('.btn');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      btn.style.setProperty('--x', ((e.clientX - rect.left) / rect.width * 100) + '%');
      btn.style.setProperty('--y', ((e.clientY - rect.top) / rect.height * 100) + '%');
    }
  });

  ThemeManager.init();
  Toast.init();
  buildGlobalSettings();
  addFullscreenControl();
});

function haptic(style = 'light') {
  if (localStorage.getItem('phonelink-vibrate') === 'off') return;
  if (navigator.vibrate) {
    const patterns = { light: 10, medium: 25, heavy: 50 };
    navigator.vibrate(patterns[style] || 10);
  }
}

function setVibrationEnabled(enabled) {
  localStorage.setItem('phonelink-vibrate', enabled ? 'on' : 'off');
  document.querySelectorAll('[data-vibration-toggle]').forEach(el => { el.checked = enabled; });
}

function getControlSpeed(kind = 'keyboard') {
  const key = kind === 'presentation' ? 'phonelink-presentation-mouse-speed' : 'phonelink-keyboard-mouse-speed';
  return parseFloat(localStorage.getItem(key) || '4');
}

function setControlSpeed(kind, value) {
  const key = kind === 'presentation' ? 'phonelink-presentation-mouse-speed' : 'phonelink-keyboard-mouse-speed';
  localStorage.setItem(key, value);
  document.querySelectorAll(`[data-speed-control="${kind}"]`).forEach(el => { el.value = value; });
  document.dispatchEvent(new CustomEvent('control-speed-change', { detail: { kind, value: parseFloat(value) } }));
}

function requestAppFullscreen(target = document.documentElement) {
  haptic('light');
  const el = target || document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen();
  else if (document.exitFullscreen) document.exitFullscreen();
}

function addFullscreenControl() {
  document.querySelectorAll('.phone-header .flex.items-center').forEach(actions => {
    if (actions.querySelector('[data-fullscreen-btn]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-icon btn-compact';
    btn.dataset.fullscreenBtn = 'true';
    btn.title = 'Fullscreen';
    btn.textContent = '⛶';
    btn.onclick = () => requestAppFullscreen();
    actions.insertBefore(btn, actions.firstChild);
  });
}

function buildGlobalSettings() {
  if (document.getElementById('globalSettingsOverlay')) return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay settings-overlay';
  overlay.id = 'globalSettingsOverlay';
  overlay.innerHTML = `
    <div class="modal settings-modal">
      <div class="modal-header">
        <h2>Settings</h2>
        <button class="guide-close" type="button" onclick="closeGlobalSettings()">✕</button>
      </div>
      <div class="settings-section">
        <div class="label">Themes</div>
        <div class="theme-grid">
          ${ThemeManager.themes.map(t => `<button class="theme-chip" data-theme="${t}" onclick="ThemeManager.apply('${t}')">${ThemeManager.labels[t]}</button>`).join('')}
        </div>
      </div>
      <div class="settings-section">
        <label class="setting-row">
          <span><strong>Vibration</strong><small>Button taps feel physical.</small></span>
          <input type="checkbox" data-vibration-toggle ${localStorage.getItem('phonelink-vibrate') === 'off' ? '' : 'checked'} onchange="setVibrationEnabled(this.checked)">
        </label>
      </div>
      <div class="settings-section">
        <div class="label">Pointer Speed</div>
        <label class="speed-setting">
          <span>Keyboard mousepad</span>
          <input type="range" class="slider" min="1" max="10" step="0.5" value="${getControlSpeed('keyboard')}" data-speed-control="keyboard" oninput="setControlSpeed('keyboard', this.value)">
        </label>
        <label class="speed-setting">
          <span>Presentation mousepad</span>
          <input type="range" class="slider" min="1" max="10" step="0.5" value="${getControlSpeed('presentation')}" data-speed-control="presentation" oninput="setControlSpeed('presentation', this.value)">
        </label>
      </div>
      <div class="settings-section settings-actions">
        <button class="btn btn-primary" type="button" onclick="requestAppFullscreen()">⛶ Fullscreen</button>
        <button class="btn" type="button" onclick="closeGlobalSettings(); Guide?.open()">📖 Guide</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeGlobalSettings(); });
  document.body.appendChild(overlay);
  ThemeManager.apply(ThemeManager.current, false);

  document.querySelectorAll('.phone-header .flex.items-center').forEach(actions => {
    if (actions.querySelector('[data-settings-btn]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-icon btn-compact';
    btn.dataset.settingsBtn = 'true';
    btn.title = 'Settings';
    btn.textContent = '⚙';
    btn.onclick = () => openGlobalSettings();
    actions.insertBefore(btn, actions.firstChild);
  });
}

function openGlobalSettings() {
  document.getElementById('globalSettingsOverlay')?.classList.add('active');
  document.querySelectorAll('[data-vibration-toggle]').forEach(el => {
    el.checked = localStorage.getItem('phonelink-vibrate') !== 'off';
  });
}

function closeGlobalSettings() {
  document.getElementById('globalSettingsOverlay')?.classList.remove('active');
}

function throttle(fn, ms) {
  let last = 0;
  return function(...args) {
    const now = Date.now();
    if (now - last >= ms) {
      last = now;
      fn.apply(this, args);
    }
  };
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

socket.on('connect', () => { document.dispatchEvent(new CustomEvent('socket-connected')); });
socket.on('disconnect', () => { document.dispatchEvent(new CustomEvent('socket-disconnected')); });
socket.on('error-msg', (msg) => { Toast.show(msg, 'error'); });
socket.on('session-expired', () => { Toast.show('Session expired', 'error', 5000); });

function buildPhoneNav(activeMode) {
  const sessionId = PhoneBridge.getSessionFromURL();
  if (!sessionId) return;
  document.querySelector('.phone-layout')?.classList.add('has-phone-nav');
  const modes = [
    { id: 'mobile', icon: '⌂', label: 'Home', mode: 'home' },
    { id: 'presentation', icon: '🎬', label: 'Present', mode: 'presentation' },
    { id: 'media', icon: '🎵', label: 'Media', mode: 'media' },
    { id: 'keyboard', icon: '⌨️', label: 'Keys', mode: 'keyboard' },
    { id: 'whiteboard', icon: '🎨', label: 'Board', mode: 'whiteboard' },
    { id: 'keyboard-builder', icon: '🔧', label: 'Custom', mode: 'builder' }
  ];

  const nav = document.createElement('nav');
  nav.className = 'phone-nav';
  modes.forEach(m => {
    const a = document.createElement('a');
    a.href = `/controller.html?session=${sessionId}${m.mode === 'home' || m.mode === 'mobile' ? '' : `&mode=${m.mode}`}`;
    a.className = m.id === activeMode ? 'active' : '';
    a.innerHTML = `<span class="nav-icon">${m.icon}</span>${m.label}`;
    nav.appendChild(a);
  });
  document.body.appendChild(nav);
}

const Guide = {
  steps: [], currentStep: 0, overlay: null,
  init(steps) { this.steps = steps; this.currentStep = 0; this._buildOverlay(); },
  _buildOverlay() {
    if (this.overlay) this.overlay.remove();
    const ol = document.createElement('div');
    ol.className = 'guide-overlay';
    ol.id = 'guideOverlay';
    ol.innerHTML = `<div class="guide-card"><div class="guide-header"><h2>📖 Guide</h2><button class="guide-close" onclick="Guide.close()">✕</button></div><div class="guide-body" id="guideBody"></div><div class="guide-footer"><div class="guide-dots" id="guideDots"></div><div style="display:flex;gap:.4rem"><button class="guide-nav-btn" id="guidePrev" onclick="Guide.prev()">← Back</button><button class="guide-nav-btn primary" id="guideNext" onclick="Guide.next()">Next →</button></div></div></div>`;
    document.body.appendChild(ol);
    this.overlay = ol;
    this._renderSteps();
    this._renderDots();
  },
  _renderSteps() {
    const body = document.getElementById('guideBody');
    body.innerHTML = '';
    this.steps.forEach((s, i) => {
      const div = document.createElement('div');
      div.className = 'guide-step' + (i === this.currentStep ? ' active' : '');
      div.innerHTML = `<div class="step-icon">${s.icon || '📌'}</div><h3>${s.title}</h3><p>${s.description}</p>${s.tip ? `<div class="tip">💡 ${s.tip}</div>` : ''}`;
      body.appendChild(div);
    });
    this._updateNav();
  },
  _renderDots() {
    const dots = document.getElementById('guideDots');
    dots.innerHTML = '';
    this.steps.forEach((_, i) => {
      const d = document.createElement('div');
      d.className = 'guide-dot' + (i === this.currentStep ? ' active' : '');
      d.onclick = () => { this.currentStep = i; this._update(); };
      dots.appendChild(d);
    });
  },
  _update() {
    document.querySelectorAll('.guide-step').forEach((s, i) => s.classList.toggle('active', i === this.currentStep));
    document.querySelectorAll('.guide-dot').forEach((d, i) => d.classList.toggle('active', i === this.currentStep));
    this._updateNav();
  },
  _updateNav() {
    const prev = document.getElementById('guidePrev');
    const next = document.getElementById('guideNext');
    if (prev) prev.style.visibility = this.currentStep === 0 ? 'hidden' : 'visible';
    if (next) next.textContent = this.currentStep === this.steps.length - 1 ? 'Done ✓' : 'Next →';
  },
  open() { this.currentStep = 0; this._update(); this.overlay?.classList.add('active'); },
  close() { this.overlay?.classList.remove('active'); },
  next() { if (this.currentStep < this.steps.length - 1) { this.currentStep++; this._update(); } else this.close(); },
  prev() { if (this.currentStep > 0) { this.currentStep--; this._update(); } }
};
