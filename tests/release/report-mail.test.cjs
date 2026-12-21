'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const net = require('node:net');
const tls = require('node:tls');
const ExcelJS = require('exceljs');
const Mail = require('../../scripts/report-mail.cjs');
const Reports = require('../../server/report-center.cjs');
const Transport = require('../../server/report-mail-transport.cjs');
const Policy = require('../../server/report-mail-policy.cjs');

function sample() {
  return {
    smtp: { url: 'smtps://127.0.0.1:2465', from: 'wms@musonoi.test' },
    recipientAllowlist: ['reader@musonoi.test', 'supervisor@musonoi.test'],
    schedules: [{
      id: 'warehouse-reports', hour: 7, frequency: 'daily', actor: 'report-user',
      recipients: ['reader@musonoi.test'], reports: [{ kind: 'movement', product: 'CU_CATHODE' }]
    }]
  };
}

async function isolated(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'musonoi-report-mail-test-'));
  t.after(async () => {
    for (const name of await fs.readdir(dir)) await fs.unlink(path.join(dir, name));
    await fs.rmdir(dir);
  });
  return dir;
}

function fakePool(permissions, active = true) {
  const c = new EventEmitter();
  c.release = () => {};
  c.query = async sql => {
    if (sql.includes('FROM users')) {
      assert.match(sql, /active AND deleted_at IS NULL/);
      return { rows: active ? [{ id: 'actor-id', role_code: 'report-reader', language_code: 'zh-CN' }] : [] };
    }
    if (sql.includes('FROM role_permissions')) {
      return { rows: permissions.map(permission_code => ({ permission_code })) };
    }
    return { rows: [] };
  };
  return { connect: async () => c };
}

test('report mail is disabled without configuration and TEST refuses external delivery targets', async () => {
  assert.equal(await Mail.settings({ APP_ENV: 'production' }), null);
  const config = sample();
  assert.equal(Mail.validate(config, 'test').smtp.url, 'smtps://127.0.0.1:2465');
  assert.equal(Mail.validate(config, 'test').smtp.mode, 'auth');
  assert.throws(() => Transport.validateHost({ ...config, smtp: { ...config.smtp, mode: 'auto' } }, 'production'),
    { code: 'REPORT_MAIL_CONFIG_INVALID' });
  config.smtp.url = 'smtps://smtp.company.example:2465';
  assert.throws(() => Mail.validate(config, 'test'), { code: 'REPORT_MAIL_TEST_DESTINATION_FORBIDDEN' });
  assert.equal(Mail.validate(config, 'production').schedules.length, 1);
  config.smtp.url = 'smtps://127.0.0.1:2465';
  config.recipientAllowlist.push('reader@company.example');
  assert.throws(() => Mail.validate(config, 'test'), { code: 'REPORT_MAIL_TEST_DESTINATION_FORBIDDEN' });
  config.recipientAllowlist.pop();
  config.schedules[0].recipients = ['unlisted@musonoi.test'];
  assert.throws(() => Mail.validate(config, 'test'), { code: 'REPORT_MAIL_SCHEDULE_INVALID' });
  config.schedules[0].recipients = ['reader@musonoi.test'];
  config.smtp.url = 'smtp://private:secret@127.0.0.1:587';
  assert.throws(() => Mail.validate(config, 'test'), { code: 'REPORT_MAIL_SMTP_INVALID' });
});

test('saved delivery plans override the legacy file without bypassing its recipient policy', () => {
  const legacy = { ...sample(), environment: 'test' };
  assert.deepEqual(Mail.selectedSchedules(legacy, { version: 0, enabled: false, schedules: [] }), legacy.schedules);
  const { schedules, ...relay } = legacy;
  assert.deepEqual(Mail.selectedSchedules(relay, { version: 0, enabled: false, schedules: [] }), []);
  assert.deepEqual(Mail.selectedSchedules(relay, { version: 1, enabled: true, schedules }), schedules);
  assert.deepEqual(Mail.selectedSchedules(legacy, { version: 2, enabled: false, schedules }), []);
  const unapproved = [{ ...schedules[0], recipients: ['outside@musonoi.test'] }];
  assert.throws(() => Mail.selectedSchedules(relay, { version: 2, enabled: true, schedules: unapproved }),
    { code: 'REPORT_MAIL_SCHEDULE_INVALID' });
  const paused = { ...unapproved[0], enabled: false, id: 'paused-plan' };
  assert.deepEqual(Mail.selectedSchedules(relay, { version: 3, enabled: true, schedules: [...schedules, paused] }), schedules);
  assert.deepEqual(Mail.selectedSchedules({ ...legacy, schedules: [{ ...schedules[0], enabled: false }] },
    { version: 0, enabled: false, schedules: [] }), []);
});

