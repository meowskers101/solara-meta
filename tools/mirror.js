// Mirrors the game metadata Solara needs from Polyfrost's servers into this repo, with every
// address rewritten to this repo. Run again later to pick up new Minecraft / Fabric versions:
//   node tools/mirror.js
// Game files: meta.polyfrost.org (minecraft + fabric)  -> meta/
// Version list, art, mod lists:  data-v2.polyfrost.org -> data/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO_BASE = process.env.SOLARA_META_BASE || 'https://raw.githubusercontent.com/meowskers101/solara-meta/main';
const ROOT = path.resolve(__dirname, '..');
const SOURCES = [
  { from: 'https://meta.polyfrost.org', dir: 'meta', roots: ['/minecraft/v0/manifest.json', '/fabric/v0/manifest.json'] },
  {
    from: 'https://data-v2.polyfrost.org', dir: 'data', roots: [
      '/oneclient/versions/metadata.json', '/oneclient/versions/arts.json',
      '/oneclient/bundles/stable/metadata.json', '/oneclient/bundles/nightly/metadata.json',
      '/oneclient/bundles/disable-warnings.json', '/oneclient/bad-mods.json',
      '/oneclient/bad-modpacks.json', '/oneclient/improvements.json',
    ],
  },
];

const seen = new Set();
const skipped = new Set();
const failed = [];

function localFor(src, p) { return path.join(ROOT, src.dir, decodeURIComponent(p.split('?')[0])); }

// Paths this file refers to on the same server: absolute URLs and "/oneclient/..." paths
function refs(src, text) {
  const out = new Set();
  const host = src.from.replace(/[.]/g, '\\.');
  for (const m of text.matchAll(new RegExp(`${host}(/[^"'\\s)]+)`, 'g'))) out.add(m[1]);
  if (src.dir === 'data') for (const m of text.matchAll(/"(\/oneclient\/[^"]+)"/g)) out.add(m[1]);
  return [...out];
}

async function get(url) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'solara-meta-mirror' } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i === 3) throw e; await new Promise(r => setTimeout(r, 1000 * (i + 1))); }
  }
}

