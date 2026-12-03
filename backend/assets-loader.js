/**
 * Amygdalé — Loader de activos .md
 *
 * Responsabilidad:
 *   - Leer /assets-md/index.json y los archivos .md.
 *   - Parsear el frontmatter y el cuerpo (boletos).
 *   - Pasar los datos a window.AmygdalePositions.syncFromMd() para actualizar la cartera.
 *   - Pasar precios estáticos (si existen) a window.AmygdaleFichas.
 *   - Renderizar las tarjetas visuales en #assetsList.
 *   - Exponer window.loadAssetsFromMd() para el botón ↻ Recargar.
 */
'use strict';

const AssetsMD = (() => {
  const CFG = {
    DIR: './assets-md/',
    INDEX: './assets-md/index.json',
    LS_CACHE: 'amygdale_assets_md_v3',
    TTL: 30 * 60 * 1000,
    MARKED_CDN: 'https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js'
  };

  const state = { assets: [], issues: [] };

  /* ───────── Utilidades de Markdown ───────── */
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

  /* ───────── Procesamiento ───────── */
  function processRaw(raw, fetchErrors = []) {
    state.assets = [];
    state.issues = [...fetchErrors];
    const seen = new Set();

    raw.forEach(({ file, text }) => {
      // Usar el parser oficial de script.js (v3.9)
      const parser = window.AmygdaleUtils?.parseFrontmatter || (() => ({ data: {}, body: text }));
      const { data: meta, body } = parser(text);

      if (!meta || !meta.ticker) {
        state.issues.push(`${file}: falta el campo obligatorio "ticker".`);
        return;
      }

      const ticker = String(meta.ticker).toUpperCase().trim();
      if (seen.has(ticker)) {
        state.issues.push(`${file}: ticker duplicado (${ticker}), se ignora.`);
        return;
      }
      seen.add(ticker);

      // Guardar el asset con el meta limpio y el body (necesario para calcular días)
      state.assets.push({ file, ticker, meta, body });
    });

    // 1. Actualizar posiciones en script.js
    if (window.AmygdalePositions) {
      const fichasParaSync = state.assets.map(a => ({
        ...a.meta,
        body: a.body // Pasamos el cuerpo para que extraiga las fechas de compra
      }));
      window.AmygdalePositions.syncFromMd(fichasParaSync);
    }

    // 2. Registrar overrides de precio (solo si el .md trae un campo "price")
    if (window.AmygdaleFichas) {
      const fichasConPrecio = state.assets
        .filter(a => Number(a.meta.price) > 0)
        .map(a => ({
          ticker: a.ticker,
          price: Number(a.meta.price),
          change: Number(a.meta.change) || 0,
          tir: a.meta.tir,
          name: a.meta.name || a.ticker
        }));
      window.AmygdaleFichas.registerMany(fichasConPrecio);
    }
  }

  /* ───────── UI ───────── */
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
    host.innerHTML = state.assets.map(a => {
      const tags = [a.meta.categoria, a.meta.mercado, a.meta.moneda_base].filter(Boolean).map(String);
      return `
      <article class="asset-note">
        <header class="asset-note-head">
          <h3>${escapeHtml(a.ticker)}</h3>
          <span class="asset-tag">${escapeHtml([...new Set(tags)].join(' · '))}</span>
        </header>
        ${a.meta.tesis_corta ? `<p class="asset-thesis">${escapeHtml(String(a.meta.tesis_corta))}</p>` : ''}
        <details>
          <summary>Ver análisis</summary>
          <div class="md-body">${renderMarkdown(a.body)}</div>
        </details>
      </article>`;
    }).join('');
  }

  /* ───────── Init + Recarga manual ───────── */
  async function load(forceFetch = false) {
    const cached = readCache();
    const isFresh = cached && (Date.now() - cached.ts < CFG.TTL);

    if (!forceFetch && isFresh) {
      processRaw(cached.raw);
    } else {
      try {
        const { raw, errors } = await fetchAll();
        if (raw.length) writeCache(raw);
        processRaw(raw.length ? raw : (cached ? cached.raw : []), errors);
      } catch (e) {
        console.error('[AssetsMD]', e);
        processRaw(cached ? cached.raw : [], [`No se pudo cargar /assets-md/ (${e.message}). ${cached ? 'Usando caché local.' : ''}`]);
      }
    }

    await ensureMarked();
    renderBanner();
    renderPanel();
  }

  // Exponer función para el botón "↻ Recargar" de script.js
  window.loadAssetsFromMd = () => load(true);

  document.addEventListener('DOMContentLoaded', () => load(false));

  return { state, load, processRaw };
})();