test('account delivery resolves the latest approved registered email and rejects unavailable accounts', async () => {
  const id = '14b5a342-fa7a-4edb-9e47-309c2e9fe5b1';
  const { recipients, ...fields } = sample().schedules[0];
  const schedule = { ...fields, recipientAccounts: [id] };
  const config = Transport.validateHost({ ...sample(), recipientDomains: ['musonoi.test'] }, 'test');
  let email = 'reader@musonoi.test';
  const c = { async query(sql, args) {
    assert.match(sql, /active AND deleted_at IS NULL/);
    assert.match(sql, /contact_email AS email/);
    assert.deepEqual(args, [[id]]);
    return { rows: email ? [{ id, email }] : [] };
  } };
  assert.deepEqual(Mail.selectedSchedules(config, { version: 1, enabled: true, schedules: [schedule] }), [schedule]);
  assert.deepEqual(await Mail.scheduledRecipients(c, schedule, config), ['reader@musonoi.test']);
  email = 'updated@musonoi.test';
  assert.deepEqual(await Mail.scheduledRecipients(c, schedule, config), ['updated@musonoi.test']);
  assert.equal(Transport.approvedRecipient(config, email, true), false);
  email = 'outside@sub.musonoi.test';
  await assert.rejects(Mail.scheduledRecipients(c, schedule, config), { code: 'REPORT_MAIL_RECIPIENT_UNAVAILABLE' });
  email = null;
  await assert.rejects(Mail.scheduledRecipients(c, schedule, config), { code: 'REPORT_MAIL_RECIPIENT_UNAVAILABLE' });
});

