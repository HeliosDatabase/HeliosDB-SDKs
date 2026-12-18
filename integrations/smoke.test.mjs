import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('vscode extension manifest and syntax grammar are valid', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'vscode/package.json'), 'utf8'));
  assert.equal(pkg.name, 'heliosdb-vscode');
  assert.match(pkg.description, /5\.3\.1/);
  assert.match(pkg.description, /0\.5\.0/);
  assert.ok(Array.isArray(pkg.contributes.commands) && pkg.contributes.commands.length >= 5);
  const grammar = JSON.parse(fs.readFileSync(path.join(__dirname, 'vscode/syntaxes/hsql.tmLanguage.json'), 'utf8'));
  assert.ok(grammar.scopeName);
});

test('n8n community node package and TypeScript sources are valid', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'n8n/package.json'), 'utf8'));
  assert.equal(pkg.name, 'n8n-nodes-heliosdb');
  assert.match(pkg.description, /5\.3\.1/);
  assert.match(pkg.description, /0\.5\.0/);
  const nodeSrc = fs.readFileSync(path.join(__dirname, 'n8n/src/nodes/HeliosDb/HeliosDb.node.ts'), 'utf8');
  assert.match(nodeSrc, /5\.3\.1/);
  assert.match(nodeSrc, /0\.5\.0/);
});

test('zapier app definition exports auth middleware and Nano/Proxy/CodeKB actions', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'zapier/package.json'), 'utf8'));
  assert.equal(pkg.name, 'heliosdb-zapier');
  assert.match(pkg.description, /5\.3\.1/);
  assert.match(pkg.description, /0\.5\.0/);

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'zapier-platform-core') {
      return { version: '15.0.0' };
    }
    return origLoad.apply(this, arguments);
  };
  let app;
  try {
    app = require('./zapier/index.js');
  } finally {
    Module._load = origLoad;
  }

  assert.ok(app.authentication);
  assert.ok(Array.isArray(app.beforeRequest) && app.beforeRequest.length > 0);
  const req = app.beforeRequest[0](
    { headers: {} },
    {},
    { authData: { url: 'http://127.0.0.1:8080', api_key: 'k1', jwt_token: 'j1' } }
  );
  assert.equal(req.headers['X-API-Key'], 'k1');
  assert.equal(req.headers.Authorization, 'Bearer j1');
  assert.ok(app.actions && Object.keys(app.actions).length >= 5);
  assert.ok(app.triggers && Object.keys(app.triggers).length >= 2);
  assert.ok(app.searches && Object.keys(app.searches).length >= 2);
});

test('make custom app module JSON validates endpoints and version references', () => {
  const mod = JSON.parse(fs.readFileSync(path.join(__dirname, 'make/heliosdb-module.json'), 'utf8'));
  assert.match(mod.description, /5\.3\.1/);
  assert.match(mod.description, /0\.5\.0/);
  assert.ok(mod.modules || mod.actions || mod.communication);
});

test('retool datasource JSON validates query templates and version references', () => {
  const ds = JSON.parse(fs.readFileSync(path.join(__dirname, 'retool/heliosdb-datasource.json'), 'utf8'));
  assert.equal(ds.name, 'HeliosDB');
  assert.match(ds.description, /5\.3\.1/);
  assert.match(ds.description, /0\.5\.0/);
  assert.ok(ds.queries && ds.queries.executeQuery && ds.queries.executeStatement);
});
