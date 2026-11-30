import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const options = Object.fromEntries(process.argv.slice(2).map((argument) => {
  const match = argument.match(/^--([a-z-]+)=(.+)$/);
  if (!match) throw Error('Use --serial=emulator-N --apk=FILE --label=NAME [--runs=8] [--fresh=true].');
  return [match[1], match[2]];
}));
for (const key of Object.keys(options)) {
  if (!['serial', 'apk', 'label', 'runs', 'fresh', 'processor', 'adb-port', 'package'].includes(key)) throw Error(`Unknown option: ${key}`);
}
if (!/^emulator-\d+$/.test(options.serial ?? '')) throw Error('An explicit emulator serial is required; phones are not supported.');
if (!/^[a-z0-9-]+$/.test(options.label ?? '')) throw Error('An alphanumeric/hyphen label is required.');
if (!options.apk) throw Error('--apk is required.');
if (options.fresh !== undefined && !['true', 'false'].includes(options.fresh)) throw Error('--fresh must be true or false.');
const runs = Number(options.runs ?? 8);
if (!Number.isInteger(runs) || runs < 3 || runs > 50) throw Error('--runs must be between 3 and 50.');
const adbPort = Number(options['adb-port'] ?? 5037);
if (!Number.isInteger(adbPort) || adbPort < 1 || adbPort > 65535) throw Error('--adb-port must be a TCP port.');
const connection = ['-P', String(adbPort), '-s', options.serial];
const pkg = options.package ?? 'io.github.kaminarios.govue.nsh';
if (!['io.github.kaminarios.govue.nsh', 'io.github.kaminarios.govue.startuptrace'].includes(pkg)) {
  throw Error('Only the GoVue preview or isolated startup-trace package is supported.');
}
const component = `${pkg}/com.longbridge.nsh.GoVueActivity`;
const processor = resolve(options.processor ?? process.env.GOVUE_TRACE_PROCESSOR ?? '.cache/trace_processor_shell');
if (!existsSync(processor)) throw Error('Provide --processor=/path/to/trace_processor_shell.');
const directory = resolve('.cache/startup/emulator', options.label);
if (existsSync(`${directory}/results.json`)) throw Error('Use a new label to preserve the existing measurements.');
mkdirSync(directory, { recursive: true });
const run = (...args) => execFileSync(process.env.ADB ?? 'adb', [...connection, ...args], {
  encoding: 'utf8', timeout: 30000, maxBuffer: 4e6,
});
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let booted = false;
for (let remaining = 60; remaining > 0; remaining -= 1) {
  try {
    if (run('shell', 'getprop', 'sys.boot_completed').trim() === '1') { booted = true; break; }
  } catch { /* The emulator can reconnect while Android finishes booting. */ }
  await sleep(1000);
}
if (!booted) throw Error('The selected emulator did not complete booting.');
run('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
run('shell', 'wm', 'dismiss-keyguard');
const digest = createHash('sha256').update(readFileSync(options.apk)).digest('hex');
run('install', '-r', resolve(options.apk));
const installed = run('shell', 'pm', 'path', pkg).trim().replace(/^package:/, '');
if (!/^\/data\/app\/[A-Za-z0-9._~+=/-]+\/base\.apk$/.test(installed)) throw Error('Expected one installed benchmark APK.');
if (run('shell', 'sha256sum', installed).split(/\s+/)[0] !== digest) throw Error('Installed APK does not match the requested variant.');
const metadata = {
  recordedAt: new Date().toISOString(), package: pkg,
  serial: options.serial, adbPort, apk: resolve(options.apk), sha256: digest,
  fresh: options.fresh === 'true', requestedRuns: runs,
  android: run('shell', 'getprop', 'ro.build.version.sdk').trim(),
  abi: run('shell', 'getprop', 'ro.product.cpu.abilist').trim(),
  webview: run('shell', 'dumpsys', 'webviewupdate').match(/Current WebView package.*?: (.+)/)?.[1] ?? null,
};
// Let package replacement settle and populate code/resource caches before measurements.
for (let warmup = 0; warmup < 2; warmup += 1) {
  run('shell', 'am', 'force-stop', pkg);
  run('shell', 'am', 'start', '-W', '-n', component);
  await sleep(5000);
}
const config = readFileSync('scripts/app-startup.pbtxt', 'utf8')
  .replace('atrace_apps: "io.github.kaminarios.govue.nsh"', `atrace_apps: "${pkg}"`)
  .replace('duration_ms: 15000', 'duration_ms: 12000');
const records = [];
const sql = `
  WITH origin AS (SELECT MIN(ts) AS ts FROM slice WHERE name='GoVue startup: activity create')
  SELECT name, (slice.ts-origin.ts)/1e6 AS at_ms, dur/1e6 AS duration_ms
  FROM slice,origin WHERE name GLOB 'GoVue startup:*' ORDER BY slice.ts;
  SELECT t.name,c.value/1000 AS milliseconds FROM counter c
  JOIN counter_track t ON t.id=c.track_id WHERE t.name GLOB 'GoVue startup:*';
  WITH bounds AS (
    SELECT MIN(CASE WHEN name='GoVue startup: activity create' THEN ts END) AS begin,
      MIN(CASE WHEN name='GoVue startup: content drawn' THEN ts END) AS finish FROM slice
  ) SELECT 'pauses_before_content',COUNT(*) FROM slice,bounds
  WHERE name='performPause:com.longbridge.nsh.GoVueActivity'
    AND ts>=bounds.begin AND ts<COALESCE(bounds.finish,bounds.begin+12000000000);
`;
for (let attempt = 1; records.filter((record) => record.valid).length < runs && attempt <= runs + 3; attempt += 1) {
  if (options.fresh === 'true') run('shell', 'pm', 'clear', pkg);
  run('shell', 'am', 'force-stop', pkg);
  const remote = '/data/misc/perfetto-traces/govue-startup-benchmark.pftrace';
  execFileSync(process.env.ADB ?? 'adb', [...connection, 'shell', 'perfetto', '--background-wait', '--txt', '-c', '-', '-o', remote], {
    input: config, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'ignore', 'pipe'],
  });
  writeFileSync(`${directory}/${attempt}-launch.txt`, run('shell', 'am', 'start', '-W', '-n', component));
  await sleep(12500);
  run('pull', remote, `${directory}/${attempt}.pftrace`);
  run('shell', 'rm', remote);
  writeFileSync(`${directory}/${attempt}.png`, execFileSync(process.env.ADB ?? 'adb',
    [...connection, 'exec-out', 'screencap', '-p'], { timeout: 30000, maxBuffer: 16e6 }));
  const output = execFileSync(processor, ['-Q', sql, `${directory}/${attempt}.pftrace`], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 4e6, stdio: ['ignore', 'pipe', 'ignore'],
  });
  writeFileSync(`${directory}/${attempt}.csv`, output);
  const phases = [];
  const counters = {};
  for (const line of output.split('\n')) {
    const phase = line.match(/^"([^"]+)",([-+\d.eE]+),([-+\d.eE]+)$/);
    const counter = line.match(/^"([^"]+)",([-+\d.eE]+)$/);
    if (phase) phases.push({ name: phase[1], at: Number(phase[2]), duration: Number(phase[3]) });
    else if (counter) counters[counter[1]] = Number(counter[2]);
  }
  const phase = (name) => phases.find((entry) => entry.name === `GoVue startup: ${name}`);
  const invalidReasons = [];
  if (phases.filter((entry) => entry.name === 'GoVue startup: activity create').length !== 1) invalidReasons.push('missing or repeated Activity creation');
  if (!phase('content drawn')) invalidReasons.push('content did not draw within the capture');
  if (!phase('browser load URL')) invalidReasons.push('browser navigation did not start');
  if (counters.pauses_before_content !== 0) invalidReasons.push('Activity paused or lifecycle data missing');
  if (phase('browser error') || phase('page script assets unavailable')) invalidReasons.push('browser failed');
  const valid = invalidReasons.length === 0;
  const record = {
    attempt, valid, invalidReasons, contentMs: phase('content drawn')?.at ?? null,
    firstWindowMs: phase('first window draw')?.at ?? null,
    navigationMs: phase('browser load URL')?.at ?? null,
    navigationToContentMs: phase('content drawn') && phase('browser load URL')
      ? phase('content drawn').at - phase('browser load URL').at : null,
    webviewCreateMs: phase('WebView create')?.duration ?? null,
    counters, phases,
  };
  records.push(record);
  console.log(JSON.stringify({ attempt, valid, contentMs: record.contentMs, navigationMs: record.navigationMs, webviewCreateMs: record.webviewCreateMs }));
  writeFileSync(`${directory}/results.json`, JSON.stringify({ metadata, records }, null, 2));
}
const accepted = records.filter((record) => record.valid);
const median = (key) => {
  const values = accepted.map((record) => record[key]).filter(Number.isFinite).sort((a, b) => a - b);
  return values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.ceil((values.length - 1) / 2)]) / 2 : null;
};
const summary = {
  validRuns: accepted.length, rejectedRuns: records.length - accepted.length,
  medianContentMs: median('contentMs'), medianNavigationMs: median('navigationMs'),
  medianNavigationToContentMs: median('navigationToContentMs'),
  medianFirstWindowMs: median('firstWindowMs'), medianWebviewCreateMs: median('webviewCreateMs'),
};
writeFileSync(`${directory}/results.json`, JSON.stringify({ metadata, summary, records }, null, 2));
console.log(JSON.stringify(summary));
if (accepted.length < runs) process.exitCode = 1;