test('report email administration persists plans, respects authorization and avoids writing addresses to audit', async t => {
  const app = require('fastify')();
  const settings = require('../../server/report-mail-settings.cjs');
  const { digest } = require('../../server/security.cjs');
  const dir = await isolated(t), env = {};
  t.after(() => app.close());
  const route = settings.path;
  const accountId = '14b5a342-fa7a-4edb-9e47-309c2e9fe5b1';
  let contactEmail = 'reader@musonoi.test';
  const decisions = [];
  const records = new Map();
  let policy = { version: 0, enabled: false, schedules: [], updatedAt: null };
  const c = {
    release() {},
    async query(sql, args = []) {
      if (sql.includes('FROM sessions s JOIN users u')) {
        return { rows: [{ id: 'operator-admin', role_code: 'admin', csrf_hash: digest('csrf') }] };
      }
      if (sql.startsWith('SELECT permission_code FROM role_permissions')) {
        return { rows: [{ permission_code: 'system:manage' }] };
      }
      if (sql.includes('ORDER BY u.username')) {
        return { rows: [{ username: 'report-user', displayName: 'Test Account' }] };
      }
      if (sql.includes('contact_email AS email')) {
        assert.match(sql, /active AND deleted_at IS NULL/);
        return { rows: [{ id: accountId, username: 'report-reader', email: contactEmail }] };
      }
      if (sql.includes('FROM report_mail_transport')) return { rows: [{ version: 0 }] };
      if (sql.includes('FROM report_mail_settings')) return { rows: [{ ...policy }] };
      if (sql.startsWith('UPDATE report_mail_settings')) {
        policy = { enabled: args[0], schedules: JSON.parse(args[1]), version: policy.version + 1, updatedAt: '2026-11-27T07:30:00Z' };
        const { schedules, ...response } = policy;
        return { rows: [response] };
      }
      if (sql.startsWith('INSERT INTO audit_logs')) { decisions.push(args); return { rows: [] }; }
      if (sql.includes('FROM idempotency_requests')) return { rows: records.has(args[2]) ? [records.get(args[2])] : [] };
      if (sql.startsWith('INSERT INTO idempotency_requests')) {
        records.set(args[2], { request_hash: args[3], response: args[4] });
      }
      return { rows: [] };
    }
  };
  const fail = statusCode => { throw Object.assign(Error('denied'), { statusCode }); };
  settings.register({
    app, cfg: { environment: 'test' }, pool: { connect: async () => c }, env,
    now: () => new Date('2026-11-27T04:59:00Z'),
    permitted: permission => async req => {
      assert.equal(permission, 'system:manage');
      const role_code = req.headers['x-test-role'];
      if (!role_code) fail(401);
      req.user = { id: 'operator-admin', role_code };
      req.cookies = { musonoi_session: 'test-session' };
    },
    csrf: async req => { if (req.headers['x-csrf-token'] !== 'csrf') fail(403); }
  });
  const send = (method, { role = 'admin', csrf = 'csrf', key = 'request-0001', payload } = {}) => app.inject({
    method, url: route, headers: { 'x-test-role': role, 'x-csrf-token': csrf, 'idempotency-key': key }, payload
  });
  assert.equal((await send('GET', { role: '' })).statusCode, 401);
  assert.equal((await send('GET', { role: 'production_operator' })).statusCode, 403);
  const first = await send('GET');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.deepEqual(first.json().schedules, []);
  assert.equal(first.json().recipientAccounts[0].email, contactEmail);
  assert.equal(first.json().transport.canConfigure, false);
  assert.doesNotMatch(first.payload, /smtp|recipientAllowlist|netrc/i);
  assert.equal(first.json().nextDelivery, null);
  const legacy = { ...sample(), recipientDomains: ['musonoi.test'] };
  legacy.schedules[0].recipients = ['Reader@musonoi.test'];
  const at = { at: '2026-11-27T05:00:00.000Z', scheduleIds: [legacy.schedules[0].id] };
  env.WMS_REPORT_MAIL_CONFIG_FILE = path.join(dir, 'host.json');
  await fs.writeFile(env.WMS_REPORT_MAIL_CONFIG_FILE, JSON.stringify({
    ...legacy, schedules: [{ ...legacy.schedules[0], recipients: ['unlisted@musonoi.test'] }]
  }), { mode: 0o600 });
  const invalidLegacy = (await send('GET')).json();
  assert.deepEqual([invalidLegacy.enabled, invalidLegacy.schedules, invalidLegacy.nextDelivery], [false, [], null]);
  await fs.writeFile(env.WMS_REPORT_MAIL_CONFIG_FILE, JSON.stringify(legacy));
  const usingLegacy = (await send('GET')).json();
  assert.equal(usingLegacy.version, 0);
  assert.equal(usingLegacy.enabled, true);
  assert.deepEqual(usingLegacy.schedules, legacy.schedules);
  assert.deepEqual(usingLegacy.nextDelivery, at);
  const payload = { version: 0, enabled: true, schedules: usingLegacy.schedules };
  assert.equal((await send('PUT', { role: 'limited_role_manager', payload })).statusCode, 403);
  assert.equal((await send('PUT', { csrf: '', payload })).statusCode, 403);
  const malicious = { ...payload, schedules: [{ ...payload.schedules[0], recipients: ['x@example.com'] }] };
  assert.equal((await send('PUT', { payload: malicious })).statusCode, 400);
  const unapproved = { ...payload, schedules: [{ ...payload.schedules[0], recipients: ['unlisted@musonoi.test'] }] };
  assert.equal((await send('PUT', { payload: unapproved })).statusCode, 400);
  const invalidActor = { ...payload, schedules: [{ ...payload.schedules[0], actor: 'out-of-scope' }] };
  assert.equal((await send('PUT', { payload: invalidActor })).statusCode, 400);
  const saved = await send('PUT', { payload });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().version, 1);
  assert.deepEqual(saved.json().nextDelivery, at);
  assert.deepEqual(saved.json(), (await send('PUT', { payload })).json());
  const readBack = await send('GET');
  assert.deepEqual(readBack.json().schedules, payload.schedules);
  assert.equal((await send('PUT', { payload, key: 'request-0002' })).statusCode, 409);
  const { recipients, ...scheduleFields } = payload.schedules[0];
  const schedule = { ...scheduleFields, recipientAccounts: [accountId] };
  const newPayload = { version: 1, enabled: true, schedules: [schedule] };
  contactEmail = 'reader@company.example';
  assert.equal((await send('PUT', { payload: newPayload, key: 'request-0003' })).statusCode, 400);
  const restricted = (await send('GET')).json();
  assert.deepEqual(restricted.recipientAccounts, []);
  assert.deepEqual(restricted.unavailableRecipientAccounts.map(({ id, reason }) => [id, reason]), [[accountId, 'NOT_APPROVED']]);
  assert.doesNotMatch(JSON.stringify(restricted.unavailableRecipientAccounts), /@company\.example/);
  contactEmail = 'updated@musonoi.test';
  assert.equal((await send('PUT', { payload: newPayload, key: 'request-0004' })).statusCode, 200);
  assert.deepEqual((await send('GET')).json().schedules, [schedule]);
  contactEmail = null;
  const paused = { ...schedule, actor: 'unavailable-actor', enabled: false };
  const savePaused = await send('PUT', { payload: { version: 2, enabled: true, schedules: [paused] }, key: 'request-0005' });
  assert.equal(savePaused.statusCode, 200);
  assert.equal(savePaused.json().nextDelivery, null);
  const readPaused = (await send('GET')).json();
  assert.deepEqual(readPaused.schedules, [paused]);
  assert.equal(readPaused.unavailableRecipientAccounts[0].reason, 'MISSING_EMAIL');
  assert.equal((await send('PUT', {
    payload: { version: 3, enabled: true, schedules: [{ ...paused, actor: schedule.actor, enabled: true }] },
    key: 'request-0006'
  })).statusCode, 400);
  const disabled = await send('PUT', { payload: { version: 3, enabled: false, schedules: [] }, key: 'request-0007' });
  assert.equal(disabled.statusCode, 200);
  assert.equal(disabled.json().enabled, false);
  assert.equal(disabled.json().nextDelivery, null);
  assert.equal(decisions.length, 4);
  assert.doesNotMatch(JSON.stringify(decisions), /@musonoi\.test|report-user/);
});