async function crawl(src) {
  const queue = [...src.roots];
  const workers = Array.from({ length: 12 }, async () => {
    while (queue.length) {
      const p = queue.shift();
      const key = src.dir + p;
      if (seen.has(key)) continue;
      seen.add(key);
      // Only mirror metadata and small assets, never big game jars
      if (/\.(jar|zip|exe|dll|so|dylib)$/i.test(p.split('?')[0])) { skipped.add(src.from + p); continue; }
      let body;
      try { body = await get(src.from + p); } catch (e) { failed.push(`${src.from + p}: ${e.message}`); continue; }
      if (body === null) { if (!src.roots.includes(p)) failed.push(`${src.from + p}: 404`); continue; }
      const file = localFor(src, p);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
      if (/\.(json|md|txt)$/i.test(file)) for (const r of refs(src, body.toString('utf8'))) queue.push(r);
      if (seen.size % 200 === 0) console.log(`${seen.size} files...`);
    }
  });
  await Promise.all(workers);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

function sha1(buf) { return crypto.createHash('sha1').update(buf).digest('hex'); }

// Polyfrost mods left out of Solara's starter mod lists: Polydium (ships its own OneConfig, checks
// Polyfrost for updates) and Polyfrost Plus (Polyfrost's chat and cosmetics)
const REMOVED_MODS = /^mods\/(polydium|polyplus)[-_]/i;

function stripPolyfrostMods() {
  const { execFileSync } = require('child_process');
  const javaHome = process.env.JAVA_HOME || path.join(require('os').homedir(), '.jdks', 'jdk-25.0.4.1+1');
  const jarTool = path.join(javaHome, 'bin', process.platform === 'win32' ? 'jar.exe' : 'jar');
  const bundles = path.join(ROOT, 'data', 'oneclient', 'bundles');
  let changed = 0;
  for (const channel of ['stable', 'nightly']) {
    const dir = path.join(bundles, channel);
    const metaFile = path.join(dir, 'metadata.json');
    if (!fs.existsSync(metaFile)) continue;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    for (const pack of fs.readdirSync(dir).filter(n => n.endsWith('.mrpack'))) {
      const packPath = path.join(dir, pack);
      const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pack-'));
      execFileSync(jarTool, ['xf', packPath, 'modrinth.index.json'], { cwd: tmp });
      const indexPath = path.join(tmp, 'modrinth.index.json');
      const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      const kept = index.files.filter(f => !REMOVED_MODS.test(f.path));
      if (kept.length !== index.files.length) {
        index.files = kept;
        fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
        execFileSync(jarTool, ['uMf', packPath, 'modrinth.index.json'], { cwd: tmp });
        const sum = sha1(fs.readFileSync(packPath));
        (function visit(o) {
          if (Array.isArray(o)) return o.forEach(visit);
          if (!o || typeof o !== 'object') return;
          if (typeof o.path === 'string' && o.path.endsWith(`/${channel}/${pack}`) && 'sha1' in o) o.sha1 = sum;
          Object.values(o).forEach(visit);
        })(meta);
        changed++;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 4));
  }
  console.log(`Polydium and Polyfrost Plus removed from ${changed} starter mod lists`);
}

if (process.argv.includes('--strip-only')) { stripPolyfrostMods(); return; }

(async () => {
  for (const src of SOURCES) fs.rmSync(path.join(ROOT, src.dir), { recursive: true, force: true });
  for (const src of SOURCES) { console.log(`mirroring ${src.from}`); await crawl(src); }

  // Point every address at this repo
  const meta = SOURCES[0];
  const metaFiles = walk(path.join(ROOT, meta.dir)).filter(f => f.endsWith('.json'));
  const dataFiles = walk(path.join(ROOT, 'data')).filter(f => /\.(json|md)$/.test(f));
  for (const f of [...metaFiles, ...dataFiles]) {
    const s = fs.readFileSync(f, 'utf8');
    const t = s.split('https://meta.polyfrost.org').join(`${REPO_BASE}/meta`)
               .split('https://data-v2.polyfrost.org').join(`${REPO_BASE}/data`);
    if (t !== s) fs.writeFileSync(f, t);
  }

  // Fabric libraries came from Polyfrost's maven proxy; send each one to its original home
  const polyMaven = `${REPO_BASE}/meta/maven/`;
  const homes = ['https://maven.fabricmc.net/', 'https://repo1.maven.org/maven2/', 'https://libraries.minecraft.net/'];
  const homeFor = new Map();
  async function findHome(name) {
    if (homeFor.has(name)) return homeFor.get(name);
    const [group, artifact, version, classifier] = name.split(':');
    const file = `${group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}${classifier ? '-' + classifier : ''}.jar`;
    let found = null;
    for (const h of homes) {
      try { const r = await fetch(h + file, { method: 'HEAD' }); if (r.ok) { found = h; break; } } catch {}
    }
    homeFor.set(name, found);
    return found;
  }
  const missing = new Set();
  for (const f of metaFiles.filter(f => f.includes(`${path.sep}fabric${path.sep}`) && !f.endsWith('manifest.json'))) {
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    const libs = doc.libraries || [];
    await Promise.all(libs.map(async lib => {
      if (lib.url !== polyMaven) return;
      const home = await findHome(lib.name);
      // Names with the game version left as a placeholder are Fabric's own (intermediary)
      if (home) lib.url = home; else if (lib.name.startsWith('net.fabricmc:')) lib.url = homes[0]; else missing.add(lib.name);
    }));
    fs.writeFileSync(f, JSON.stringify(doc));
  }
  console.log(`fabric libraries pointed at their original servers: ${homeFor.size} unique`);
  if (missing.size) console.log(`no original server found for:\n  ${[...missing].join('\n  ')}`);

  // Version files changed, so fix the checksums the manifests list for them
  const prefix = `${REPO_BASE}/meta`;
  for (const f of metaFiles.filter(f => f.endsWith('manifest.json'))) {
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    let fixed = 0;
    (function visit(o) {
      if (Array.isArray(o)) return o.forEach(visit);
      if (!o || typeof o !== 'object') return;
      if (typeof o.url === 'string' && typeof o.sha1 === 'string' && o.url.startsWith(prefix)) {
        const local = path.join(ROOT, 'meta', o.url.slice(prefix.length));
        if (fs.existsSync(local)) { o.sha1 = sha1(fs.readFileSync(local)); fixed++; }
      }
      Object.values(o).forEach(visit);
    })(doc);
    fs.writeFileSync(f, JSON.stringify(doc));
    console.log(`checksums updated in ${path.relative(ROOT, f)}: ${fixed}`);
  }

  stripPolyfrostMods();
  console.log(`done: ${seen.size} paths visited`);
  if (skipped.size) console.log(`not mirrored (game jars, still downloaded from Polyfrost):\n  ${[...skipped].slice(0, 20).join('\n  ')}${skipped.size > 20 ? `\n  ... ${skipped.size} total` : ''}`);
  if (failed.length) console.log(`failed:\n  ${failed.slice(0, 20).join('\n  ')}${failed.length > 20 ? `\n  ... ${failed.length} total` : ''}`);
})();
