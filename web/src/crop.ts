/* The square a portrait is cut from: a control over a picture.

   The square is moved by dragging it (mouse, pen or finger), resized with the slider or the corner handle,
   and with the keyboard when it has the focus: the arrow keys move it (Shift for larger steps), + and −
   resize it about its middle. A round and a square preview follow along.

   Units. The API wants `{x, y, size}` in pixels of the STORED picture: the one the image function wrote
   after turning it upright and scaling it to at most 2400 pixels a side (services/api/src/core/images.ts,
   `squareIn`). The control works in the natural pixels of the image it shows and converts on the way in
   and out: for a stored picture the two are the same; for a file just chosen, `storedSize` says what the
   server will make of it (the browser shows the file upright by its orientation tag, as the server does). */
import { u } from './core.ts';
import { STORED_MAX } from './story-api.ts';
import type { Crop } from './story-api.ts';

export interface CropOptions {
  /** The control's id; its parts are `<id>-…`. */
  id: string;
  /** The picture: an object URL of a chosen file, or a stored picture's address. */
  src: string;
  /** The stored picture's size, when it is one; left out for a file that has not been sent yet. */
  stored?: { width: number; height: number } | null;
  /** The square to begin with, in stored pixels; the middle of the picture when left out. */
  value?: Crop | null;
  /** What the previews are called ("beside your name"). */
  label?: string;
}

export interface CropControl {
  /** The square in stored pixels; null until the picture has loaded (or when it could not be shown). */
  get(): Crop | null;
  /** Resolves true once the picture is shown and the square can be moved, false when it could not be loaded. */
  ready: Promise<boolean>;
  /** The element that takes the focus (the square itself). */
  frame: HTMLElement;
}