test('only administrators with valid CSRF can configure mail and the credential stays encrypted and out of audit', async t => {
  const app = require('fastify')();
  const settings = require('../../server/report-mail-settings.cjs');
  const { digest } = require('../../server/security.cjs');
  const dir = await isolated(t);
  const env = { WMS_REPORT_MAIL_CONFIG_FILE: path.join(dir, 'host.json'), WMS_REPORT_MAIL_KEY_FILE: path.join(dir, 'mail.key') };
  const host = sample();
  await fs.writeFile(env.WMS_REPORT_MAIL_CONFIG_FILE, JSON.stringify({
    ...host, allowedSmtpUrls: [host.smtp.url, 'smtp://127.0.0.1:2587']
  }), { mode: 0o600 });
  await fs.writeFile(env.WMS_REPORT_MAIL_KEY_FILE, 'a7'.repeat(32), { mode: 0o600 });
  t.after(() => app.close());
  const writes = [];
  let row = { version: 0 };
  const c = {
    release() {},
    async query(sql, args = []) {
      if (sql.includes('FROM sessions s JOIN users u')) {
        return { rows: [{ id: 'operator-admin', role_code: 'admin', csrf_hash: digest('csrf') }] };
      }
      if (sql.includes('FROM role_permissions')) return { rows: [{ permission_code: 'system:manage' }] };
      if (sql.includes('FROM report_mail_transport')) {
        if (sql.includes('login_name')) {
          assert.equal(row.mode, 'auth', 'relay must not query login or password');
          return { rows: [{ username: row.username, hasPassword: !!row.sealedPassword }] };
        }
        const { version, mode, url, from } = row;
        return { rows: [{ version, mode, url, from }] };
      }
      if (sql.startsWith('UPDATE report_mail_transport')) {
        const [url, from, username, sealedPassword, mode] = args;
        row = { version: row.version + 1, url, from, username, sealedPassword, mode };
        writes.push(args);
        return { rows: [row] };
      }
      if (sql.startsWith('INSERT INTO audit_logs')) writes.push(args);
      if (sql.includes('idempotency_requests')) assert.fail('credentials must bypass request persistence');
      return { rows: [] };
    }
  };
  const deny = () => { throw Object.assign(Error('denied'), { statusCode: 403 }); };
  settings.register({
    app, cfg: { environment: 'test' }, pool: { connect: async () => c }, env,
    permitted: () => async req => {
      req.user = { id: 'operator-admin', role_code: req.headers['x-test-role'] };
      req.cookies = { musonoi_session: 'test-session' };
    },
    csrf: async req => { if (req.headers['x-csrf-token'] !== 'csrf') deny(); }
  });
  const configure = (payload, role = 'admin', csrf = 'csrf') => app.inject({
    method: 'PUT', url: settings.path + '/transport', headers: { 'x-test-role': role, 'x-csrf-token': csrf }, payload
  });
  const fields = { version: 0, ...host.smtp, username: 'system-mail' };
  const password = 'Synthetic transport credential "A\\B"';
  const body = { ...fields, password };
  assert.equal((await configure(body, 'limited_role_manager')).statusCode, 403);
  assert.equal((await configure(body, 'admin', '')).statusCode, 403);
  assert.equal((await configure({ ...body, url: 'smtp://smtp.example:2587' })).statusCode, 400);
  assert.equal((await configure(fields)).statusCode, 400);
  const response = await configure(body);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.json().hasPassword, true);
  assert.equal(response.json().version, 1);
  assert.doesNotMatch(response.payload, /sealedPassword|Synthetic/);
  assert.equal(writes.length, 2);
  assert.doesNotMatch(JSON.stringify(writes), /Synthetic transport credential/);
  assert.doesNotMatch(JSON.stringify(writes[1]), /wms@|system-mail|sealedPassword/);
  const key = await Transport.readKey(env);
  assert.equal(Transport.open(row.sealedPassword, row, key), password);
  assert.throws(() => Transport.open(row.sealedPassword, { ...row, from: 'other@musonoi.test' }, key),
    { code: 'REPORT_MAIL_CREDENTIAL_INVALID' });
  assert.equal((await configure(body)).statusCode, 409);
  assert.equal((await configure({ ...fields, url: 'smtp://127.0.0.1:2587', version: 1 })).statusCode, 400);
  assert.equal((await configure({ ...fields, version: 1 })).json().version, 1);
  const relay = { version: 1, ...host.smtp, mode: 'ip_relay' };
  await fs.unlink(env.WMS_REPORT_MAIL_KEY_FILE);
  assert.equal((await configure({ ...relay, password })).statusCode, 400);
  assert.equal((await configure({ ...relay, username: fields.username })).statusCode, 400);
  const switched = await configure(relay);
  assert.equal(switched.statusCode, 200);
  assert.deepEqual([switched.json().mode, switched.json().hasPassword, row.username, row.sealedPassword],
    ['ip_relay', false, null, null]);
  assert.equal((await configure({ ...fields, version: 2 })).statusCode, 503);
  await fs.writeFile(env.WMS_REPORT_MAIL_KEY_FILE, 'a7'.repeat(32), { mode: 0o600 });
  assert.equal((await configure({ ...fields, version: 2 })).statusCode, 400);
  assert.equal((await configure({ ...body, version: 2 })).json().mode, 'auth');
});
test('dispatched date ranges use completed Lubumbashi days and months', () => {
  const schedule = sample().schedules[0];
  assert.equal(Mail.duePeriod(schedule, new Date('2026-11-27T04:59:59Z')), null);
  assert.deepEqual(Mail.duePeriod(schedule, new Date('2026-11-27T05:00:00Z')),
    { key: '2026-11-26', from: '2026-11-26', to: '2026-11-26' });
  assert.equal(Mail.duePeriod(schedule, new Date('2026-11-27T20:59:59Z')).key, '2026-11-26');
  schedule.frequency = 'monthly';
  assert.deepEqual(Mail.duePeriod(schedule, new Date('2028-03-01T07:00:00Z')),
    { key: '2028-02', from: '2028-02-01', to: '2028-02-29' });
  assert.equal(Mail.duePeriod(schedule, new Date('2028-03-02T07:00:00Z')), null);
  assert.equal(Mail.duePeriod({ ...schedule, enabled: false }, new Date('2028-03-01T07:00:00Z')), null);
});

