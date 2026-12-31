'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createApp, normalizeBot, resolveBotVersion } = require('./index');

function fakeBotFactory(calls) {
  return (options) => {
    const bot = new EventEmitter();
    bot.username = options.username;
    bot.entity = null;
    bot.quitCalls = 0;
    bot.quit = () => {
      bot.quitCalls += 1;
      bot.emit('end', 'manualQuit');
    };
    bot.look = () => {};
    bot.setControlState = () => {};
    bot.swingArm = () => {};
    calls.push({ options, bot });
    return bot;
  };
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`
  };
}

async function request(baseUrl, method, pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() };
}

test('normalizeBot validates the complete account object', () => {
  assert.deepEqual(
    normalizeBot({
      id: 'falixaaa',
      host: 'qawqaw.falixsrv.me',
      port: '25618',
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline'
    }),
    {
      id: 'falixaaa',
      host: 'qawqaw.falixsrv.me',
      port: 25618,
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline',
      ServerId: '',
      ApiKey: '',
      AutoWake: false
    }
  );
  assert.equal(normalizeBot({
    id: 'falixaaa',
    host: '',
    port: '',
    username: 'falixaaa',
    version: '1.21.11',
    auth: 'offline',
    ServerId: '3564044',
    ApiKey: 'secret-key'
  }).host, '');
  assert.throws(
    () => normalizeBot({ id: 'bad id', host: 'https://example.com', port: 0, username: 'x', version: 'latest', auth: 'mojang' }),
    /id 只能/
  );
});

test('resolveBotVersion falls back for unsupported 1.21.11 dependency sets', () => {
  assert.equal(resolveBotVersion('auto', true), false);
  assert.equal(resolveBotVersion('1.21.11', true), '1.21.11');
  assert.equal(resolveBotVersion('1.21.11', false), '1.21.4');
  assert.equal(resolveBotVersion('1.20.4', false), '1.20.4');
});

test('panel API creates, edits, deletes and persists bots in a local file', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-afk-panel-test-'));
  const calls = [];
  const seedConfigs = [
    {
      id: 'falixaaa',
      host: 'qawqaw.falixsrv.me',
      port: 25618,
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline'
    }
  ];

  let instance = createApp({
    dataDir,
    seedConfigs,
    botFactory: fakeBotFactory(calls),
    autoStart: false,
    reconnectDelayMs: 10,
    socketReconnectDelayMs: 10
  });
  let running = await listen(instance.app);

  try {
    let result = await request(running.baseUrl, 'GET', '/api/status');
    assert.equal(result.status, 200);
    assert.equal(result.json.bots.length, 1);
    assert.equal(result.json.bots[0].id, 'falixaaa');

    result = await request(running.baseUrl, 'POST', '/api/bots', {
      id: 'premium',
      host: 'mc.example.com',
      port: 25565,
      username: 'owner@example.com',
      version: 'auto',
      auth: 'microsoft'
    });
    assert.equal(result.status, 201);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.version, false);
    assert.equal(calls[0].options.auth, 'microsoft');
    assert.ok(calls[0].options.profilesFolder.endsWith(path.join('auth')));
    calls[0].options.onMsaCode({
      verification_uri: 'https://www.microsoft.com/link',
      user_code: 'ABCD-EFGH'
    });
    result = await request(running.baseUrl, 'GET', '/api/status');
    assert.match(result.json.bots[1].authMessage, /ABCD-EFGH/);

    result = await request(running.baseUrl, 'POST', '/api/bots', {
      id: 'premium',
      host: 'duplicate.example.com',
      port: 25565,
      username: 'duplicate',
      version: '1.20.4',
      auth: 'offline'
    });
    assert.equal(result.status, 400);
    assert.match(result.json.error, /id 已存在/);

    // Renaming only the id must not reconnect the bot.
    result = await request(running.baseUrl, 'PUT', '/api/bots/falixaaa', {
      id: 'qawqaw-bot',
      host: 'qawqaw.falixsrv.me',
      port: 25618,
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline'
    });
    assert.equal(result.status, 200);
    assert.equal(calls.length, 1);

    // Changing connection fields stops the old bot and starts a new one.
    result = await request(running.baseUrl, 'PUT', '/api/bots/qawqaw-bot', {
      id: 'qawqaw-bot',
      host: 'new.example.com',
      port: 25566,
      username: 'new_name',
      version: '1.20.4',
      auth: 'offline'
    });
    assert.equal(result.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.host, 'new.example.com');
    assert.equal(calls[1].options.port, 25566);

    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'bots.json'), 'utf8'));
    assert.equal(saved.length, 2);
    assert.equal(saved[0].host, 'new.example.com');
  } finally {
    instance.close();
    await new Promise((resolve) => running.server.close(resolve));
  }

  // A fresh app instance reads the local file instead of the seed config.
  const restartCalls = [];
  instance = createApp({
    dataDir,
    seedConfigs,
    botFactory: fakeBotFactory(restartCalls),
    autoStart: false
  });
  running = await listen(instance.app);
  try {
    let result = await request(running.baseUrl, 'GET', '/api/status');
    assert.deepEqual(
      result.json.bots.map((bot) => bot.id),
      ['qawqaw-bot', 'premium']
    );

    result = await request(running.baseUrl, 'DELETE', '/api/bots/premium');
    assert.equal(result.status, 200);
    result = await request(running.baseUrl, 'DELETE', '/api/bots/qawqaw-bot');
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'bots.json'), 'utf8')), []);
  } finally {
    instance.close();
    await new Promise((resolve) => running.server.close(resolve));
  }

  // An explicitly empty local file is respected after restart.
  instance = createApp({
    dataDir,
    seedConfigs,
    botFactory: fakeBotFactory([]),
    autoStart: false
  });
  try {
    assert.deepEqual(instance.getConfigs(), []);
  } finally {
    instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('ServerId and ApiKey refresh host/port before connecting and stay masked', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-afk-falix-test-'));
  const calls = [];
  const fetchCalls = [];
  const instance = createApp({
    dataDir,
    seedConfigs: [{
      id: 'falixaaa',
      host: '',
      port: '',
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline',
      ServerId: '3564044',
      ApiKey: 'secret-key'
    }],
    botFactory: fakeBotFactory(calls),
    falixFetch: async (url, options) => {
      fetchCalls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{
            display_address: 'eu13-free.falixserver.net',
            ip_alias: 'eu13-free.falixserver.net',
            ip: '162.55.100.208',
            port: 20093,
            is_primary: true
          }]
        })
      };
    },
    autoStart: false,
    reconnectDelayMs: 10,
    socketReconnectDelayMs: 10
  });
  const running = await listen(instance.app);
  try {
    let result = await request(running.baseUrl, 'GET', '/api/status');
    assert.equal(result.json.bots[0].ServerId, '3564044');
    assert.equal(result.json.bots[0].ApiKeyConfigured, true);
    assert.equal('ApiKey' in result.json.bots[0], false);

    result = await request(running.baseUrl, 'POST', '/api/bots/falixaaa/reconnect', {});
    assert.equal(result.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /\/servers\/3564044\/ports$/);
    assert.equal(fetchCalls[0].options.headers.Authorization, 'Bearer secret-key');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.host, 'eu13-free.falixserver.net');
    assert.equal(calls[0].options.port, 20093);

    // Blank ApiKey in an edit keeps the saved key.
    result = await request(running.baseUrl, 'PUT', '/api/bots/falixaaa', {
      id: 'falixaaa',
      host: 'eu13-free.falixserver.net',
      port: 20093,
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline',
      ServerId: '3564044',
      ApiKey: ''
    });
    assert.equal(result.status, 200);
    assert.equal(result.json.bot.ApiKeyConfigured, true);

    // Explicit null clears it.
    result = await request(running.baseUrl, 'PUT', '/api/bots/falixaaa', {
      id: 'falixaaa',
      host: 'eu13-free.falixserver.net',
      port: 20093,
      username: 'falixaaa',
      version: '1.21.11',
      auth: 'offline',
      ServerId: '',
      ApiKey: null
    });
    assert.equal(result.status, 200);
    assert.equal(result.json.bot.ApiKeyConfigured, false);
  } finally {
    instance.close();
    await new Promise((resolve) => running.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('AutoWake checkbox config wakes MineStrator with hardcoded API and skips Falix', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-afk-minestrator-test-'));
  const calls = [];
  const wakeCalls = [];
  const falixCalls = [];
  const instance = createApp({
    dataDir,
    seedConfigs: [{
      id: 'minestrator',
      host: '91.197.6.19',
      port: 26895,
      username: 'minestrator',
      version: '1.21.11',
      auth: 'offline',
      ServerId: '526373',
      ApiKey: 'mine-secret',
      AutoWake: true
    }],
    botFactory: fakeBotFactory(calls),
    falixFetch: async (...args) => {
      falixCalls.push(args);
      throw new Error('Falix API should not be called for MineStrator');
    },
    minestratorFetch: async (url, options) => {
      wakeCalls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({ api: { code: 200, data: { scheduled: true } } })
      };
    },
    wakeWaitMs: 0,
    wakeCooldownMs: 0,
    autoStart: false,
    reconnectDelayMs: 10,
    socketReconnectDelayMs: 10
  });
  const running = await listen(instance.app);
  try {
    let result = await request(running.baseUrl, 'GET', '/api/status');
    assert.equal(result.json.bots[0].AutoWake, true);
    assert.equal(result.json.bots[0].ApiKeyConfigured, true);
    assert.equal('ApiKey' in result.json.bots[0], false);

    result = await request(running.baseUrl, 'POST', '/api/bots/minestrator/reconnect', {});
    assert.equal(result.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(falixCalls.length, 0);
    assert.equal(wakeCalls.length, 1);
    assert.equal(wakeCalls[0].url, 'https://mine.sttr.io/server/526373/poweraction');
    assert.equal(wakeCalls[0].options.method, 'PUT');
    assert.equal(
      wakeCalls[0].options.headers.Authorization,
      `Bearer ${Buffer.from('mine-secret', 'utf8').toString('base64')}`
    );
    assert.deepEqual(JSON.parse(wakeCalls[0].options.body), { poweraction: 'start' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.host, '91.197.6.19');
    assert.equal(calls[0].options.port, 26895);
  } finally {
    instance.close();
    await new Promise((resolve) => running.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('connect watchdog force-reconnects a bot that never spawns', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-afk-watchdog-'));
  const calls = [];
  const instance = createApp({
    dataDir,
    seedConfigs: [
      {
        id: 'falixaaa',
        host: 'example.com',
        port: 25565,
        username: 'falixaaa',
        version: '1.21.11',
        auth: 'offline',
        ServerId: '',
        ApiKey: '',
        AutoWake: false
      }
    ],
    botFactory: fakeBotFactory(calls),
    reconnectDelayMs: 10,
    socketReconnectDelayMs: 10,
    connectTimeoutMs: 30,
    startDelayMs: 0
  });
  const running = await listen(instance.app);
  try {
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.ok(calls.length >= 2, `expected watchdog to reconnect, got ${calls.length} attempts`);
    assert.ok(calls[0].bot.quitCalls >= 1);
    const result = await request(running.baseUrl, 'GET', '/api/status');
    assert.ok(result.json.bots[0].reconnects >= 1);
  } finally {
    instance.close();
    await new Promise((resolve) => running.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