/** The size the image function stores a picture at: scaled down to fit `STORED_MAX` a side, never up. */
export function storedSize(naturalWidth: number, naturalHeight: number): { width: number; height: number } {
  const k = Math.min(1, STORED_MAX / Math.max(naturalWidth, naturalHeight, 1));
  return { width: Math.max(1, Math.round(naturalWidth * k)), height: Math.max(1, Math.round(naturalHeight * k)) };
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

export function cropControl(box: HTMLElement, o: CropOptions): CropControl {
  const id = o.id, esc = u.esc;
  box.innerHTML = '<div class="crop" id="' + id + '">' +
    '<div class="crop-view"><div class="crop-stage" id="' + id + '-stage"><img id="' + id + '-img" alt="The whole picture" draggable="false">' +
    '<div class="crop-frame" id="' + id + '-frame" tabindex="0" role="application" aria-roledescription="movable square" aria-label="The square used as your portrait" aria-describedby="' + id + '-keys ' + id + '-pos" hidden>' +
    '<span class="crop-handle" id="' + id + '-handle" aria-hidden="true"></span></div></div>' +
    '<p class="crop-msg note" id="' + id + '-msg" role="status">Opening the picture…</p></div>' +
    '<div class="crop-side" id="' + id + '-side" hidden>' +
    '<div class="crop-prevs" aria-hidden="true"><span class="crop-prev round"><img id="' + id + '-p1" alt="" draggable="false"></span><span class="crop-prev"><img id="' + id + '-p2" alt="" draggable="false"></span></div>' +
    '<p class="hint">' + esc(o.label || 'How the portrait will look: round beside your name, square on your page.') + '</p>' +
    '<div class="field"><label for="' + id + '-size">Size of the square</label><input type="range" id="' + id + '-size" min="0" max="100" step="1" value="100"></div>' +
    '<p class="hint" id="' + id + '-keys">Drag the square to move it and pull its corner to resize it. With the keyboard: the arrow keys move it, + and − make it larger or smaller.</p>' +
    '<p><button type="button" class="btn quiet small" id="' + id + '-mid">Put the square in the middle</button></p>' +
    '<p class="sr" id="' + id + '-pos" aria-live="polite"></p></div></div>';

  const img = u.el(id + '-img', HTMLImageElement), stage = u.el(id + '-stage'), frame = u.el(id + '-frame'), handle = u.el(id + '-handle');
  const slider = u.el(id + '-size', HTMLInputElement), msg = u.el(id + '-msg'), side = u.el(id + '-side'), pos = u.el(id + '-pos');
  const prevs = [u.el(id + '-p1', HTMLImageElement), u.el(id + '-p2', HTMLImageElement)];
  /* the square in natural pixels of the shown image; nw × nh is that image, k turns natural into stored pixels */
  let nw = 0, nh = 0, k = 1, x = 0, y = 0, size = 0, min = 16, loaded = false;
  const say = u.debounce(() => { pos.textContent = 'The square is ' + Math.round(size / Math.min(nw, nh) * 100) + '% of the shorter side, ' + Math.round(x / nw * 100) + '% from the left and ' + Math.round(y / nh * 100) + '% from the top.'; }, 400);

  function draw(): void {
    frame.style.left = (x / nw * 100) + '%'; frame.style.top = (y / nh * 100) + '%';
    frame.style.width = (size / nw * 100) + '%'; frame.style.height = (size / nh * 100) + '%';
    prevs.forEach((p) => { p.style.width = (nw / size * 100) + '%'; p.style.left = (-x / size * 100) + '%'; p.style.top = (-y / size * 100) + '%'; });
    const pct = Math.round(size / Math.min(nw, nh) * 100);
    slider.value = String(pct); slider.setAttribute('aria-valuetext', pct + '% of the shorter side');
    say();
  }
  /* keeps the square inside the picture, whatever was asked for */
  function put(nx: number, ny: number, ns: number): void {
    size = clamp(ns, min, Math.min(nw, nh));
    x = clamp(nx, 0, nw - size); y = clamp(ny, 0, nh - size);
    draw();
  }
  /* a new size about the square's middle */
  function resize(ns: number): void { const s = clamp(ns, min, Math.min(nw, nh)); put(x + (size - s) / 2, y + (size - s) / 2, s); }
  function middle(): void { const s = Math.min(nw, nh); put((nw - s) / 2, (nh - s) / 2, s); }

  const ready = new Promise<boolean>((resolve) => {
    img.addEventListener('load', () => {
      nw = img.naturalWidth; nh = img.naturalHeight;
      if (!nw || !nh) { msg.textContent = 'The picture could not be shown.'; resolve(false); return; }
      stage.style.setProperty('--crop-ar', String(nw / nh)); stage.hidden = false;
      const stored = o.stored && o.stored.width > 0 ? o.stored : storedSize(nw, nh);
      k = stored.width / nw;
      /* never smaller than the API allows (16 stored pixels), nor than can be taken hold of */
      min = Math.min(Math.min(nw, nh), Math.max(16 / k, Math.min(nw, nh) * 0.1));
      if (o.value) put(o.value.x / k, o.value.y / k, o.value.size / k); else middle();
      prevs.forEach((p) => { p.src = img.src; });
      loaded = true; frame.hidden = false; side.hidden = false; msg.hidden = true;
      resolve(true);
    });
    img.addEventListener('error', () => { msg.textContent = 'The picture could not be shown here.'; stage.hidden = true; resolve(false); });
  });
  stage.hidden = true;
  img.src = o.src;

  /* dragging: the square moves, the handle resizes from the top left corner */
  function drag(el: HTMLElement, move: (dx: number, dy: number, x0: number, y0: number, s0: number) => void): void {
    el.addEventListener('pointerdown', (e) => {
      if (!loaded || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault(); e.stopPropagation();
      const per = nw / (stage.clientWidth || 1), px = e.clientX, py = e.clientY, x0 = x, y0 = y, s0 = size;
      el.setPointerCapture(e.pointerId);
      frame.classList.add('dragging');
      if (document.activeElement !== frame) frame.focus({ preventScroll: true });
      function on(ev: PointerEvent): void { if (ev.pointerId === e.pointerId) move((ev.clientX - px) * per, (ev.clientY - py) * per, x0, y0, s0); }
      function off(ev: PointerEvent): void {
        if (ev.pointerId !== e.pointerId) return;
        el.removeEventListener('pointermove', on); el.removeEventListener('pointerup', off); el.removeEventListener('pointercancel', off);
        frame.classList.remove('dragging');
      }
      el.addEventListener('pointermove', on); el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off);
    });
  }
  drag(frame, (dx, dy, x0, y0, s0) => { put(x0 + dx, y0 + dy, s0); });
  drag(handle, (dx, dy, x0, y0, s0) => { put(x0, y0, clamp(s0 + Math.max(dx, dy), min, Math.min(nw - x0, nh - y0))); });

  frame.addEventListener('keydown', (e) => {
    if (!loaded || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = Math.max(1, Math.min(nw, nh) * (e.shiftKey ? 0.1 : 0.02));
    if (e.key === 'ArrowLeft') put(x - step, y, size);
    else if (e.key === 'ArrowRight') put(x + step, y, size);
    else if (e.key === 'ArrowUp') put(x, y - step, size);
    else if (e.key === 'ArrowDown') put(x, y + step, size);
    else if (e.key === '+' || e.key === '=') resize(size + Math.min(nw, nh) * 0.05);
    else if (e.key === '-' || e.key === '_') resize(size - Math.min(nw, nh) * 0.05);
    else return;
    e.preventDefault();
  });
  slider.addEventListener('input', () => { if (loaded) resize(Number(slider.value) / 100 * Math.min(nw, nh)); });
  u.el(id + '-mid').addEventListener('click', () => { if (loaded) { middle(); frame.focus(); } });

  return {
    get: () => {
      if (!loaded) return null;
      const w = Math.round(nw * k), h = Math.round(nh * k), s = clamp(Math.round(size * k), 1, Math.min(w, h));
      return { x: clamp(Math.round(x * k), 0, w - s), y: clamp(Math.round(y * k), 0, h - s), size: s };
    },
    ready, frame,
  };
}