test('next nominal delivery uses the Lubumbashi calendar, includes ties and excludes paused plans', () => {
  const delivery = (schedule, now, enabled = true) => Policy.nextDelivery({ enabled, schedules: schedule }, new Date(now));
  const daily = { ...sample().schedules[0], id: 'daily', hour: 0 };
  const monthly = { ...daily, id: 'monthly', frequency: 'monthly' };
  const leapNight = '2028-02-29T22:00:00.000Z';
  assert.deepEqual(delivery([daily, monthly], '2028-02-29T21:59:59Z'),
    { at: leapNight, scheduleIds: ['daily', 'monthly'] });
  assert.deepEqual(delivery([daily, monthly], leapNight), { at: leapNight, scheduleIds: ['daily', 'monthly'] });
  assert.deepEqual(delivery([daily, monthly], '2028-02-29T22:00:00.001Z'),
    { at: '2028-03-01T22:00:00.000Z', scheduleIds: ['daily'] });
  assert.deepEqual(delivery([{ ...daily, enabled: false }, monthly], '2028-02-29T22:00:00.001Z'),
    { at: '2028-03-31T22:00:00.000Z', scheduleIds: ['monthly'] });
  assert.equal(delivery([{ ...daily, enabled: false }], leapNight), null);
  assert.equal(delivery([monthly], leapNight, false), null);
});

test('only a summary worksheet is attached while interactive exports keep both sheets', async () => {
  const req = { user: { language_code: 'en' }, productCode: 'CU_CATHODE' };
  const data = {
    kind: 'movement', product: 'CU_CATHODE', title: 'Inventory movements',
    from: '2026-11-26', to: '2026-11-26',
    summary: { columns: [{ label: 'Summary item', key: 'name' }], rows: [{ name: 'Test total' }] },
    detail: { columns: [{ label: 'Detail item', key: 'name' }], rows: [{ name: 'Private detail row' }] }
  };
  const summary = new ExcelJS.Workbook();
  await summary.xlsx.load(await Reports.workbook(data, req, { summaryOnly: true }));
  assert.deepEqual(summary.worksheets.map(sheet => sheet.name), ['Summary']);
  assert.equal(summary.getWorksheet('Summary').getCell('B7').value, 'Test total');
  const full = new ExcelJS.Workbook();
  await full.xlsx.load(await Reports.workbook(data, req));
  assert.deepEqual(full.worksheets.map(sheet => sheet.name), ['Summary', 'Detail']);
});

