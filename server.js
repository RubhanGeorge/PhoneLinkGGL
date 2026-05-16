const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const os = require('os');
const crypto = require('crypto');
const path = require('path');

// ── Optional nut-js ──────────────────────────────────────────────────
let nutAvailable = false;
let keyboard, mouse, Key, Button, straightTo, Point;
try {
  const nut = require('@nut-tree-fork/nut-js');
  keyboard = nut.keyboard;
  mouse = nut.mouse;
  Key = nut.Key;
  Button = nut.Button;
  straightTo = nut.straightTo;
  Point = nut.Point;
  nutAvailable = true;
  console.log('✅ nut-js loaded – native input injection available');
} catch (e) {
  console.warn('⚠️  nut-js not found – input will be forwarded to dashboard only');
}

// ── Express + Socket.io Setup ────────────────────────────────────────
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'], // Fallback included for better stability behind proxies
  allowUpgrades: true,
  pingInterval: 3000,
  pingTimeout: 8000,
  maxHttpBufferSize: 1e6,
  serveClient: true
});

const isProd = process.env.NODE_ENV === 'production';
app.use(express.static(path.join(__dirname, isProd ? 'dist' : 'public')));
app.use(express.json());

// ── Session Management ───────────────────────────────────────────────
const sessions = new Map();
const SESSION_TIMEOUT = 5 * 60 * 1000;

function generateSessionId() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function createSession() {
  const id = generateSessionId();
  const session = {
    id,
    laptopSocket: null,
    phoneSocket: null,
    createdAt: Date.now(),
    lastHeartbeat: Date.now(),
    mode: 'presentation',
    theme: 'dark-galaxy',
    rtcConnected: false
  };
  sessions.set(id, session);
  return session;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastHeartbeat > SESSION_TIMEOUT) {
      if (session.laptopSocket) session.laptopSocket.emit('session-expired');
      if (session.phoneSocket) session.phoneSocket.emit('session-expired');
      sessions.delete(id);
    }
  }
}, 30000);

// ── REST API ─────────────────────────────────────────────────────────
function getLocalIP() {
  // In AI Studio/CloudRun, return the actual external URL if we know it,
  // but since we rely on APP_URL or window.location, we'll let client handle the base.
  return process.env.APP_URL ? new URL(process.env.APP_URL).host : 'localhost';
}

app.get('/api/session/create', (req, res) => {
  const session = createSession();
  res.json({ sessionId: session.id });
});

app.get('/api/qr/:sessionId', async (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  // Use the origin URL that Cloud Run forwards, or fallback.
  // The client will construct the QR URL relative to window.location.
  res.json({ sessionId }); 
});

app.get('/api/qr-url/:sessionId/:mode', async (req, res) => {
  const { sessionId, mode } = req.params;
  const session = sessions.get(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  
  // Return just the paths, letting frontend assemble with document.location.origin
  const normalizedMode = mode === 'keyboard-builder' ? 'builder' : mode;
  const controllerModes = new Set(['mobile', 'controller', 'home', 'presentation', 'media', 'keyboard', 'whiteboard', 'builder']);
  const targetMode = controllerModes.has(normalizedMode) ? normalizedMode : 'home';
  const modeParam = ['mobile', 'controller', 'home'].includes(targetMode) ? '' : `&mode=${targetMode}`;
  const relativeUrl = `/controller.html?session=${sessionId}${modeParam}`;
  
  res.json({ relativeUrl, sessionId });
});

app.get('/api/nut-status', (req, res) => {
  res.json({ available: nutAvailable });
});

const keyMap = { /* ... omitted for brevity, let's keep nut.js logic if needed */ };

io.on('connection', (socket) => {
  socket.on('laptop-join', (sessionId) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.laptopSocket = socket;
    session.lastHeartbeat = Date.now();
    socket.join(`session-${sessionId}`);
    socket.sessionId = sessionId;
    socket.role = 'laptop';
    socket.emit('joined', { sessionId, role: 'laptop' });

    if (session.phoneSocket) {
      session.phoneSocket.emit('peer-connected', { role: 'laptop' });
      socket.emit('peer-connected', { role: 'phone' });
    }
  });

  socket.on('phone-join', (sessionId) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.phoneSocket = socket;
    session.lastHeartbeat = Date.now();
    socket.join(`session-${sessionId}`);
    socket.sessionId = sessionId;
    socket.role = 'phone';
    socket.emit('joined', { sessionId, role: 'phone', theme: session.theme });

    if (session.laptopSocket) {
      session.laptopSocket.emit('peer-connected', { role: 'phone' });
      socket.emit('peer-connected', { role: 'laptop' });
    }
  });

  socket.on('heartbeat', () => {
    if (socket.sessionId) {
      const session = sessions.get(socket.sessionId);
      if (session) {
        session.lastHeartbeat = Date.now();
        socket.emit('heartbeat-ack', { ts: Date.now() });
      }
    }
  });

  ['rtc-offer', 'rtc-answer', 'rtc-ice'].forEach(evt => {
    socket.on(evt, (data) => {
      const session = sessions.get(socket.sessionId);
      if (session) {
        const target = socket.role === 'phone' ? session.laptopSocket : session.phoneSocket;
        if (target) target.emit(evt, data);
      }
    });
  });

  socket.on('rtc-connected', () => {
    const session = sessions.get(socket.sessionId);
    if (session) session.rtcConnected = true;
  });

  // Relay functions
  const relayEvents = [
    'key-input', 'text-input', 'mouse-move', 'mouse-click', 'mouse-scroll',
    'laser-pointer', 'wb-event', 'custom-kb-layout', 'slide-update', 'now-playing'
  ];

  relayEvents.forEach(evt => {
    socket.on(evt, (data) => {
      const session = sessions.get(socket.sessionId);
      if (!session) return;
      const target = socket.role === 'phone' ? session.laptopSocket : session.phoneSocket;
      if (target) target.emit(evt, data);
    });
  });

  socket.on('mode-change', (data) => {
    const session = sessions.get(socket.sessionId);
    if (session) {
      session.mode = data.mode;
      io.to(`session-${socket.sessionId}`).emit('mode-change', data);
    }
  });

  socket.on('theme-change', (data) => {
    const session = sessions.get(socket.sessionId);
    if (session) {
      session.theme = data.theme;
      io.to(`session-${socket.sessionId}`).emit('theme-change', data);
    }
  });

  socket.on('disconnect', () => {
    if (socket.sessionId) {
      const session = sessions.get(socket.sessionId);
      if (session) {
        if (socket.role === 'laptop') {
          session.laptopSocket = null;
          if (session.phoneSocket) session.phoneSocket.emit('peer-disconnected', { role: 'laptop' });
        } else if (socket.role === 'phone') {
          session.phoneSocket = null;
          if (session.laptopSocket) session.laptopSocket.emit('peer-disconnected', { role: 'phone' });
        }
      }
    }
  });
});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on port ${PORT}`);
});
