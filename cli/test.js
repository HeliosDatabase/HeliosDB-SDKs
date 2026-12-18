const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = require('./index.js');
const pkg = require('./package.json');

test('package metadata uses @heliosdb/cli, optionalDependencies, and zero install scripts', () => {
  assert.equal(pkg.name, '@heliosdb/cli');
  assert.equal(pkg.bin.heliosdb, './index.js');
  assert.equal(pkg.scripts.preinstall, undefined);
  assert.equal(pkg.scripts.postinstall, undefined);
  assert.deepEqual(Object.keys(pkg.optionalDependencies).sort(), [
    '@heliosdb/cli-darwin-arm64',
    '@heliosdb/cli-darwin-x64',
    '@heliosdb/cli-linux-arm64',
    '@heliosdb/cli-linux-x64',
    '@heliosdb/cli-win32-x64',
  ]);
});

test('component versions match latest releases', () => {
  assert.equal(cli.NANO_VERSION, '5.3.1');
  assert.equal(cli.PROXY_VERSION, '3.3.2');
  assert.equal(cli.CODEKB_VERSION, '0.5.0');
});

test('Nano Windows x64 zip target is supported', () => {
  const win = cli.getBinarySpec('nano', 'win32', 'x64');
  assert.equal(win.archive, 'zip');
  assert.equal(
    win.url,
    'https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.3.1/heliosdb-nano-v5.3.1-x86_64-pc-windows-msvc.zip'
  );
  assert.equal(win.sha256, 'PENDING_RELEASE_SHA256');
});

test('Proxy and CodeKB binary URLs resolve cleanly', () => {
  const proxy = cli.getBinarySpec('proxy', 'linux', 'x64');
  assert.equal(proxy.extractedName, 'heliosdb-proxy-linux-x86_64');
  assert.equal(
    proxy.url,
    'https://github.com/HeliosDatabase/HeliosDB-Proxy/releases/download/v3.3.2/heliosdb-proxy-linux-x86_64.tar.gz'
  );

  const codekb = cli.getBinarySpec('codekb', 'darwin', 'arm64');
  assert.equal(codekb.archive, 'raw');
  assert.equal(
    codekb.url,
    'https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.5.0/heliosdb-codekb-mcp-macos-aarch64'
  );
});

test('buildNanoStartArgs includes http_port and jwt secret env', () => {
  const args = cli.buildNanoStartArgs(
    { data_dir: './db', port: 5433, http_port: 8090, mysql_port: 3307 },
    ['--in-memory']
  );
  assert.deepEqual(args, [
    'start',
    '--data-dir', './db',
    '--port', '5433',
    '--listen', '127.0.0.1',
    '--http-listen', '127.0.0.1',
    '--http-port', '8090',
    '--mysql',
    '--mysql-listen', '127.0.0.1:3307',
    '--in-memory',
  ]);
  const env = cli.buildNanoChildEnv({ auth: { jwt_secret: 'secret-123' } }, {});
  assert.equal(env.HELIOSDB_JWT_SECRET, 'secret-123');
});

test('setupMcpConfigs writes .mcp.json and .vscode/mcp.json non-destructively', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-cli-test-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { url: 'http://x' } } }));
    cli.setupMcpConfigs(tmpDir, 'http://127.0.0.1:8765/mcp');
    const mcp = JSON.parse(fs.readFileSync(path.join(tmpDir, '.mcp.json'), 'utf8'));
    const vscode = JSON.parse(fs.readFileSync(path.join(tmpDir, '.vscode', 'mcp.json'), 'utf8'));
    assert.equal(mcp.mcpServers.other.url, 'http://x');
    assert.equal(mcp.mcpServers['helios-codekb'].url, 'http://127.0.0.1:8765/mcp');
    assert.equal(vscode.servers['helios-codekb'].type, 'http');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
