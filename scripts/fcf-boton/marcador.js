/**
 * scripts/fcf-boton/marcador.js — el marcador «FCF → FemStats»
 * ─────────────────────────────────────────────────────────────────────────────
 * Desde el 23-10-2026 la FCF solo responde a navegadores. Este marcador se
 * pulsa con www.fcf.cat abierto: el navegador lee la API de la FCF —igual que
 * la lee la propia web al navegar— y guarda las respuestas en Supabase
 * (fcf_cache, SQL 06). El sync de los lunes lee de ahí.
 *
 * Pide exactamente las mismas direcciones que sync-actas-api.js y
 * sync-classificacio.js, para cada liga de LIGAS:
 *   · temporadas, competiciones y grupos (para resolver el grupId)
 *   · partidos y clasificación de cada grupo
 *   · las actas cerradas que no estén guardadas (desde el 30-11-2026, de la
 *     página de cada partido: la API de actas da 403), y las de los últimos
 *     DIAS_RELEER días otra vez si su copia tiene más de HORAS_COPIA horas,
 *     por si la FCF ha corregido alguna
 *
 * Son 32 ligas: para no llamar la atención de la FCF, cada pulsación trae como
 * mucho MAX_ACTAS actas, una tras otra y con pausa. Lo que falte lo trae la
 * siguiente pulsación (el recuadro lo dice). Va guardando a trozos, así que
 * cerrar la pestaña a medias no pierde lo ya leído.
 *
 * Si la web de la FCF no deja enviar a otra dirección, descarga un archivo
 * fcf-AAAA-MM-DD.json: se sube con  node scripts/fcf-boton/subir-archivo.js <archivo>
 *
 * No se instala tal cual: lleva __SB_URL__, __SB_ANON__, __CLAVE__ y __LIGAS__,
 * que rellena scripts/fcf-boton/generar.js (las ligas salen del workflow).
 * Al cambiar de temporada, TEMPORADA nueva aquí y en el workflow.
 * ─────────────────────────────────────────────────────────────────────────────
 */