test('report jobs enforce permissions and send once per recipient with durable private receipts', async t => {
  const stateDir = await isolated(t);
  const config = { ...sample(), stateDir, environment: 'test' };
  config.schedules[0].recipients = [...config.recipientAllowlist];
  const [schedule] = config.schedules;
  const now = new Date('2026-11-27T05:00:00Z');
  const period = Mail.duePeriod(schedule, now);
  const due = [{ schedule, period }];
  const rendered = [];
  const sent = [];
  const records = [];
  const overrides = {
    render: async (_c, user, selection, included) => {
      rendered.push([user.id, selection.kind, selection.product, included.from]);
      return { name: 'movement-CU_CATHODE-2026-11-26.xlsx', data: Buffer.from('synthetic test attachment') };
    },
    transport: async (_config, recipient, payload) => sent.push([recipient, payload.toString('ascii')]),
    report: record => records.push(record)
  };
  assert.equal(await Mail.dueJobs(config, due, fakePool(['report:read']), now, overrides), 1);
  assert.equal(records[0].code, 'REPORT_MAIL_ACTOR_FORBIDDEN');
  assert.equal(await Mail.dueJobs(config, due, fakePool(['report:read', 'inventory:export'], false), now, overrides), 1);
  assert.equal(records[1].code, 'REPORT_MAIL_ACTOR_UNAVAILABLE');
  assert.equal(sent.length, 0);
  const pool = fakePool(['report:read', 'inventory:export']);
  assert.equal(await Mail.dueJobs(config, due, pool, now, overrides), 0);
  assert.equal(await Mail.dueJobs(config, [{ schedule: { ...schedule, enabled: true }, period }], pool, now, overrides), 0);
  assert.equal(rendered.length, 1);
  assert.deepEqual(rendered[0], ['actor-id', 'movement', 'CU_CATHODE', '2026-11-26']);
  assert.deepEqual(sent.map(([address]) => address), config.recipientAllowlist);
  assert.match(sent[0][1], /To: reader@musonoi\.test\r\n/);
  assert.doesNotMatch(sent[0][1], /supervisor@musonoi\.test/);
  const subject = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(sent[0][1])[1];
  assert.equal(Buffer.from(subject, 'base64').toString('utf8'), '穆松尼 WMS 报表 2026-11-26');
  const receipts = await fs.readdir(stateDir);
  assert.equal(receipts.length, 2);
  for (const name of receipts) {
    const value = await fs.readFile(path.join(stateDir, name), 'utf8');
    assert.doesNotMatch(value, /@musonoi\.test|synthetic test attachment/);
    assert.deepEqual(value.trim().split('\n').map(line => JSON.parse(line).status), ['STARTED', 'ACCEPTED']);
  }
  assert.equal(records.filter(row => row.status === 'ALREADY_ACCEPTED').length, 2);
});

test('an ambiguous or concurrently claimed delivery is never automatically retried', async t => {
  const config = { ...sample(), stateDir: await isolated(t), environment: 'test' };
  const [schedule] = config.schedules;
  const [recipient] = schedule.recipients;
  const period = Mail.duePeriod(schedule, new Date('2026-11-27T05:00:00Z'));
  const { promise: ready, resolve: claimWasWritten } = Promise.withResolvers();
  const { promise: failTransfer, reject: abortTransfer } = Promise.withResolvers();
  const first = Mail.deliverOnce(config, schedule, period, recipient, async () => {
    claimWasWritten();
    return failTransfer;
  });
  await ready;
  await assert.rejects(Mail.deliverOnce(config, schedule, period, recipient, () => assert.fail('duplicate delivery')),
    { code: 'REPORT_MAIL_DELIVERY_REVIEW_REQUIRED' });
  const failed = assert.rejects(first, /synthetic transport disconnect/);
  abortTransfer(Error('synthetic transport disconnect'));
  await failed;
  await assert.rejects(Mail.deliverOnce(config, schedule, period, recipient, () => assert.fail('duplicate delivery')),
    { code: 'REPORT_MAIL_DELIVERY_REVIEW_REQUIRED' });
});

