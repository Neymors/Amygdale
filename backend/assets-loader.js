/**
 * Amygdalé — Loader de activos .md (Opción B: lectura en runtime)
 *
 * Fuente de verdad:
 *   .md  → definición del activo (ticker, mercado, moneda, categoría, tesis, notas)
 *          y, opcionalmente, cantidad / precio_compra / dias.
 *   localStorage / backup JSON / cifrado → posiciones cargadas desde la UI,
 *          historial, cachés y configuración. SIEMPRE ganan sobre el .md.
 *
 * Regla anti-sobrescritura:
 *   - Las posiciones que vienen del .md se marcan con fromMd:true.
 *   - Nunca se persisten en localStorage (Storage.set las filtra).
 *   - Si ya hay una posición guardada con el mismo ticker, el .md no la pisa.
 *
 * Se carga DESPUÉS de script.js (comparte Storage, State, CONFIG, renderAll).
 */
'use strict';

const AssetsMD = (() => {
  const CFG = {
    DIR: './assets-md/',
    INDEX: './assets-md/index.json',
    LS_CACHE: 'amygdale_assets_md_v2',
    TTL: 30 * 60 * 1000,
    REQUIRED: ['ticker', 'mercado', 'moneda_base', 'categoria'],
    ENUMS: {
      mercado: ['BYMA', 'US', 'CRYPTO'],
      moneda_base: ['ARS', 'USD'],
      categoria: ['CEDEAR', 'BONO', 'LETRA', 'ACCION', 'CRYPTO']
    },
    ALIASES: { CRIPTO: 'CRYPTO', CRIPTOMONEDA: 'CRYPTO', ACCIONES: 'ACCION', 'ACCIÓN': 'ACCION' },
    MARKED_CDN: 'https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js'
  };

  const state = { assets: [], positions: [], issues: [] };

  /* ───────── Parser YAML mínimo (clave: valor, listas inline, números) ───────── */
  function parseScalar(raw) {
    const v = raw.trim();
    if (v === '') return '';
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
    if (v.startsWith('[') && v.endsWith(']')) {
      return v.slice(1, -1).split(',').map(s => parseScalar(s)).filter(s => s !== '');
    }
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    if (v === 'true') return true;
    if (v === 'false') return false;
    return v;
  }

  function parseFrontmatter(text) {
    const clean = text.replace(/^\uFEFF/, '');
    // 1) Formato con vallas ---  ...  ---
    // 2) Formato sin vallas: l\u00EDneas "clave: valor" al inicio, hasta la primera l\u00EDnea en blanco
    let block, body;
    const m = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (m) {
      block = m[1]; body = m[2];
    } else {
      const lines = clean.split(/\r?\n/);
      let n = 0;
      while (n < lines.length && /^[A-Za-z_][\w-]*\s*:/.test(lines[n])) n++;
      if (n === 0) return { meta: null, body: clean };
      block = lines.slice(0, n).join('\n');
      body = lines.slice(n).join('\n');
    }
    const meta = {};
    block.split(/\r?\n/).forEach(line => {
      if (!line.trim() || line.trim().startsWith('#')) return;
      const i = line.indexOf(':');
      if (i < 1) return;
      meta[line.slice(0, i).trim()] = parseScalar(line.slice(i + 1));
    });
    return { meta, body };
  }

  /* ───────── Validación ───────── */
  function validate(file, meta) {
    const issues = [];
    if (!meta) return [`${file}: sin encabezado YAML (---).`];
    CFG.REQUIRED.forEach(k => {
      if (meta[k] === undefined || meta[k] === '') issues.push(`${file}: falta el campo "${k}".`);
    });
    Object.entries(CFG.ENUMS).forEach(([k, allowed]) => {
      if (meta[k] && !allowed.includes(String(meta[k]).toUpperCase())) {
        issues.push(`${file}: "${k}" inválido (${meta[k]}). Valores: ${allowed.join(', ')}.`);
      }
    });
    ['cantidad', 'precio_compra'].forEach(k => {
      if (meta[k] !== undefined && !(typeof meta[k] === 'number' && meta[k] > 0)) {
        issues.push(`${file}: "${k}" debe ser un número positivo.`);
      }
    });
    if ((meta.cantidad !== undefined) !== (meta.precio_compra !== undefined)) {
      issues.push(`${file}: "cantidad" y "precio_compra" deben ir juntos.`);
    }
    return issues;
  }

  /* ───────── Markdown → HTML sanitizado ───────── */
  function ensureMarked() {
    if (window.marked) return Promise.resolve(true);
    return new Promise(resolve => {
      const s = document.createElement('script');
      s.src = CFG.MARKED_CDN;
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  function sanitize(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,iframe,object,embed,style,link,meta').forEach(n => n.remove());
    doc.body.querySelectorAll('*').forEach(el => {
      [...el.attributes].forEach(a => {
        const name = a.name.toLowerCase();
        const val = a.value.trim().toLowerCase();
        if (name.startsWith('on') || ((name === 'href' || name === 'src') && val.startsWith('javascript:'))) {
          el.removeAttribute(a.name);
        }
      });
    });
    return doc.body.innerHTML;
  }

  function renderMarkdown(md) {
    if (window.marked) return sanitize(window.marked.parse(md));
    // Fallback sin librería: párrafos escapados
    return md.split(/\n{2,}/).map(p => `<p>${escapeHtml(p)}</p>`).join('');
  }

  /* ───────── Carga + caché ───────── */
  async function fetchText(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
    return res.text();
  }

  async function fetchAll() {
    const idxRaw = JSON.parse(await fetchText(CFG.INDEX));
    const listed = Array.isArray(idxRaw) ? idxRaw : idxRaw.files;
    const files = Array.isArray(listed) ? [...new Set(listed.map(f => String(f).trim()).filter(Boolean))] : listed;
    if (!Array.isArray(files)) throw new Error('index.json inválido: se esperaba { "files": [...] }');
    const settled = await Promise.allSettled(files.map(f => fetchText(CFG.DIR + f).then(t => ({ file: f, text: t }))));
    const raw = [];
    const errors = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') raw.push(r.value);
      else errors.push(`${files[i]}: no se pudo leer (${r.reason.message}).`);
    });
    return { raw, errors };
  }

  function readCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CFG.LS_CACHE));
      return c && Array.isArray(c.raw) ? c : null;
    } catch { return null; }
  }

  function writeCache(raw) {
    try { localStorage.setItem(CFG.LS_CACHE, JSON.stringify({ ts: Date.now(), raw })); } catch { /* cuota */ }
  }

  function build(raw, fetchErrors = []) {
    state.assets = [];
    state.issues = [...fetchErrors];
    const seen = new Set();
    const seenFiles = new Set();
    raw.forEach(({ file, text }) => {
      if (seenFiles.has(file)) return; // mismo archivo listado dos veces
      seenFiles.add(file);
      const { meta, body } = parseFrontmatter(text);
      if (meta) {
        ['mercado', 'categoria', 'moneda_base'].forEach(k => {
          if (typeof meta[k] === 'string') {
            const up = meta[k].trim().toUpperCase();
            meta[k] = CFG.ALIASES[up] || up;
          }
        });
      }
      const issues = validate(file, meta);
      state.issues.push(...issues);
      if (!meta || !meta.ticker || !meta.mercado) return; // sin lo mínimo no se usa
      const ticker = String(meta.ticker).toUpperCase().trim();
      if (seen.has(ticker)) { state.issues.push(`${file}: ticker duplicado (${ticker}), se ignora.`); return; }
      seen.add(ticker);
      state.assets.push({ file, ticker, meta, body });
    });
    state.positions = state.assets
      .filter(a => typeof a.meta.cantidad === 'number' && typeof a.meta.precio_compra === 'number'
        && a.meta.cantidad > 0 && a.meta.precio_compra > 0)
      .map(a => {
        const cat = String(a.meta.categoria || '').toUpperCase();
        return {
          ticker: a.ticker,
          type: (cat === 'BONO' || cat === 'LETRA') ? 'BONO' : cat === 'CRYPTO' ? 'CRYPTO' : 'ACCION',
          qty: a.meta.cantidad,
          ppc: a.meta.precio_compra,
          currency: String(a.meta.moneda_base || 'USD').toUpperCase(),
          days: Number(a.meta.dias) || 0,
          fromMd: true
        };
      });
  }

  /* ───────── Convivencia con localStorage ───────── */
  function patchStorage() {
    if (typeof Storage === 'undefined' || Storage.__mdPatched) return;
    const origGet = Storage.get.bind(Storage);
    const origSet = Storage.set.bind(Storage);

    Storage.get = (key, fallback) => {
      const data = origGet(key, fallback);
      if (key === CONFIG.LS_POSITIONS && Array.isArray(data)) {
        const saved = data.filter(p => !p.fromMd);
        const have = new Set(saved.map(p => p.ticker.toUpperCase()));
        return [...saved, ...state.positions.filter(p => !have.has(p.ticker))];
      }
      return data;
    };
    Storage.set = (key, value) => {
      if (key === CONFIG.LS_POSITIONS && Array.isArray(value)) value = value.filter(p => !p.fromMd);
      return origSet(key, value);
    };
    Storage.__mdPatched = true;
  }

  async function mergeIntoState() {
    if (typeof State === 'undefined' || !Array.isArray(State.positions)) return;
    const have = new Set(State.positions.map(p => p.ticker.toUpperCase()));
    const add = state.positions.filter(p => !have.has(p.ticker));
    if (add.length) {
      State.positions.push(...add.map(p => ({ ...p })));
      if (typeof renderAll === 'function') await renderAll();
    }
  }

  /* ───────── UI: banner + fichas ───────── */
  function renderBanner() {
    const el = document.getElementById('assetsBanner');
    if (!el) return;
    if (!state.issues.length) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = `<strong>Activos .md:</strong> ${state.issues.length} aviso(s)
      <ul>${state.issues.map(i => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;
    console.warn('[AssetsMD]', state.issues);
  }

  function renderPanel() {
    const host = document.getElementById('assetsList');
    if (!host) return;
    if (!state.assets.length) {
      host.innerHTML = '<p class="empty-row">No hay fichas en /assets-md/.</p>';
      return;
    }
    host.innerHTML = state.assets.map(a => `
      <article class="asset-note">
        <header class="asset-note-head">
          <h3>${escapeHtml(a.ticker)}</h3>
          <span class="asset-tag">${escapeHtml(String(a.meta.categoria || '—'))} · ${escapeHtml(String(a.meta.mercado))} · ${escapeHtml(String(a.meta.moneda_base || '—'))}</span>
        </header>
        ${a.meta.tesis_corta ? `<p class="asset-thesis">${escapeHtml(String(a.meta.tesis_corta))}</p>` : ''}
        <details>
          <summary>Ver análisis</summary>
          <div class="md-body">${renderMarkdown(a.body)}</div>
        </details>
      </article>`).join('');
  }

  /* ───────── Init ───────── */
  async function init() {
    const cached = readCache();
    const fresh = cached && (Date.now() - cached.ts < CFG.TTL);

    if (fresh) {
      build(cached.raw);
    } else {
      try {
        const { raw, errors } = await fetchAll();
        if (raw.length) writeCache(raw);
        build(raw.length ? raw : (cached ? cached.raw : []), errors);
      } catch (e) {
        console.error('[AssetsMD]', e);
        build(cached ? cached.raw : [], [`No se pudo cargar /assets-md/ (${e.message}). ${cached ? 'Usando caché local.' : ''}`]);
      }
    }

    await ensureMarked();
    renderBanner();
    renderPanel();
    await mergeIntoState();
  }

  patchStorage();
  document.addEventListener('DOMContentLoaded', init);

  return { state, init, parseFrontmatter, validate };
})();