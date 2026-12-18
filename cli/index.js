#!/usr/bin/env node

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '4.0.0';
const NANO_VERSION = '5.3.1';
const PROXY_VERSION = '3.3.2';
const CODEKB_VERSION = '0.5.0';

const INSTALL_DIR = process.env.HELIOSDB_CLI_INSTALL_DIR || path.join(os.homedir(), '.heliosdb', 'bin');

const COMPONENTS = {
  nano: {
    binaryName: 'heliosdb-nano',
    version: NANO_VERSION,
    repo: 'HeliosDatabase/HeliosDB-Nano',
    targets: {
      'darwin-arm64': {
        asset: `heliosdb-nano-v${NANO_VERSION}-aarch64-apple-darwin.tar.gz`,
        archive: 'tar.gz',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'linux-x64': {
        asset: `heliosdb-nano-v${NANO_VERSION}-x86_64-unknown-linux-gnu.tar.gz`,
        archive: 'tar.gz',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'linux-arm64': {
        asset: `heliosdb-nano-v${NANO_VERSION}-aarch64-unknown-linux-gnu.tar.gz`,
        archive: 'tar.gz',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'win32-x64': {
        asset: `heliosdb-nano-v${NANO_VERSION}-x86_64-pc-windows-msvc.zip`,
        archive: 'zip',
        sha256: 'PENDING_RELEASE_SHA256',
      },
    },
  },
  proxy: {
    binaryName: 'heliosdb-proxy',
    version: PROXY_VERSION,
    repo: 'HeliosDatabase/HeliosDB-Proxy',
    targets: {
      'darwin-arm64': {
        asset: 'heliosdb-proxy-macos-aarch64.tar.gz',
        extractedName: 'heliosdb-proxy-macos-aarch64',
        archive: 'tar.gz',
        sha256: 'c39eb538a143437e2347e901a849b5dfa43cc4267f0ff4d7f6d678b59a14e565',
      },
      'darwin-x64': {
        asset: 'heliosdb-proxy-macos-x86_64.tar.gz',
        extractedName: 'heliosdb-proxy-macos-x86_64',
        archive: 'tar.gz',
        sha256: 'd6dfecc4cfac62b20f87d1551d4c1927f0bccf07bd4dfc32a41c67a3397c8199',
      },
      'linux-x64': {
        asset: 'heliosdb-proxy-linux-x86_64.tar.gz',
        extractedName: 'heliosdb-proxy-linux-x86_64',
        archive: 'tar.gz',
        sha256: 'a6f8b67092539281bdda6018a4899cc128c7adc11a45d1a896f57a20f8e5b5da',
      },
      'linux-arm64': {
        asset: 'heliosdb-proxy-linux-aarch64.tar.gz',
        extractedName: 'heliosdb-proxy-linux-aarch64',
        archive: 'tar.gz',
        sha256: '811a0c36f35d185f5ab8d9528913004b406c215583e629e01bb998b3cf31dd08',
      },
    },
  },
  codekb: {
    binaryName: 'heliosdb-codekb-mcp',
    version: CODEKB_VERSION,
    repo: 'HeliosDatabase/HeliosDB-CodeKB-MCP',
    targets: {
      'darwin-arm64': {
        asset: 'heliosdb-codekb-mcp-macos-aarch64',
        archive: 'raw',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'darwin-x64': {
        asset: 'heliosdb-codekb-mcp-macos-x86_64',
        archive: 'raw',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'linux-x64': {
        asset: 'heliosdb-codekb-mcp-linux-x86_64',
        archive: 'raw',
        sha256: 'PENDING_RELEASE_SHA256',
      },
      'linux-arm64': {
        asset: 'heliosdb-codekb-mcp-linux-aarch64',
        archive: 'raw',
        sha256: 'PENDING_RELEASE_SHA256',
      },
    },
  },
};

function getPlatformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

function getBinarySpec(component, platform = process.platform, arch = process.arch) {
  const cfg = COMPONENTS[component];
  if (!cfg) {
    throw new Error(`Unknown component: ${component}`);
  }
  const key = getPlatformKey(platform, arch);
  const target = cfg.targets[key];
  if (!target) {
    throw new Error(`Unsupported platform for ${component}: ${key}`);
  }
  const url = `https://github.com/${cfg.repo}/releases/download/v${cfg.version}/${target.asset}`;
  return { ...cfg, ...target, url, platformKey: key };
}

function getBinaryPath(component = 'nano', installDir = INSTALL_DIR, platform = process.platform) {
  const cfg = COMPONENTS[component];
  const ext = platform === 'win32' ? '.exe' : '';
  return path.join(installDir, `${cfg.binaryName}${ext}`);
}

function getVersionMarkerPath(component = 'nano', installDir = INSTALL_DIR) {
  const cfg = COMPONENTS[component];
  return path.join(installDir, `${cfg.binaryName}.version`);
}

function isBinaryUpToDate(component = 'nano', installDir = INSTALL_DIR) {
  const binPath = getBinaryPath(component, installDir);
  if (!fs.existsSync(binPath)) {
    return false;
  }
  const markerPath = getVersionMarkerPath(component, installDir);
  if (!fs.existsSync(markerPath)) {
    return false;
  }
  return fs.readFileSync(markerPath, 'utf8').trim() === COMPONENTS[component].version;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function downloadAndVerify(component, installDir = INSTALL_DIR) {
  const spec = getBinarySpec(component);
  fs.mkdirSync(installDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(installDir, `.stage-${component}-`));
  const downloadPath = path.join(stageDir, spec.asset);
  const destPath = getBinaryPath(component, installDir);

  console.log(`Downloading ${spec.binaryName} v${spec.version} for ${spec.platformKey}...`);
  console.log(`From: ${spec.url}`);

  try {
    execFileSync('curl', ['-fsSL', '-o', downloadPath, spec.url], { stdio: 'inherit' });
    if (spec.sha256.startsWith('PENDING_')) {
      throw new Error(`Release SHA256 for ${spec.asset} is pending release publication`);
    }
    const actualSha = sha256File(downloadPath);
    if (actualSha !== spec.sha256) {
      throw new Error(`SHA256 mismatch for ${spec.asset}: expected ${spec.sha256}, got ${actualSha}`);
    }

    if (spec.archive === 'tar.gz') {
      execFileSync('tar', ['-xzf', downloadPath, '-C', stageDir], { stdio: 'inherit' });
      const extracted = path.join(stageDir, spec.extractedName || path.basename(destPath));
      fs.renameSync(extracted, destPath);
    } else if (spec.archive === 'zip') {
      try {
        execFileSync('tar', ['-xf', downloadPath, '-C', stageDir], { stdio: 'inherit' });
      } catch {
        execFileSync(
          'powershell',
          ['-NoProfile', '-Command', `Expand-Archive -Path '${downloadPath}' -DestinationPath '${stageDir}' -Force`],
          { stdio: 'inherit' }
        );
      }
      const extracted = path.join(stageDir, path.basename(destPath));
      fs.renameSync(extracted, destPath);
    } else if (spec.archive === 'raw') {
      fs.renameSync(downloadPath, destPath);
    }

    if (process.platform !== 'win32') {
      fs.chmodSync(destPath, 0o755);
    }
    fs.writeFileSync(getVersionMarkerPath(component, installDir), `${spec.version}\n`);
    console.log(`Installed ${spec.binaryName} v${spec.version} to ${destPath}`);
  } catch (err) {
    console.error(`Failed to install ${spec.binaryName} v${spec.version}: ${err.message}`);
    console.error(`Manual install: https://github.com/${spec.repo}/releases/tag/v${spec.version}`);
    process.exit(1);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function resolveOptionalBinary(component = 'nano', platform = process.platform, arch = process.arch) {
  const cfg = COMPONENTS[component];
  if (!cfg) return null;
  const key = getPlatformKey(platform, arch);
  const ext = platform === 'win32' ? '.exe' : '';
  const pkgName = `@heliosdb/cli-${key}`;
  try {
    const pkgJsonPath = require.resolve(`${pkgName}/package.json`);
    const candidate = path.join(path.dirname(pkgJsonPath), 'bin', `${cfg.binaryName}${ext}`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  } catch {}
  return null;
}

function ensureBinary(component = 'nano', installDir = INSTALL_DIR) {
  const packaged = resolveOptionalBinary(component);
  if (packaged) {
    return packaged;
  }
  if (!isBinaryUpToDate(component, installDir)) {
    downloadAndVerify(component, installDir);
  }
  return getBinaryPath(component, installDir);
}

function loadProjectConfig(cwd = process.cwd()) {
  const cfgPath = path.join(cwd, 'heliosdb.config.json');
  if (!fs.existsSync(cfgPath)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

function buildNanoStartArgs(config = {}, extraArgs = []) {
  return [
    'start',
    '--data-dir', config.data_dir || './heliosdb-data',
    '--port', String(config.port || 5432),
    '--listen', '127.0.0.1',
    '--http-listen', '127.0.0.1',
    '--http-port', String(config.http_port || 8080),
    '--mysql',
    '--mysql-listen', `127.0.0.1:${config.mysql_port || 3306}`,
    ...extraArgs,
  ];
}

function buildNanoChildEnv(config = {}, baseEnv = process.env) {
  const env = { ...baseEnv };
  if (config.auth && config.auth.jwt_secret && !env.HELIOSDB_JWT_SECRET) {
    env.HELIOSDB_JWT_SECRET = config.auth.jwt_secret;
  }
  return env;
}

function setupMcpConfigs(cwd = process.cwd(), url = 'http://127.0.0.1:8765/mcp') {
  const mcpJsonPath = path.join(cwd, '.mcp.json');
  const existingMcp = fs.existsSync(mcpJsonPath)
    ? JSON.parse(fs.readFileSync(mcpJsonPath, 'utf8'))
    : {};
  existingMcp.mcpServers = existingMcp.mcpServers || {};
  existingMcp.mcpServers['helios-codekb'] = { type: 'http', url };
  fs.writeFileSync(mcpJsonPath, `${JSON.stringify(existingMcp, null, 2)}\n`);

  const vscodeDir = path.join(cwd, '.vscode');
  fs.mkdirSync(vscodeDir, { recursive: true });
  const vscodeMcpPath = path.join(vscodeDir, 'mcp.json');
  const existingVscode = fs.existsSync(vscodeMcpPath)
    ? JSON.parse(fs.readFileSync(vscodeMcpPath, 'utf8'))
    : {};
  existingVscode.servers = existingVscode.servers || {};
  existingVscode.servers['helios-codekb'] = { type: 'http', url };
  fs.writeFileSync(vscodeMcpPath, `${JSON.stringify(existingVscode, null, 2)}\n`);

  return { mcpJsonPath, vscodeMcpPath };
}

function spawnPassthrough(binPath, args, env = process.env) {
  const child = spawn(binPath, args, { stdio: 'inherit', env });
  child.on('exit', (code) => process.exit(code || 0));
}

function runNanoSubcommand(subcommand, extraArgs = []) {
  const binPath = ensureBinary('nano');
  spawnPassthrough(binPath, [subcommand, ...extraArgs]);
}

const commands = {
  init() {
    console.log('Initializing HeliosDB project...');
    fs.mkdirSync('migrations', { recursive: true });
    if (!fs.existsSync('heliosdb.config.json')) {
      fs.writeFileSync('heliosdb.config.json', JSON.stringify({
        port: 5432,
        http_port: 8080,
        mysql_port: 3306,
        data_dir: './heliosdb-data',
        auth: { jwt_secret: crypto.randomBytes(32).toString('hex') },
      }, null, 2));
    }
    if (!fs.existsSync('.gitignore')) {
      fs.writeFileSync('.gitignore', 'heliosdb-data/\n.env\n');
    } else {
      const content = fs.readFileSync('.gitignore', 'utf8');
      if (!content.includes('heliosdb-data')) {
        fs.appendFileSync('.gitignore', '\nheliosdb-data/\n');
      }
    }
    console.log('Created:');
    console.log('  heliosdb.config.json');
    console.log('  migrations/');
    console.log('\nRun: npx heliosdb start');
  },

  start(extraArgs = []) {
    const binPath = ensureBinary('nano');
    const config = loadProjectConfig();
    const args = buildNanoStartArgs(config, extraArgs);
    const env = buildNanoChildEnv(config);

    console.log(`Starting HeliosDB Nano v${NANO_VERSION}...`);
    spawnPassthrough(binPath, args, env);
  },

  studio() {
    const config = loadProjectConfig();
    const port = config.http_port || 8080;
    const url = `http://localhost:${port}/docs`;
    console.log(`Opening HeliosDB Studio at ${url}`);
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    try {
      execFileSync(opener, [url], { stdio: 'ignore' });
    } catch {
      console.log(`Open in your browser: ${url}`);
    }
  },

  proxy(args = []) {
    const sub = args[0] || 'help';
    if (sub === 'help' || sub === '--help' || sub === '-h') {
      console.log(`
HeliosDB Proxy CLI v${PROXY_VERSION}

Usage: npx heliosdb proxy <command> [args...]

Commands:
  start [flags...]    Start heliosdb-proxy daemon
  check [flags...]    Validate proxy.toml configuration offline
  top [flags...]      Open live terminal dashboard
  shard <subcommand>  Manage 16,384-slot sharding
  cluster <cmd>       Manage multi-proxy fleet
  version             Show proxy binary version
`);
      return;
    }
    const binPath = ensureBinary('proxy');
    if (sub === 'start') {
      spawnPassthrough(binPath, args.slice(1));
    } else if (sub === 'version') {
      execFileSync(binPath, ['--version'], { stdio: 'inherit' });
    } else {
      spawnPassthrough(binPath, args);
    }
  },

  codekb(args = []) {
    const sub = args[0] || 'help';
    if (sub === 'help' || sub === '--help' || sub === '-h') {
      console.log(`
HeliosDB CodeKB-MCP CLI v${CODEKB_VERSION}

Usage: npx heliosdb codekb <command> [args...]

Commands:
  setup [--url URL]   Create/update .mcp.json and .vscode/mcp.json (default http://127.0.0.1:8765/mcp)
  init [flags...]     Initialize a CodeKB index (--source .)
  ingest [flags...]   Ingest or update repository (--git-changed, --only-paths, --with-embeddings)
  serve [flags...]    Start stdio or HTTP MCP server (--http 127.0.0.1:8765)
  status [flags...]   Show CodeKB index status
  doctor [flags...]   Diagnose CodeKB lock and server health
  config <subcmd>     Show or update CodeKB user config
  version             Show CodeKB-MCP binary version
`);
      return;
    }
    if (sub === 'setup') {
      const urlIdx = args.indexOf('--url');
      const url = urlIdx !== -1 && args[urlIdx + 1] ? args[urlIdx + 1] : 'http://127.0.0.1:8765/mcp';
      const written = setupMcpConfigs(process.cwd(), url);
      console.log(`Configured CodeKB MCP (${url}):`);
      console.log(`  ${written.mcpJsonPath}`);
      console.log(`  ${written.vscodeMcpPath}`);
      return;
    }
    const binPath = ensureBinary('codekb');
    if (sub === 'version') {
      execFileSync(binPath, ['--version'], { stdio: 'inherit' });
    } else {
      spawnPassthrough(binPath, args);
    }
  },

  version() {
    console.log(`heliosdb CLI v${VERSION}`);
    console.log(`  target Nano:       v${NANO_VERSION}`);
    console.log(`  target Proxy:      v${PROXY_VERSION}`);
    console.log(`  target CodeKB-MCP: v${CODEKB_VERSION}`);
    for (const component of ['nano', 'proxy', 'codekb']) {
      const binPath = getBinaryPath(component);
      if (fs.existsSync(binPath)) {
        try {
          execFileSync(binPath, ['--version'], { stdio: 'inherit' });
        } catch {}
      }
    }
  },

  help() {
    console.log(`
HeliosDB CLI v${VERSION}

Usage: npx heliosdb <command> [args...]

Core Commands:
  init              Scaffold a new HeliosDB project
  start             Start local HeliosDB Nano v${NANO_VERSION} server
  studio            Open API explorer (Swagger UI)
  version           Show CLI and installed component versions
  help              Show this help

Nano v5 Pass-Through Commands:
  dev | doctor | repl | query | shard | mcp | admin | audit | backup | restore

Component Managers:
  proxy <cmd>       Manage HeliosDB-Proxy v${PROXY_VERSION} (start, check, top, shard, cluster)
  codekb <cmd>      Manage HeliosDB CodeKB-MCP v${CODEKB_VERSION} (setup, init, ingest, serve, status, doctor)

Getting started:
  npx heliosdb init
  npx heliosdb start
  npx heliosdb codekb setup

Docs: https://heliosdb.com/docs/nano/
Source: https://github.com/HeliosDatabase/HeliosDB-Nano
`);
  },
};

const NANO_PASSTHROUGH = ['dev', 'doctor', 'repl', 'query', 'shard', 'mcp', 'admin', 'audit', 'backup', 'restore'];
for (const sub of NANO_PASSTHROUGH) {
  commands[sub] = (extraArgs = []) => runNanoSubcommand(sub, extraArgs);
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'help';
  const rest = argv.slice(1);
  if (commands[cmd]) {
    commands[cmd](rest);
  } else {
    console.error(`Unknown command: ${cmd}`);
    commands.help();
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  VERSION,
  NANO_VERSION,
  PROXY_VERSION,
  CODEKB_VERSION,
  COMPONENTS,
  getPlatformKey,
  getBinarySpec,
  getBinaryPath,
  resolveOptionalBinary,
  buildNanoStartArgs,
  buildNanoChildEnv,
  setupMcpConfigs,
  main,
};