async function smtpListener(t, mode, { requireAuth = false, advertiseAuth = true } = {}) {
  const credentials = require('./fixtures/report-mail-loopback-tls.cjs');
  const secureContext = tls.createSecureContext({ ...credentials, minVersion: 'TLSv1.2' });
  const commands = [], received = [], sockets = new Set();
  const serve = (socket, encrypted, greet) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    let buffer = '', data = null, authenticated = false, awaitingAuth = false;
    const send = line => socket.write(line + '\r\n');
    if (greet) send('220 loopback.test ESMTP');
    const collect = chunk => {
      buffer += chunk.toString('ascii');
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data && line === '.') { received.push(data.join('\r\n')); data = null; send('250 stored'); }
        else if (data) data.push(line);
        else if (awaitingAuth) {
          awaitingAuth = false; authenticated = true; send('235 authenticated');
        } else {
          commands.push({ line, encrypted });
          if (/^EHLO /i.test(line)) {
            send('250-loopback.test');
            if (encrypted && advertiseAuth) send('250 AUTH PLAIN');
            else send(!encrypted && mode === 'starttls' ? '250 STARTTLS' : '250 SIZE 1000000');
          } else if (line === 'STARTTLS' && !encrypted && mode === 'starttls') {
            send('220 start TLS');
            socket.removeListener('data', collect);
            serve(new tls.TLSSocket(socket, { isServer: true, secureContext }), true, false);
            return;
          } else if (/^AUTH PLAIN/i.test(line) && encrypted) {
            if (line.split(' ').length === 2) { awaitingAuth = true; send('334'); }
            else { authenticated = true; send('235 authenticated'); }
          } else if (!encrypted || (requireAuth && !authenticated)) send('530 TLS and required authorization first');
          else if (line === 'DATA') { data = []; send('354 send data'); }
          else if (line === 'QUIT') socket.end('221 bye\r\n');
          else send('250 ok');
        }
      }
    };
    socket.on('data', collect);
  };
  const server = mode === 'implicit'
    ? tls.createServer({ ...credentials, minVersion: 'TLSv1.2' }, socket => serve(socket, true, true))
    : net.createServer(socket => serve(socket, false, true));
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const url = (mode === 'implicit' ? 'smtps' : 'smtp') + '://127.0.0.1:' + server.address().port;
  return { url, commands, received, ca: credentials.ca };
}

async function productionJob(t, smtp, { hostMode, savedMode, auth, ca = true, netrc } = {}) {
  const stateDir = await isolated(t);
  const state = { version: savedMode ? 4 : 0, mode: savedMode ?? 'auth' };
  const env = {
    APP_ENV: 'production', WMS_REPORT_MAIL_STATE_DIR: stateDir,
    WMS_REPORT_MAIL_CONFIG_FILE: path.join(stateDir, 'config.json'),
    WMS_REPORT_MAIL_NETRC_FILE: path.join(stateDir, 'smtp.netrc')
  };
  const sender = 'pwms.reports@musonoi.com';
  const host = { ...sample(), smtp: { url: smtp.url, from: sender, ...(hostMode ? { mode: hostMode } : {}) } };
  await fs.writeFile(env.WMS_REPORT_MAIL_CONFIG_FILE, JSON.stringify(host));
  if (ca) {
    env.WMS_REPORT_MAIL_CA_FILE = path.join(stateDir, 'ca.pem');
    await fs.writeFile(env.WMS_REPORT_MAIL_CA_FILE, smtp.ca);
  }
  if (netrc) await fs.writeFile(env.WMS_REPORT_MAIL_NETRC_FILE, netrc, { mode: 0o600 });
  const config = await Mail.settings(env);
  const pool = fakePool(['report:read', 'inventory:export']);
  const c = await pool.connect();
  const fallback = c.query;
  c.query = async (sql, args) => {
    if (sql.includes('FROM system_info')) return { rows: [{ environment: 'production' }] };
    if (sql.includes('FROM report_mail_settings')) return { rows: [{ version: 0 }] };
    if (sql.includes('FROM report_mail_transport')) {
      if (sql.includes('login_name')) {
        assert.ok(auth, 'a relay job must not query saved credentials');
        assert.equal(args[0], state.version);
        return { rows: [auth] };
      }
      return { rows: [{ ...state, url: smtp.url, from: sender }] };
    }
    return fallback(sql, args);
  };
  const records = [];
  return { records, run: () => Mail.runConfigured(config, pool, new Date('2026-11-27T05:00:00Z'), {
    keyEnvironment: { WMS_REPORT_MAIL_KEY_FILE: auth?.keyFile },
    render: async () => ({ name: 'synthetic.xlsx', data: Buffer.from('synthetic report') }),
    report: entry => records.push(entry)
  }) };
}

const windowsSmtpFixtureSkip = process.platform === 'win32' &&
  /Schannel/i.test(spawnSync('curl.exe', ['-V'], { encoding: 'utf8', windowsHide: true }).stdout ?? '')
  ? 'Loopback CA has no revocation service. Use a curl build with OpenSSL or LibreSSL on PATH.' : false;