(async () => {
  const SB = '__SB_URL__', ANON = '__SB_ANON__', CLAVE = '__CLAVE__';
  const LIGAS = __LIGAS__;
  const TEMPORADA = '2627';
  const DISCIPLINA_FEM = '19308237';       // Futbol Femení (igual que sync-actas-api.js)
  // 24-11-2026: a 0,7 s y 400 por pulsación la FCF cortaba con 403 tras ~250
  // peticiones. Más despacio, menos por pulsación y con algo de azar.
  const MAX_ACTAS = 150;
  const DIAS_RELEER = 15;
  const HORAS_COPIA = 72;
  const PAUSA_MS = 2000;
  // 30-11-2026: la FCF cortó con 403 tras ~77 peticiones, todas de preparación
  // (partidos y clasificación de las 32 ligas), antes de la primera acta. Cada
  // pulsación las repetía. Ahora el plan se guarda en este navegador unas horas
  // y las pulsaciones siguientes van directas a las actas.
  const PLAN_HORAS = 6;
  const ESPERA_403_H = 2;                  // tras un 403, no volver antes de esto
  const LS_PLAN = 'femstats_plan_v2_' + TEMPORADA, LS_403 = 'femstats_ultimo_403';
  // Actas de partidos suspendidos: se releen en cada pulsación (si su copia tiene
  // más de HORAS_COPIA) aunque pasen de DIAS_RELEER, por si el partido se reanuda.
  const LS_SUSP = 'femstats_suspendidas_' + TEMPORADA;
  const BASE = 'https://www.fcf.cat';
  const API = '/api/competition';

  if (location.origin !== BASE) { alert('Abre www.fcf.cat y pulsa el marcador allí.'); return; }
  if (window.__fcfFemStats) return;
  window.__fcfFemStats = true;

  const caja = document.createElement('div');
  caja.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:360px;padding:14px 16px;'
    + 'background:#1e1b4b;color:#fff;font:14px/1.4 system-ui,sans-serif;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.4);white-space:pre-line';
  document.body.appendChild(caja);
  const decir = t => { caja.textContent = 'FCF → FemStats\n' + t; };
  const cerrar = () => { window.__fcfFemStats = false; setTimeout(() => caja.remove(), 20000); };
  // localStorage de fcf.cat: sobrevive entre pulsaciones. Si falla, se sigue sin él.
  const ls = {
    get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const hora = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

  const ult403 = ls.get(LS_403);
  if (ult403 && Date.now() - ult403 < ESPERA_403_H * 36e5) {
    const hasta = hora(ult403 + ESPERA_403_H * 36e5);
    if (!confirm(`La FCF cortó con 403 a las ${hora(ult403)}. Mejor esperar hasta las ${hasta}: `
      + 'insistir antes puede alargar el bloqueo.\n\n¿Pulsar igualmente?')) {
      decir(`En pausa hasta las ${hasta} (la FCF cortó con 403 a las ${hora(ult403)}).`);
      cerrar();
      return;
    }
  }

  // Igual que slugify() de sync-actas-api.js: con él se casan group_path y labels.
  const slugify = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’.]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  const rpc = async (f, cuerpo, query = '') => {
    const r = await fetch(`${SB}/rest/v1/rpc/${f}${query}`, {
      method: 'POST',
      headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: CLAVE, ...cuerpo }),
    });
    if (!r.ok) throw new Error(`Supabase ${f}: HTTP ${r.status} ${await r.text()}`);
    return r.json();
  };
  const pausa = ms => new Promise(r => setTimeout(r, ms));

  // ── Acta desde la página del partido ──────────────────────────────────────
  // Desde el 30-11-2026 /api/competition/acta da 403 a todo el mundo (CloudFront,
  // también desde otra red): la web nueva ya no la usa y pinta el acta en la
  // propia página /ca/partit/… (MATCH_URL de /partidos). Aquí se lee esa página
  // y se rehace el JSON con la forma de la API vieja, que es lo que espera
  // sync-actas-api.js; se guarda con la misma url de siempre (acta?codacta=…).
  //
  //  · Jugadoras: del bloque de cada equipo (TITULARS / SUPLENTS); el id, de los
  //    datos que la página lleva dentro ("player":{id,nombre,dorsal,titular…}).
  //  · Cambios y tarjetas: los iconos de cada fila (flecha roja = sale, flecha
  //    azul = entra, rectángulo con title «Targeta …»).
  //  · Goles: de la lista GOLS. El balón lo dice (leyenda de la propia página):
  //    manchas verdes #00FF73 normal, azules #82E4FF penalti (tipo_gol 101),
  //    rojas #F30000 en propia puerta (tipo_gol 102). El marcador de cada gol
  //    (a quién sube) sirve de comprobación: si no cuadra con el balón, aviso.
  //  · Tarjeta «(Final)» (tras el pitido): minuto 999, como lo daba la API.
  //  · Lo que no se reconoce va a _avisos y se enseña en el recuadro.
  const normNom = s => (s || '').trim().toUpperCase().normalize('NFC').replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ');
  const actaDesdePagina = (html, p) => {
    const avisos = [];
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const rejilla = [...doc.querySelectorAll('div')].find(d => d.classList.contains('lg:grid') && d.classList.contains('lg:grid-cols-12'));
    const cols = rejilla ? [...rejilla.children].filter(c => c.classList.contains('col-span-4')) : [];
    if (cols.length !== 3) throw new Error(`acta ${p.CODACTA}: la página del partido no tiene el formato esperado`);

    // Datos que la página lleva dentro (flight de Next.js): ids de las jugadoras.
    let flight = '';
    for (const m of html.matchAll(/self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g)) {
      try { const a = JSON.parse(m[1]); if (typeof a[1] === 'string') flight += a[1]; } catch {}
    }
    const fichas = new Map();   // `${dorsal}|${nombre}` → {id, nombre, dorsal, titular, capitan}
    for (const m of flight.matchAll(/"player":(\{[^{}]*\})/g)) {
      try { const j = JSON.parse(m[1]); fichas.set(`${j.dorsal}|${normNom(j.nombre)}`, j); } catch {}
    }

    const filas = col => {
      // Recorre la columna en orden: los títulos marcan la sección de las filas que siguen.
      let seccion = null; const out = [];
      for (const el of col.querySelectorAll('*')) {
        const t = el.children.length === 0 ? el.textContent.trim() : '';
        if (/^(TITULARS|SUPLENTS|EQUIP TÈCNIC|GOLS|ÀRBITRES)$/.test(t)) seccion = t;
        else if (el.matches('div.py-2.px-1.border-b')) out.push({ seccion, el });
      }
      return out;
    };
    const eventos = fila => [...(fila.children[1]?.children ?? [])].map(e => {
      const minuto = parseInt(e.textContent);
      const titulo = e.querySelector('[title]')?.getAttribute('title') || e.getAttribute('title') || '';
      const svg = e.querySelector('svg');
      let tipo = null;
      if (/doble|segona/i.test(titulo)) tipo = 'doble';
      else if (/vermell/i.test(titulo)) tipo = 'roja';
      else if (/groga/i.test(titulo)) tipo = 'amarilla';
      else if (svg?.querySelector('circle[fill="#333333"]')) tipo = 'gol';   // balón, de cualquier color
      else if (svg?.querySelector('[stroke="#E50011"]')) tipo = 'sale';
      else if (svg?.querySelector('[stroke="#007AFF"]')) tipo = 'entra';
      return { minuto: Number.isFinite(minuto) ? minuto : null, tipo, crudo: titulo || (svg ? 'icono' : e.textContent.trim()) };
    });

    const equipo = (col, lado) => {
      const jugadoras = [], tecnicos = [], cambios = [], tarjetas = [];
      const entran = [], salen = [];
      for (const { seccion, el } of filas(col)) {
        const nombreEl = el.querySelector('span[title]');
        const nombre = normNom(nombreEl?.getAttribute('title') || nombreEl?.textContent);
        if (!nombre) continue;
        const primero = el.querySelector('span')?.textContent.trim() ?? '';
        let id;
        if (seccion === 'EQUIP TÈCNIC') {
          id = `tec:${nombre}`;
          // Una misma persona puede salir con dos cargos (entrenador y delegado), y
          // su tarjeta en las dos filas: se cuenta una vez, como en la API.
          if (tecnicos.some(t => t.id === id)) continue;
          tecnicos.push({ id, nombre, cargo: primero });
        } else if (seccion === 'TITULARS' || seccion === 'SUPLENTS') {
          const f = fichas.get(`${primero}|${nombre}`);
          id = String(f?.id ?? `nom:${nombre}`);
          jugadoras.push({ id, nombre: f ? normNom(f.nombre) : nombre, dorsal: primero,
            titular: seccion === 'TITULARS' ? '1' : '0', capitan: f?.capitan ?? '0' });
        } else continue;
        for (const ev of eventos(el)) {
          if (ev.tipo === 'gol') continue;                 // los goles salen de la lista GOLS
          if (ev.tipo === 'entra') entran.push({ id, minuto: ev.minuto });
          else if (ev.tipo === 'sale') salen.push({ id, minuto: ev.minuto });
          // Como la API vieja (comprobado con 22 actas guardadas): dos amarillas son
          // dos tarjetas '100' sin segunda_amarilla, y una tarjeta «(Final)» va al 999.
          else if (ev.tipo === 'amarilla') tarjetas.push({ id_jugador: id, tipo_tarjeta: '100', minuto: String(ev.minuto ?? 999), segunda_amarilla: null });
          else if (ev.tipo === 'doble') tarjetas.push({ id_jugador: id, tipo_tarjeta: '100', minuto: String(ev.minuto ?? 999), segunda_amarilla: '1' });
          else if (ev.tipo === 'roja') tarjetas.push({ id_jugador: id, tipo_tarjeta: '101', minuto: String(ev.minuto ?? 999), segunda_amarilla: null });
          else avisos.push(`${lado}: ${nombre} ${ev.minuto ?? '?'}' «${ev.crudo}» sin reconocer`);
        }
      }
      // Cada cambio, emparejado por minuto (sync-actas-api.js solo mira quién entra y quién sale).
      entran.sort((a, b) => (a.minuto ?? 999) - (b.minuto ?? 999));
      salen.sort((a, b) => (a.minuto ?? 999) - (b.minuto ?? 999));
      const libres = [...salen];
      for (const e of entran) {
        const i = libres.findIndex(s => s.minuto === e.minuto);
        const s = i >= 0 ? libres.splice(i, 1)[0] : null;
        cambios.push({ id_jugador_entra: e.id, id_jugador_sale: s?.id ?? null, minuto: String(e.minuto ?? '') });
      }
      for (const s of libres) cambios.push({ id_jugador_entra: null, id_jugador_sale: s.id, minuto: String(s.minuto ?? '') });
      return { jugadoras, tecnicos, cambios, tarjetas };
    };
    const local = equipo(cols[0], 'local'), visitante = equipo(cols[2], 'visitante');
    // Un equipo puede venir «Sense alineació disponible» (p. ej. partido suspendido,
    // 30-11-2026: acta 4132134): se guarda así y se avisa. Sin ninguna de las dos,
    // es que la página ha cambiado… salvo que ponga SUSPÈS: la FCF da por cerrada el
    // acta de un partido suspendido aunque no tenga alineaciones (21-12-2026: actas
    // 4246506 y 4250860). Se guarda vacía; si no, el sync de su liga no escribe nada.
    const estado = (cols[1].textContent.match(/(SUSPÈS|AJORNAT|ANUL·LAT)/) ?? [])[1];
    const suspendida = estado === 'SUSPÈS';
    if (!local.jugadoras.length && !visitante.jugadoras.length && !suspendida) throw new Error(`acta ${p.CODACTA}: la página del partido no trae las alineaciones`);
    for (const [lado, eq] of [['local', local], ['visitante', visitante]]) if (!eq.jugadoras.length) avisos.push(`${lado} sin alineación en la página`);
    if (estado) avisos.push(`partido ${estado.toLowerCase()}`);

    // Goles, en el orden de la lista GOLS.
    const idDe = (eq, nombre, dorsal) => (eq.jugadoras.find(j => j.nombre === nombre && (!dorsal || j.dorsal === dorsal))
      ?? eq.jugadoras.find(j => j.nombre === nombre))?.id;
    const goles = { local: [], visitante: [] };
    let antes = [0, 0];
    for (const { seccion, el } of filas(cols[1])) {
      if (seccion !== 'GOLS') continue;
      const spans = [...el.querySelectorAll('span')].map(s => s.textContent.replace(/\s+/g, ' ').trim());
      const marcador = spans[0]?.match(/^(\d+)\s*-\s*(\d+)$/);
      if (!marcador) continue;
      const ahora = [+marcador[1], +marcador[2]];
      const sube = ahora[0] > antes[0] ? 'local' : ahora[1] > antes[1] ? 'visitante' : null;
      antes = ahora;
      const minuto = (el.textContent.match(/\((\d+)\s*'/) ?? [])[1] ?? '';
      const nombreEl = el.querySelector('span[title]');
      const nombre = normNom(nombreEl?.getAttribute('title') || spans.at(-1));
      const dorsal = spans.find(s => /^\d+$/.test(s));
      const manchas = [...new Set([...el.querySelectorAll('svg circle')].map(c => c.getAttribute('fill')).filter(f => f && f !== '#333333'))];
      const penalti = manchas.includes('#82E4FF'), propia = manchas.includes('#F30000');
      if (manchas.some(f => !['#00FF73', '#82E4FF', '#F30000'].includes(f))) avisos.push(`gol ${minuto}' de ${nombre}: balón de un color desconocido (${manchas.join(' ')})`);
      const otro = l => (l === 'local' ? 'visitante' : l === 'visitante' ? 'local' : null);
      // El equipo de la goleadora: el que sube, o el contrario si es en propia.
      const esperado = propia ? otro(sube) : sube;
      const deLocal = idDe(local, nombre, dorsal), deVisit = idDe(visitante, nombre, dorsal);
      const lado = deLocal && deVisit ? esperado : deLocal ? 'local' : deVisit ? 'visitante' : esperado;
      const id = (lado === 'local' ? deLocal : deVisit) ?? `nom:${nombre}`;
      if (!sube) avisos.push(`gol ${minuto}' de ${nombre}: no se sabe a qué equipo sube`);
      if (!deLocal && !deVisit) avisos.push(`gol ${minuto}' de ${nombre}: no está en las alineaciones`);
      if (sube && lado && lado !== esperado) avisos.push(`gol ${minuto}' de ${nombre}: el balón dice ${propia ? 'en propia' : 'a favor'} y el marcador lo contrario; se toma el marcador`);
      // Manda el marcador (a quién sube); el balón solo si el marcador no lo dice.
      const tipo_gol = (sube ? lado !== sube : propia) ? '102' : penalti ? '101' : '100';
      goles[lado ?? 'local'].push({ id_jugador: id, tipo_gol, minuto });
    }
    // Árbitros: nombre, rol y delegación, como en la API. La página no da los
    // códigos (CODARBITRO, codigo_delegacion): van a null.
    const arbitros = [];
    {
      let seccion = null;
      for (const el of cols[1].querySelectorAll('*')) {
        const t = el.children.length === 0 ? el.textContent.trim() : '';
        if (/^(GOLS|ÀRBITRES)$/.test(t)) seccion = t;
        else if (seccion === 'ÀRBITRES' && el.tagName === 'DIV' && el.classList.contains('border-b')) {
          const [nombre_arbitro, rolTxt, delegacion] = [...el.querySelectorAll('span')].map(s => s.textContent.replace(/\s+/g, ' ').trim());
          if (!nombre_arbitro) continue;
          const rol = (rolTxt || '').replace(/^\(|\)$/g, '');
          const tipo = /principal/i.test(rol) ? '1' : /assistent/i.test(rol) ? '2' : null;
          arbitros.push({ rol, ORDEN: String(arbitros.length), CODARBITRO: null, delegacion: delegacion ?? null, TIPO_ARBITRO: tipo,
            nombre_arbitro: normNom(nombre_arbitro), CODTIPO_ARBITRO: tipo, codigo_delegacion: null });
        }
      }
    }
    const [gc, gf] = antes;
    if (p.GOLES_CASA != null && p.GOLES_FUERA != null && (String(gc) !== String(p.GOLES_CASA) || String(gf) !== String(p.GOLES_FUERA)))
      avisos.push(`goles ${gc}-${gf} en la lista y ${p.GOLES_CASA}-${p.GOLES_FUERA} en el resultado`);

    return {
      CODACTA: String(p.CODACTA),
      CODEQUIPO_CASA: String(p.CODEQUIPO_CASA), CODEQUIPO_FUERA: String(p.CODEQUIPO_FUERA),
      equipo_local: { NOMBRE_EQUIPO: p.NOMBRE_CASA }, equipo_visitante: { NOMBRE_EQUIPO: p.NOMBRE_FUERA },
      jugadores_equipo_local: local.jugadoras, jugadores_equipo_visitante: visitante.jugadoras,
      tecnicos_equipo_local: local.tecnicos, tecnicos_equipo_visitante: visitante.tecnicos,
      sustituciones_equipo_local: local.cambios, sustituciones_equipo_visitante: visitante.cambios,
      tarjetas_equipo_local: local.tarjetas, tarjetas_equipo_visitante: visitante.tarjetas,
      goles_equipo_local: goles.local, goles_equipo_visitante: goles.visitante,
      arbitros,
      _origen: 'pagina', _suspendida: suspendida, _avisos: avisos,
    };
  };


  let sinConexion = false, subidas = 0;
  const pendientes = [], todas = [];
  // Sube a trozos de 10 (un acta pesa decenas de KB). Sin conexión, todo va al archivo.
  const subir = async (forzar = false) => {
    while (!sinConexion && pendientes.length && (forzar || pendientes.length >= 10)) {
      const trozo = pendientes.splice(0, 10);
      try { subidas += await rpc('fcf_cache_subir', { filas: trozo }); }
      catch (e) {
        if (/clave incorrecta/.test(e.message)) throw e;
        sinConexion = true;
      }
    }
  };
  const leer = async ruta => {
    await pausa(PAUSA_MS + Math.random() * PAUSA_MS / 2);
    const r = await fetch(BASE + API + ruta, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`${API}${ruta} → HTTP ${r.status}`);
    const body = await r.json();
    const fila = { url: BASE + API + ruta, body };
    pendientes.push(fila); todas.push(fila);
    await subir();
    return body;
  };
  // Las actas, desde la página del partido (ver actaDesdePagina): la API da 403.
  const avisosActas = [];
  let actasBien = 0, actasMal = 0;
  const leerActa = async p => {
    if (!p.MATCH_URL) throw new Error(`acta ${p.CODACTA}: la FCF no da la dirección de su página (MATCH_URL)`);
    await pausa(PAUSA_MS + Math.random() * PAUSA_MS / 2);
    const r = await fetch(`${BASE}/ca${p.MATCH_URL}`);
    if (!r.ok) throw new Error(`/ca${p.MATCH_URL} → HTTP ${r.status}`);
    let body;
    // Un acta que no se entiende se salta (queda sin guardar y el recuadro lo
    // dice) en vez de cortar la pulsación; si fallan las tres primeras seguidas,
    // es que la página ha cambiado y se para.
    try { body = actaDesdePagina(await r.text(), p); actasBien++; }
    catch (e) {
      avisosActas.push(`${p.CODACTA}: ${e.message} (no se guarda)`);
      if (++actasMal >= 3 && !actasBien) throw new Error(`${actasMal} actas seguidas sin entender: ¿ha cambiado la página del partido? ${e.message}`);
      return;
    }
    const susp = new Set(ls.get(LS_SUSP) ?? []);
    if (body._suspendida) susp.add(body.CODACTA); else susp.delete(body.CODACTA);
    ls.set(LS_SUSP, [...susp]);
    for (const a of body._avisos) avisosActas.push(`${p.CODACTA}: ${a}`);
    const fila = { url: `${BASE}${API}/acta?codacta=${p.CODACTA}`, body };
    pendientes.push(fila); todas.push(fila);
    await subir();
  };

  try {
    // Qué hay ya guardado. Si la web no deja hablar con Supabase, se sigue igual
    // y al final se descarga el archivo.
    let guardadas = new Map();
    // A trozos: Supabase corta cada respuesta en 1.000 filas, y la caché ya pasa
    // de 1.000. Leyendo de una vez, lo que quedaba fuera parecía «sin guardar» y
    // se volvía a pedir a la FCF (cientos de actas de más y los 403 del 24-11).
    try {
      for (let desde = 0; ; ) {
        const trozo = await rpc('fcf_cache_urls', {}, `?select=url,fetched_at&order=url&limit=1000&offset=${desde}`);
        if (!trozo.length) break;
        for (const f of trozo) guardadas.set(f.url, Date.parse(f.fetched_at));
        desde += trozo.length;
      }
    }
    catch (e) {
      if (/clave incorrecta/.test(e.message)) throw new Error('La clave del marcador no vale: vuelve a generarlo.');
      sinConexion = true;
    }

    // Qué ligas y qué partidos hay. Se lee de la FCF solo si no hay un plan de
    // menos de PLAN_HORAS en este navegador (o si cambió la lista de ligas).
    const leerPlan = async () => {
      decir('Temporadas y competiciones…');
      const etiqueta = `20${TEMPORADA.slice(0, 2)}-20${TEMPORADA.slice(2)}`;
      const temporada = (await leer('/temporadas')).find(t => t.label === etiqueta);
      if (!temporada) throw new Error(`La FCF no conoce la temporada ${etiqueta}.`);
      const comps = await leer(`/competicions?temporada=${temporada.value}&disciplinaId=${DISCIPLINA_FEM}`) || [];

      const gruposDe = new Map(), grupIds = [], ligaDe = new Map(), sinPublicar = [];
      for (const [i, liga] of LIGAS.entries()) {
        decir(`Ligas: ${i + 1} de ${LIGAS.length}`);
        const [, compSlug, grupSlug] = liga.split('/');
        const comp = comps.find(c => slugify(c.label) === compSlug);
        if (!comp) { sinPublicar.push(liga); continue; }
        if (!gruposDe.has(comp.value)) gruposDe.set(comp.value, await leer(`/grupos?competicioId=${comp.value}`) || []);
        const grupo = gruposDe.get(comp.value).find(g => slugify(g.label) === grupSlug);
        if (!grupo) { sinPublicar.push(liga); continue; }
        grupIds.push(grupo.value);
        ligaDe.set(grupo.value, liga);
      }

      const partidos = [];
      for (const [i, g] of grupIds.entries()) {
        decir(`Partidos y clasificación: ${i + 1} de ${grupIds.length}`);
        // Desde el 26-10-2026 la FCF lo manda como { jornada, partidos: { "1": [...] } };
        // antes eran las jornadas sueltas. Leyendo el formato viejo salían cero
        // actas y el marcador acababa en «Guardado» sin traer ninguna.
        const d = await leer(`/partidos?grupId=${g}`) || {};
        partidos.push(...Object.values(d.partidos ?? d).flat().filter(p => p && p.CODACTA).map(p => ({ ...p, _grupo: g })));
        await leer(`/classificacio?grupId=${g}`);
      }
      if (grupIds.length && !partidos.length) throw new Error('La FCF ha cambiado el formato de los partidos: no se reconoce ninguno.');
      return {
        t: Date.now(), ligas: LIGAS.join(), grupIds, sinPublicar, ligaDe: [...ligaDe],
        // Lo que hace falta para leer y rehacer cada acta (MATCH_URL, equipos, resultado).
        partidos: partidos.map(({ CODACTA, CERRADA, COMIENZO1, MATCH_URL, CODEQUIPO_CASA, CODEQUIPO_FUERA,
          NOMBRE_CASA, NOMBRE_FUERA, GOLES_CASA, GOLES_FUERA, _grupo }) => ({ CODACTA, CERRADA, COMIENZO1, MATCH_URL,
          CODEQUIPO_CASA, CODEQUIPO_FUERA, NOMBRE_CASA, NOMBRE_FUERA, GOLES_CASA, GOLES_FUERA, _grupo })),
      };
    };
    let plan = ls.get(LS_PLAN);
    if (!plan || plan.ligas !== LIGAS.join() || Date.now() - plan.t > PLAN_HORAS * 36e5) {
      plan = await leerPlan();
      ls.set(LS_PLAN, plan);
    } else decir(`Partidos ya leídos a las ${hora(plan.t)}: directo a las actas.`);
    const { grupIds, sinPublicar, partidos } = plan;
    const ligaDe = new Map(plan.ligaDe);

    const ahora = Date.now();
    const urlActa = p => `${BASE}${API}/acta?codacta=${p.CODACTA}`;
    const faltan = [], releer = [], suspendidas = new Set(ls.get(LS_SUSP) ?? []);
    for (const p of partidos) {
      if (String(p.CERRADA) !== '1' || !p.CODACTA) continue;
      const copia = guardadas.get(urlActa(p));
      if (copia === undefined) faltan.push(p);
      else if ((suspendidas.has(String(p.CODACTA))
        || Date.parse(String(p.COMIENZO1).replace(' ', 'T')) >= ahora - DIAS_RELEER * 864e5)
        && copia < ahora - HORAS_COPIA * 36e5) releer.push(p);
    }
    // Primero las que faltan: sin ellas el sync de esa liga no escribe. Van por
    // ligas enteras y empezando por la que menos tiene pendiente: así el tope
    // completa el máximo de ligas. (En el orden de la lista, las últimas —cadet
    // F11— se quedaban fuera; y repartir por turnos dejaría todas a medias, y una
    // liga a medias falla igual que una vacía.)
    const porLiga = new Map();
    for (const p of faltan) { if (!porLiga.has(p._grupo)) porLiga.set(p._grupo, []); porLiga.get(p._grupo).push(p); }
    const faltanOrden = [...porLiga.values()].sort((x, y) => x.length - y.length).flat();
    const cola = [...faltanOrden, ...releer];
    const tanda = cola.slice(0, MAX_ACTAS);
    // Ligas que se quedan con actas sin guardar: su sync fallará hasta otra pulsación.
    const enTanda = new Set(tanda);
    const incompletas = new Map();
    for (const p of faltan) if (!enTanda.has(p)) {
      const liga = ligaDe.get(p._grupo).split('/').slice(1).join('/');
      incompletas.set(liga, (incompletas.get(liga) ?? 0) + 1);
    }
    for (const [i, p] of tanda.entries()) {
      decir(`Actas: ${i + 1} de ${tanda.length}` + (cola.length > tanda.length ? ` (quedan ${cola.length - tanda.length} para otra pulsación)` : ''));
      await leerActa(p);
    }

    const resto = cola.length - tanda.length;
    const resumen = `${grupIds.length} liga(s), ${tanda.length} acta(s) leídas.`
      + (sinPublicar.length ? `\n${sinPublicar.length} liga(s) aún sin publicar en la FCF.` : '')
      + (resto ? `\n⏳ Quedan ${resto} acta(s): vuelve a pulsar el marcador.`
        : actasMal ? `\n⚠️ ${actasMal} acta(s) sin guardar (abajo): el sync de su liga fallará hasta que se arregle.`
        : '\nYa puede correr el sync.')
      + (incompletas.size ? `\nSin completar (su sync fallará):\n${[...incompletas].map(([l, n]) => `· ${l}: ${n}`).join('\n')}` : '')
      + (avisosActas.length ? `\n⚠️ ${avisosActas.length} aviso(s) de las actas:\n`
        + avisosActas.slice(0, 6).map(a => `· ${a}`).join('\n') + (avisosActas.length > 6 ? '\n· …' : '') : '');
    decir('Guardando en FemStats…');
    await subir(true);
    if (!sinConexion) {
      decir(`✅ Guardado: ${subidas} respuesta(s).\n${resumen}`);
      cerrar();
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(todas)], { type: 'application/json' }));
    a.download = `fcf-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    decir(`⬇️ La FCF no deja enviar a FemStats desde su web, así que se ha descargado ${a.download}.\n${resumen}\n`
      + 'Súbelo con: node scripts/fcf-boton/subir-archivo.js <archivo>');
    cerrar();
  } catch (e) {
    // Lo leído hasta aquí no se pierde.
    try { await subir(true); } catch {}
    const cortada = /HTTP (403|429)/.test(e.message);
    if (cortada) ls.set(LS_403, Date.now());
    decir(`❌ ${e.message}` + (subidas ? `\n(${subidas} respuesta(s) ya guardadas)` : '')
      + (cortada ? `\nLa FCF ha cortado por exceso de peticiones. No vuelvas a pulsar antes de las ${hora(Date.now() + ESPERA_403_H * 36e5)}.`
        + (ls.get(LS_PLAN) ? ' La próxima pulsación irá directa a las actas.' : '') : ''));
    cerrar();
  }
})();
