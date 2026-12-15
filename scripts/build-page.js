import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MEDIA_BRIDGE } from '../src/youtube/mediaBridge.js';

// Rust embeds these files with include_str!, so unchanged output must retain its
// mtime to avoid rebuilding and relinking the native app on every release build.
function writeGenerated(path, source) {
  try {
    if (readFileSync(path, 'utf8') === source) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFileSync(path, source);
}

const manifest = new URL(process.argv.includes('--native-shell')
  ? '../native-shell/package.json' : '../package.json', import.meta.url);
const { build } = createRequire(manifest)('esbuild');
const dependencyDirectory = new URL('./node_modules/', manifest);
// This bundle is only passed to the network-disabled signature renderer.
const playerSolver = await build({ entryPoints: ['scripts/vendor/yt-solver.cjs'], bundle: true,
  nodePaths: [fileURLToPath(dependencyDirectory)], globalName: 'solvePlayer',
  platform: 'browser', format: 'iife', target: 'es2020', minify: true, write: false });
const pageBridge = await build({ entryPoints: ['src/youtube/pageBridge.js'], bundle: true,
  platform: 'browser', format: 'iife', target: 'es2020', minify: true, write: false });
mkdirSync('src/youtube/generated', { recursive: true });
writeGenerated('src/youtube/generated/nativeShellPlayerSolver.js', playerSolver.outputFiles[0].text);
const tokenRuntime = await build({ entryPoints: ['scripts/token-runtime.js'], bundle: true,
  nodePaths: [fileURLToPath(dependencyDirectory)],
  platform: 'browser', format: 'iife', target: 'es2020', minify: true, write: false });
const tokenSource = '/* BgUtils (MIT)\n' + readFileSync(new URL('bgutils-js/LICENSE', dependencyDirectory), 'utf8') + '\n*/\n' + tokenRuntime.outputFiles[0].text;
writeGenerated('src/youtube/generated/nativeShellTokenRuntime.js', tokenSource);
const scripts = [
  'core',
  'ui',
  'nav',
  'download',
  'display_dislikes',
  'hide_shorts',
  'gallery',
  'player-hook',
  'shorts',
  'shorts-quality',
  'remove_shorts_ads',
]
  .map((name) => readFileSync(`src/youtube/litube/${name}.js`, 'utf8'))
  .join('\n;\n');
const extension = readFileSync('src/youtube/litube/extension.js', 'utf8');
const webPlayback = readFileSync('src/youtube/webPlayback.js', 'utf8');
const browser = `/* Adapted from LiTube, GPL-3.0. See notices/LiTube-GPL-3.0.txt. */\nif(location.protocol==='https:'&&['www.youtube.com','m.youtube.com','youtube.com','music.youtube.com'].includes(location.hostname)){\n${readFileSync('scripts/browser-adapter.js', 'utf8')}\n${scripts}\n;Lite.module('extensions',()=>{${extension};return true;});\n}\ntrue;`;
const bootstrap = `if(location.protocol==='https:'&&['www.youtube.com','m.youtube.com','youtube.com','music.youtube.com'].includes(location.hostname)){${readFileSync('src/youtube/litube/remove_shorts_ads.js', 'utf8')}}true;`;
writeGenerated('src/youtube/generated/nativeShellBootstrap.js', `${bootstrap}\n${MEDIA_BRIDGE}`);
writeGenerated('src/youtube/generated/nativeShellBrowser.js', `${pageBridge.outputFiles[0].text}\n${MEDIA_BRIDGE}\n${webPlayback}\n${browser}`);
