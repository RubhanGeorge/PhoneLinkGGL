/**
 * PhoneLink – Whiteboard Core v4
 */
(function () {
  'use strict';

  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const uid   = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

  function createWhiteboard(options) {
    const canvas = options.canvas;
    const ctx    = canvas.getContext('2d', { alpha: false, desynchronized: true });
    const onSend = options.send || null;
    const onDraw = options.onDraw || null;

    const S = {
      elements  : [],
      redo      : [],
      live      : null,
      remoteLive: null,
      tool      : 'pen',
      color     : '#1e1e2e',
      fill      : 'none',
      size      : 3,
      opacity   : 1,
      zoom      : 1,
      panX      : 0,
      panY      : 0,
      drawing   : false,
      panning   : false,
      panStart  : null,
      rafId     : 0,
      dirty     : true,
      sentPoints: 0,
      pointerId : null,
    };

    function resize() {
      const W = canvas.offsetWidth  || 800;
      const H = canvas.offsetHeight || 600;
      const dpr = window.devicePixelRatio || 1;
      canvas.width  = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      markDirty();
    }

    function clientToWorld(cx, cy) {
      const r = canvas.getBoundingClientRect();
      return {
        x: (cx - r.left - S.panX) / S.zoom,
        y: (cy - r.top  - S.panY) / S.zoom,
      };
    }
    function worldToCanvas(wx, wy) {
      return { x: wx * S.zoom + S.panX, y: wy * S.zoom + S.panY };
    }
    function norm(wx, wy) {
      const W = canvas.offsetWidth  || 800;
      const H = canvas.offsetHeight || 600;
      return { x: wx / W, y: wy / H };
    }

    function makeElement(wx, wy) {
      const n = norm(wx, wy);
      const base = {
        id     : uid(),
        tool   : S.tool,
        color  : S.tool === 'eraser' ? '#ffffff' : S.color,
        fill   : S.fill,
        size   : S.tool === 'eraser' ? S.size * 4 : S.size,
        opacity: S.tool === 'eraser' ? 1 : S.opacity,
      };
      if (S.tool === 'pen' || S.tool === 'eraser') {
        return { ...base, type: 'path', points: [n] };
      }
      return { ...base, type: S.tool, x1: n.x, y1: n.y, x2: n.x, y2: n.y };
    }

    function emit(kind, payload) {
      if (onSend) onSend({ kind, payload });
    }

    let emitPending = false;
    function scheduleEmitDelta() {
      if (emitPending) return;
      emitPending = true;
      queueMicrotask(() => {
        emitPending = false;
        if (!S.live || !onSend) return;
        const el   = S.live;
        const from = S.sentPoints;
        if (el.type === 'path') {
          if (el.points.length <= from) return;
          const delta = el.points.slice(from);
          S.sentPoints = el.points.length;
          emit('delta', {
            id: el.id, tool: el.tool, color: el.color,
            size: el.size, opacity: el.opacity, points: delta,
          });
        } else {
          emit('live', el);
        }
      });
    }

    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      S.pointerId = e.pointerId;
      const { x, y } = clientToWorld(e.clientX, e.clientY);
      if (S.tool === 'hand') {
        S.panStart = { x: e.clientX - S.panX, y: e.clientY - S.panY };
        S.panning  = true;
        return;
      }
      S.drawing    = true;
      S.live       = makeElement(x, y);
      S.sentPoints = 0;
      markDirty();
      scheduleEmitDelta();
    }

    function onPointerMove(e) {
      if (e.pointerId !== S.pointerId && S.pointerId !== null) return;
      e.preventDefault();
      if (S.panning && S.panStart) {
        S.panX = e.clientX - S.panStart.x;
        S.panY = e.clientY - S.panStart.y;
        markDirty();
        return;
      }
      if (!S.drawing || !S.live) return;
      const events = (e.getCoalescedEvents ? e.getCoalescedEvents() : null) || [e];
      for (const ev of events) {
        const { x, y } = clientToWorld(ev.clientX, ev.clientY);
        if (S.live.type === 'path') {
          const pts  = S.live.points;
          const last = pts[pts.length - 1];
          const n    = norm(x, y);
          const dx = n.x - last.x, dy = n.y - last.y;
          if (dx * dx + dy * dy > 0.000001) pts.push(n);
        } else {
          const n   = norm(x, y);
          S.live.x2 = n.x;
          S.live.y2 = n.y;
        }
      }
      markDirty();
      scheduleEmitDelta();
    }

    function onPointerUp(e) {
      if (e.pointerId !== S.pointerId && S.pointerId !== null) return;
      e.preventDefault();
      S.panning   = false;
      S.panStart  = null;
      S.pointerId = null;
      if (!S.drawing || !S.live) return;
      S.drawing = false;
      const el = S.live;
      S.live = null;
      S.elements.push(el);
      S.redo = [];
      emit('add', el);
      emit('live', null);
      markDirty();
    }

    function markDirty() {
      S.dirty = true;
      if (!S.rafId) S.rafId = requestAnimationFrame(render);
    }

    function applyCtxStyle(el) {
      ctx.globalAlpha = el.opacity ?? 1;
      ctx.strokeStyle = el.color || '#111';
      ctx.fillStyle   = el.fill === 'solid' ? (el.color || '#111') : 'transparent';
      ctx.lineWidth   = (el.size || 3) * S.zoom;
      ctx.lineCap     = 'round';
      ctx.lineJoin    = 'round';
      ctx.globalCompositeOperation = 'source-over';
      if (el.tool === 'eraser') {
        ctx.strokeStyle = '#ffffff';
        ctx.fillStyle   = '#ffffff';
      }
    }

    function drawElement(el) {
      if (!el) return;
      ctx.save();
      applyCtxStyle(el);
      const W = canvas.offsetWidth  || 800;
      const H = canvas.offsetHeight || 600;
      const d = (nx, ny) => ({
        x: nx * W * S.zoom + S.panX,
        y: ny * H * S.zoom + S.panY,
      });

      if (el.type === 'path') {
        const pts = el.points;
        if (!pts || pts.length === 0) { ctx.restore(); return; }
        const p0 = d(pts[0].x, pts[0].y);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        if (pts.length === 1) {
          ctx.arc(p0.x, p0.y, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          for (let i = 1; i < pts.length; i++) {
            const cur  = d(pts[i].x, pts[i].y);
            const prev = d(pts[i - 1].x, pts[i - 1].y);
            const mx   = (prev.x + cur.x) / 2;
            const my   = (prev.y + cur.y) / 2;
            ctx.quadraticCurveTo(prev.x, prev.y, mx, my);
          }
          const last = d(pts[pts.length - 1].x, pts[pts.length - 1].y);
          ctx.lineTo(last.x, last.y);
          ctx.stroke();
        }
      } else if (el.type === 'rect') {
        const a = d(el.x1, el.y1), b = d(el.x2, el.y2);
        ctx.beginPath();
        ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
        if (el.fill === 'solid') ctx.fill();
        ctx.stroke();
      } else if (el.type === 'ellipse') {
        const a = d(el.x1, el.y1), b = d(el.x2, el.y2);
        ctx.beginPath();
        ctx.ellipse((a.x + b.x)/2, (a.y + b.y)/2, Math.abs(b.x - a.x)/2, Math.abs(b.y - a.y)/2, 0, 0, Math.PI*2);
        if (el.fill === 'solid') ctx.fill();
        ctx.stroke();
      } else if (el.type === 'line' || el.type === 'arrow') {
        const a = d(el.x1, el.y1), b = d(el.x2, el.y2);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        if (el.type === 'arrow') {
          const angle = Math.atan2(b.y-a.y, b.x-a.x);
          const len = 20 * S.zoom;
          ctx.lineTo(b.x - len*Math.cos(angle - Math.PI/6), b.y - len*Math.sin(angle - Math.PI/6));
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - len*Math.cos(angle + Math.PI/6), b.y - len*Math.sin(angle + Math.PI/6));
        }
        ctx.stroke();
      } else if (el.type === 'diamond') {
        const a = d(el.x1, el.y1), b = d(el.x2, el.y2);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        ctx.beginPath();
        ctx.moveTo(cx, a.y); ctx.lineTo(b.x, cy);
        ctx.lineTo(cx, b.y); ctx.lineTo(a.x, cy);
        ctx.closePath();
        if (el.fill === 'solid') ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    function render() {
      S.rafId = 0;
      if (!S.dirty) return;
      S.dirty = false;
      const W = canvas.offsetWidth  || 800;
      const H = canvas.offsetHeight || 600;
      const dpr = window.devicePixelRatio || 1;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      S.elements.forEach(drawElement);
      drawElement(S.remoteLive);
      drawElement(S.live);
      onDraw?.();
    }

    function receive(event) {
      if (!event) return;
      switch (event.kind) {
        case 'delta': {
          const d = event.payload;
          if (!S.remoteLive || S.remoteLive.id !== d.id) {
            S.remoteLive = { id: d.id, type: 'path', tool: d.tool, color: d.color, size: d.size, opacity: d.opacity, points: [] };
          }
          S.remoteLive.points.push(...d.points);
          break;
        }
        case 'live':  S.remoteLive = event.payload; break;
        case 'add': {
          if (event.payload) {
            S.elements = S.elements.filter(e => e.id !== event.payload.id);
            S.elements.push(event.payload);
            if (S.remoteLive?.id === event.payload.id) S.remoteLive = null;
          }
          break;
        }
        case 'undo':  if (S.elements.length) S.redo.push(S.elements.pop()); break;
        case 'redo':  if (S.redo.length) S.elements.push(S.redo.pop()); break;
        case 'clear': S.elements = []; S.redo = []; S.remoteLive = null; break;
        case 'state': if (event.payload?.elements) S.elements = event.payload.elements; break;
      }
      markDirty();
    }

    function setTool(tool) {
      S.tool = tool;
      options.root?.querySelectorAll('[data-wb-tool]').forEach(btn =>
        btn.classList.toggle('active', btn.dataset.wbTool === tool)
      );
    }

    function setColor(c)   { S.color   = c; }
    function setSize(n)    { S.size    = Number(n) || 3; }
    function setFill(f)    { S.fill    = f; }

    function undo() { if (!S.elements.length) return; S.redo.push(S.elements.pop()); emit('undo', null); markDirty(); }
    function redo() { if (!S.redo.length) return; S.elements.push(S.redo.pop()); emit('redo', null); markDirty(); }
    function clear() { S.elements = []; S.redo = []; S.live = null; S.remoteLive = null; emit('clear', null); markDirty(); }
    function exportPNG() {
      const link = document.createElement('a');
      link.download = 'phonelink-whiteboard.png';
      link.href = canvas.toDataURL('image/png', 0.95);
      link.click();
    }
    function resetView() { S.zoom = 1; S.panX = 0; S.panY = 0; markDirty(); }

    const target = canvas;
    target.addEventListener('pointerdown',   onPointerDown,  { passive: false });
    target.addEventListener('pointermove',   onPointerMove,  { passive: false });
    target.addEventListener('pointerup',     onPointerUp,    { passive: false });
    target.addEventListener('pointercancel', onPointerUp,    { passive: false });
    
    // Zooming
    target.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.05 : 0.95;
      const r = canvas.getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      S.panX = cx - (cx - S.panX) * factor;
      S.panY = cy - (cy - S.panY) * factor;
      S.zoom = clamp(S.zoom * factor, 0.1, 20);
      markDirty();
    }, {passive:false});
    
    window.addEventListener('resize', resize);

    if (options.root) {
      options.root.querySelectorAll('[data-wb-tool]').forEach(btn =>
        btn.addEventListener('click', () => setTool(btn.dataset.wbTool))
      );
      options.root.querySelector('[data-wb-color]')?.addEventListener('input', e => setColor(e.target.value));
      options.root.querySelector('[data-wb-size]')?.addEventListener('input', e => setSize(e.target.value));
      options.root.querySelector('[data-wb-fill]')?.addEventListener('change', e => setFill(e.target.value));
      options.root.querySelector('[data-wb-undo]')?.addEventListener('click', undo);
      options.root.querySelector('[data-wb-redo]')?.addEventListener('click', redo);
      options.root.querySelector('[data-wb-clear]')?.addEventListener('click', clear);
      options.root.querySelector('[data-wb-export]')?.addEventListener('click', exportPNG);
      options.root.querySelector('[data-wb-reset]')?.addEventListener('click', resetView);
    }

    resize();
    setTool('pen');
    markDirty();

    return { receive, resize, setTool, setColor, setSize, setFill, undo, redo, clear, exportPNG, resetView, get state() { return S; } };
  }

  window.PhoneLinkWhiteboard = { create: createWhiteboard };
})();
