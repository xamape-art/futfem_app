/**
 * scripts/fcf-boton/generar.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Rellena el marcador «FCF → FemStats» (marcador.js) con la dirección de
 * Supabase, la clave anónima, la clave propia del marcador y la lista de ligas
 * (la del matrix de .github/workflows/sync-actas.yml), y deja dos páginas:
 *   · instalar.local.html: el marcador, para arrastrarlo a la barra.
 *   · guardar.local.html: el botón «Guardar FCF → FemStats», que deja el mismo
 *     código en el navegador (localStorage de www.fcf.cat, femstats_fcf_code).
 *     De ahí lo ejecuta la tarea programada de los lunes: si no se pulsa después
 *     de regenerar, la tarea sigue con el código viejo sin avisar.
 *
 *   node scripts/fcf-boton/generar.js [--salida <archivo.html>]
 *
 * La clave propia vive en .env.local como FCF_MARCADOR_CLAVE. Si no está, se
 * crea y se añade. En Supabase solo va su huella (ver SQL 06), que este script
 * imprime: si cambias la clave, hay que volver a poner la huella allí.
 *
 * Al añadir una liga al workflow, vuelve a generarlo, instálalo y guárdalo otra vez.
 *
 * Las dos páginas llevan la clave dentro: no se suben al repo (*.local.html, en
 * .gitignore). Con --salida, guardar.local.html queda en la misma carpeta.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

try { process.loadEnvFile('.env.local'); } catch {}

const args = process.argv.slice(2);
const i = args.indexOf('--salida');
const SALIDA = i >= 0 ? args[i + 1] : 'scripts/fcf-boton/instalar.local.html';
const GUARDAR = join(dirname(SALIDA), 'guardar.local.html');

const SB = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const ANON = process.env.VITE_SUPABASE_ANON_KEY;
if (!SB || !ANON) { console.error('❌ Faltan VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY en .env.local'); process.exit(1); }

// Las ligas del sync programado: las líneas «- 'futbol-femeni/…'» del matrix.
const ligas = [...new Set(
  [...readFileSync('.github/workflows/sync-actas.yml', 'utf8').matchAll(/^\s*-\s*'(futbol-femeni\/[^']+)'/gm)].map(m => m[1])
)];
if (!ligas.length) { console.error('❌ No encuentro las ligas en .github/workflows/sync-actas.yml'); process.exit(1); }

let clave = process.env.FCF_MARCADOR_CLAVE;
if (!clave) {
  clave = randomBytes(24).toString('hex');
  appendFileSync('.env.local', `\n# Clave del marcador «FCF → FemStats» (scripts/fcf-boton). En Supabase va su huella.\nFCF_MARCADOR_CLAVE=${clave}\n`);
  console.log('🔑 Clave nueva guardada en .env.local (FCF_MARCADOR_CLAVE).');
}
const huella = createHash('sha256').update(clave).digest('hex');

const fuente = readFileSync('scripts/fcf-boton/marcador.js', 'utf8')
  .replace(/^\/\*\*[\s\S]*?\*\/\s*/, '')   // la cabecera no hace falta en el marcador
  .replace('__SB_URL__', SB).replace('__SB_ANON__', ANON).replace('__CLAVE__', clave)
  .replace('__LIGAS__', JSON.stringify(ligas));
const enlace = 'javascript:' + encodeURIComponent(fuente);

writeFileSync(SALIDA, `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Marcador FCF → FemStats</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px}
a.m{display:inline-block;padding:10px 18px;background:#4338ca;color:#fff;border-radius:8px;text-decoration:none;font-weight:600}</style>
</head><body>
<h1>Marcador «FCF → FemStats»</h1>
<p>1. Muestra la barra de marcadores (Ctrl+Mayús+B).</p>
<p>2. Arrastra este botón a la barra:</p>
<p><a class="m" href="${enlace.replace(/"/g, '&quot;')}">FCF → FemStats</a></p>
<p>3. Cada lunes por la mañana: abre <b>www.fcf.cat</b> y pulsa el marcador. Sale un recuadro abajo a la derecha que va contando; cuando diga «Guardado», ya está. Si dice «Quedan N actas», vuelve a pulsarlo.</p>
<p>Lee ${ligas.length} ligas. Si añades una al workflow, vuelve a generar esta página e instala el marcador otra vez.</p>
<p style="color:#666">Esta página lleva la clave del marcador: no la compartas.</p>
</body></html>
`);

// El mismo código, para la tarea programada: se guarda tal cual en localStorage.
const guardar = 'javascript:' + encodeURIComponent(
  `(()=>{if(location.origin!=='https://www.fcf.cat'){alert('Abre www.fcf.cat y pulsalo alli.');return;}`
  + `localStorage.setItem('femstats_fcf_code',${JSON.stringify(fuente.trim())});`
  + `localStorage.setItem('femstats_fcf_code_fecha',new Date().toISOString());`
  + `const d=document.createElement('div');d.style.cssText='position:fixed;z-index:2147483647;right:16px;bottom:16px;padding:14px 16px;background:#0b3d2e;color:#fff;font:14px sans-serif;border-radius:8px';`
  + `d.textContent='✅ Codigo de FCF → FemStats guardado en este navegador ('+localStorage.getItem('femstats_fcf_code').length+' caracteres). Ya lo puede usar la tarea programada.';`
  + `document.body.appendChild(d);setTimeout(()=>d.remove(),15000);})()`);

writeFileSync(GUARDAR, `<!doctype html><html lang="es"><meta charset="utf-8"><title>Guardar FCF → FemStats</title>
<body style="font:16px sans-serif;max-width:640px;margin:40px auto;line-height:1.5">
<h1>Guardar «FCF → FemStats» para la tarea programada</h1>
<ol><li>Arrastra este botón a la barra de marcadores: <a href="${guardar}" style="background:#0b3d2e;color:#fff;padding:6px 12px;border-radius:6px;text-decoration:none">Guardar FCF → FemStats</a></li>
<li>Abre <b>www.fcf.cat</b> y púlsalo una vez. Saldrá un aviso verde abajo a la derecha.</li>
<li>Después puedes quitarlo de la barra. Solo hay que repetirlo si regeneras el marcador (generar.js) o cambia la clave.</li></ol>
<p>Lleva las claves dentro: este archivo no se sube al repo (*.local.html).</p></body></html>
`);

console.log(`✅ Página para instalarlo: ${SALIDA} (${ligas.length} ligas)`);
console.log(`✅ Página para guardarlo: ${GUARDAR}`);
console.log('⚠️  La tarea de los lunes usa la copia guardada en Chrome: pulsa el botón nuevo «Guardar FCF → FemStats» en www.fcf.cat o seguirá con el código viejo.');
console.log(`   Huella para el SQL 06 (fcf_cache_clave): ${huella}`);