for (const mode of ['starttls', 'implicit']) {
  test('production scheduled IP relay delivers over ' + mode + ' without SMTP AUTH', { skip: windowsSmtpFixtureSkip }, async t => {
    const smtp = await smtpListener(t, mode);
    const job = await productionJob(t, smtp, mode === 'starttls' ? { hostMode: 'ip_relay' } : {
      hostMode: 'auth', savedMode: 'ip_relay', netrc: 'machine 127.0.0.1 login stale password stale\n'
    });
    assert.equal(await job.run(), 0);
    assert.equal(await job.run(), 0);
    assert.deepEqual(job.records.map(row => row.status), ['ACCEPTED', 'ALREADY_ACCEPTED']);
    assert.equal(smtp.received.length, 1);
    assert.match(smtp.received[0], /^From: pwms\.reports@musonoi\.com\r?$/m);
    assert.doesNotMatch(smtp.received[0], /^Reply-To:/mi);
    assert.doesNotMatch(smtp.received[0], /Return-Path:/i);
    assert.ok(smtp.commands.some(command => command.encrypted && /^MAIL FROM:<pwms\.reports@musonoi\.com>/i.test(command.line)));
    assert.equal(smtp.commands.some(command => /^STARTTLS$/i.test(command.line)), mode === 'starttls');
    assert.ok(smtp.commands.every(command => !/^AUTH\b/i.test(command.line)));
  });
}

test('production IP relay never sends on missing STARTTLS or an untrusted certificate', async t => {
  const plain = await smtpListener(t, 'plain');
  const untrusted = await smtpListener(t, 'starttls');
  for (const smtp of [plain, untrusted]) {
    const job = await productionJob(t, smtp, { hostMode: 'ip_relay', ca: false });
    assert.equal(await job.run(), 1);
    assert.equal(job.records[0].code, 'REPORT_MAIL_SMTP_FAILED');
    assert.equal(await job.run(), 1);
    assert.equal(job.records[1].code, 'REPORT_MAIL_DELIVERY_REVIEW_REQUIRED');
    assert.equal(smtp.received.length, 0);
    assert.ok(smtp.commands.every(command => !/^(AUTH|MAIL FROM|RCPT TO|DATA)\b/i.test(command.line)));
  }
});

test('production scheduled SMTP authentication requires credentials and supports netrc and saved credentials',
 { skip: windowsSmtpFixtureSkip }, async t => {
  const smtp = await smtpListener(t, 'implicit', { requireAuth: true });
  const empty = await productionJob(t, smtp);
  await assert.rejects(empty.run(), { code: 'REPORT_MAIL_AUTH_CREDENTIALS_REQUIRED' });
  const wrongHost = await productionJob(t, smtp, { netrc: 'machine wrong.test login synthetic password synthetic\n' });
  await assert.rejects(wrongHost.run(), { code: 'REPORT_MAIL_AUTH_CREDENTIALS_REQUIRED' });
  assert.equal(smtp.commands.length, 0);
  const legacy = await productionJob(t, smtp, { netrc: 'machine 127.0.0.1 login synthetic password synthetic\n' });
  assert.equal(await legacy.run(), 0);
  const key = Buffer.alloc(32, 10), dir = await isolated(t);
  const keyFile = path.join(dir, 'mail.key');
  await fs.writeFile(keyFile, key.toString('hex'), { mode: 0o600 });
  const saved = { url: smtp.url, from: 'pwms.reports@musonoi.com', username: 'synthetic-saved' };
  const auth = { keyFile, username: saved.username, sealedPassword: Transport.seal('synthetic-password', saved, key) };
  const stored = await productionJob(t, smtp, { hostMode: 'ip_relay', savedMode: 'auth', auth });
  assert.equal(await stored.run(), 0);
  assert.equal(smtp.received.length, 2);
  assert.equal(smtp.commands.filter(command => command.encrypted && /^AUTH PLAIN/i.test(command.line)).length, 2);
});

test('production SMTP authentication stops if the relay would accept mail without AUTH',
 { skip: windowsSmtpFixtureSkip }, async t => {
  const smtp = await smtpListener(t, 'implicit', { advertiseAuth: false });
  const job = await productionJob(t, smtp, { netrc: 'machine 127.0.0.1 login synthetic password synthetic\n' });
  assert.equal(await job.run(), 1);
  assert.equal(job.records[0].code, 'REPORT_MAIL_SMTP_AUTH_NOT_NEGOTIATED');
  assert.equal(smtp.received.length, 0);
});
