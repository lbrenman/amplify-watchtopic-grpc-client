'use strict';

/**
 * watchClient.js
 *
 * Amplify Central gRPC watch client.
 *
 * For each event:
 *  1. Receive the gRPC Event (with EventMeta containing sequenceID)
 *  2. Look up the full event from REST events API using sequenceID
 *     → this gives us the resource selfLink
 *  3. Fetch the full resource from GET /apis{selfLink}
 *  4. Display a rich summary of the resource
 *
 * For Credential resources this includes: name, title, state, application,
 * credential request definition, redirect URIs, clientId, status, and references.
 */

require('dotenv').config();

const path  = require('path');
const https = require('https');
const grpc  = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { getToken } = require('./auth');

// ─── Config ───────────────────────────────────────────────────────────────────
const CENTRAL_HOST          = process.env.CENTRAL_HOST       || 'apicentral.axway.com';
const CENTRAL_GRPC_PORT     = parseInt(process.env.CENTRAL_GRPC_PORT || '443', 10);
const CENTRAL_ORG_ID        = process.env.CENTRAL_ORG_ID;
const WATCH_TOPIC_SELF_LINK = process.env.WATCH_TOPIC_SELF_LINK;
const REFRESH_BUFFER_MS     = parseInt(process.env.TOKEN_REFRESH_BUFFER_MS || String(2 * 60 * 1000), 10);
const DEBUG                 = process.env.DEBUG === 'true' || process.env.DEBUG === '1';

// ─── Proto loader ─────────────────────────────────────────────────────────────
const PROTO_PATH  = path.join(__dirname, '../proto/watch.proto');
const includeDirs = [];
try { require.resolve('google-proto-files'); includeDirs.push(require.resolve('google-proto-files').replace(/index\.js$/, '')); } catch (_) {}

const WatchService = grpc.loadPackageDefinition(
  protoLoader.loadSync(PROTO_PATH, { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true, includeDirs })
).central.events.v1.watch;

// ─── Constants ────────────────────────────────────────────────────────────────
const EVENT_TYPES = { 0: 'CREATED', 1: 'UPDATED', 2: 'DELETED', 3: 'SUBRESOURCEUPDATED', 4: 'TRIGGERACTION' };
const EVENT_ICONS = { CREATED: '🟢', UPDATED: '🔵', DELETED: '🔴', SUBRESOURCEUPDATED: '🟡', TRIGGERACTION: '⚡' };
const STATE_ICONS = { active: '✅', inactive: '⛔', pending: '⏳', failed: '❌' };
const STATUS_ICONS = { Success: '✅', Warning: '⚠️', Error: '❌', Pending: '⏳' };

function debug(...args) { if (DEBUG) console.log('[DEBUG]', ...args); }

// ─── REST helper ──────────────────────────────────────────────────────────────
function restGet(urlPath, token) {
  return new Promise((resolve) => {
    const options = {
      hostname: CENTRAL_HOST,
      path:     urlPath,
      method:  'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept:        'application/json',
      },
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try { resolve({ ok: res.statusCode === 200, status: res.statusCode, data: JSON.parse(body) }); }
        catch (_) { resolve({ ok: false, status: res.statusCode, data: null }); }
      });
    });
    req.on('error', err => resolve({ ok: false, error: err.message, data: null }));
    req.end();
  });
}

// ─── Display helpers ──────────────────────────────────────────────────────────
function row(label, value) {
  if (value === undefined || value === null || value === '') return;
  console.log(`    ${label.padEnd(28)}: ${value}`);
}

function section(title) {
  console.log(`\n    ── ${title} ${'─'.repeat(Math.max(0, 40 - title.length))}`);
}

// ─── Rich resource display ────────────────────────────────────────────────────
function displayResource(resource, eventTypeName) {
  if (!resource) return;

  const meta  = resource.metadata || {};
  const scope = meta.scope        || {};
  const spec  = resource.spec     || {};
  const data  = resource.data     || {};
  const refs  = resource.references || {};

  // ── Identity ────────────────────────────────────────────────────────────────
  section('Resource');
  row('kind',        `${resource.group}/${resource.kind}`);
  row('name',        resource.name);
  row('title',       resource.title);
  row('selfLink',    meta.selfLink);
  row('id',          meta.id);

  // ── Scope (Environment / Application it belongs to) ─────────────────────────
  if (scope.kind) {
    section('Scope');
    row('kind',        scope.kind);
    row('name',        scope.name);
    row('title',       scope.title);
    row('selfLink',    scope.selfLink);
  }

  // ── Credential-specific: spec ────────────────────────────────────────────────
  if (resource.kind === 'Credential') {
    section('Spec');

    // State
    const stateName = (spec.state?.name || '').toLowerCase();
    const stateIcon = STATE_ICONS[stateName] || '•';
    if (stateName) row('state', `${stateIcon} ${stateName}${spec.state?.rotate ? ' (rotate pending)' : ''}`);

    row('credentialRequestDefinition', spec.credentialRequestDefinition);
    row('managedApplication',          spec.managedApplication);

    // OAuth-specific data inside spec.data
    const specData = spec.data || {};
    if (specData.tokenAuthMethod)      row('tokenAuthMethod',       specData.tokenAuthMethod);
    if (specData.redirectURIs?.length) {
      row('redirectURIs', '');
      specData.redirectURIs.forEach(u => console.log(`      ${u}`));
    }
    const grants = [];
    if (specData.useAuthzCodeGrant)         grants.push('authorization_code');
    if (specData.useClientCredentialsGrant) grants.push('client_credentials');
    if (specData.usePasswordGrant)          grants.push('password');
    if (grants.length) row('grantTypes', grants.join(', '));

    // ── Credential data (clientId, secrets) ──────────────────────────────────
    if (data.clientId || data.clientSecret) {
      section('Credential Data');
      row('clientId',     data.clientId);
      if (data.clientSecret) {
        // Show first 8 chars then redact — useful for confirmation, safe to log
        const preview = data.clientSecret.substring(0, 8);
        row('clientSecret', `${preview}... (${data.clientSecret.length} chars)`);
      }
    }

    // ── Cross-references ──────────────────────────────────────────────────────
    if (refs.credential || refs.application) {
      section('References');
      row('catalog credential', refs.credential);
      row('catalog application', refs.application);
    }

    // ── Resource references (hard/soft links to related resources) ───────────
    const hardRefs = (meta.references || []).filter(r => r.type === 'hard');
    if (hardRefs.length) {
      section('Linked Resources');
      hardRefs.forEach(r => {
        row(`${r.kind} (${r.group})`, r.selfLink);
      });
    }
  }

  // ── Status ───────────────────────────────────────────────────────────────────
  const status = resource.status || {};
  if (status.level) {
    section('Status');
    const statusIcon = STATUS_ICONS[status.level] || '•';
    row('level',   `${statusIcon} ${status.level}`);
    if (status.message) row('message', status.message);
    if (status.reasons?.length) {
      status.reasons.forEach(r => row(`  reason (${r.type})`, r.detail || r.description));
    }
  }

  // ── Audit ────────────────────────────────────────────────────────────────────
  if (meta.audit) {
    section('Audit');
    row('created', meta.audit.createTimestamp);
    row('modified', meta.audit.modifyTimestamp);
    row('modifiedBy', meta.audit.modifyUserId);
  }
}

// ─── Handle one gRPC event ────────────────────────────────────────────────────
async function handleEvent(event, token) {
  const typeName = EVENT_TYPES[event.type] || String(event.type);
  const icon     = EVENT_ICONS[typeName]   || '•';
  const meta     = event.metadata          || {};
  const sub      = meta.subresource        || '';

  // Filter noisy subresource updates — show only main events and status updates
  // unless DEBUG=true
  if (sub && sub !== 'status' && !DEBUG) return;

  console.log('\n' + '═'.repeat(64));
  console.log(`${icon}  ${typeName}${sub ? ' · ' + sub : ''}`);
  console.log(`${'─'.repeat(64)}`);
  row('correlationId', event.correlationId);
  row('sequenceID',    meta.sequenceID);

  // ── Step 1: fetch the REST event to get the resource selfLink ────────────────
  const topicName   = WATCH_TOPIC_SELF_LINK.split('/').pop();
  const eventsQuery = `/events/management/v1alpha1/watchtopics/${topicName}?query=sequenceID>=${meta.sequenceID}&sort=sequenceID`;

  debug(`Fetching REST event: ${eventsQuery}`);
  const eventsResult = await restGet(eventsQuery, token);

  if (!eventsResult.ok || !Array.isArray(eventsResult.data) || eventsResult.data.length === 0) {
    debug(`Events API returned: status=${eventsResult.status}`);
    return;
  }

  const restEvent = eventsResult.data.find(e => String(e.metadata?.sequenceID) === String(meta.sequenceID))
                 || eventsResult.data[0];

  if (!restEvent?.payload) { debug('No payload in REST event'); return; }

  const resourceSelfLink = restEvent.payload?.metadata?.selfLink;

  if (!resourceSelfLink) {
    // Payload is already the resource — display it directly
    displayResource(restEvent.payload, typeName);
    return;
  }

  row('selfLink', resourceSelfLink);

  // ── Step 2: fetch the full resource from GET /apis{selfLink} ─────────────────
  if (typeName === 'DELETED') {
    // Resource is gone — display what we know from the event payload
    displayResource(restEvent.payload, typeName);
    console.log('\n    (resource has been deleted)');
    return;
  }

  const resourcePath = `/apis${resourceSelfLink}`;
  debug(`Fetching resource: ${resourcePath}`);
  const resourceResult = await restGet(resourcePath, token);

  if (!resourceResult.ok) {
    debug(`Resource fetch failed: ${resourceResult.status}`);
    // Fall back to the payload we have from the events API
    displayResource(restEvent.payload, typeName);
    return;
  }

  displayResource(resourceResult.data, typeName);
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!CENTRAL_ORG_ID) {
    console.error('❌  CENTRAL_ORG_ID is required — find it at Platform > User > Organization > Org ID');
    process.exit(1);
  }
  if (!WATCH_TOPIC_SELF_LINK) {
    console.error('❌  WATCH_TOPIC_SELF_LINK is required');
    process.exit(1);
  }

  console.log('🔐  Fetching auth token...');
  let token, tokenExpiry;
  try {
    ({ token, expiry: tokenExpiry } = await getToken());
    console.log(`✅  Token obtained (expires ${new Date(tokenExpiry).toISOString()})\n`);
  } catch (err) { console.error('❌  Auth failed:', err.message); process.exit(1); }

  const channelCreds = grpc.credentials.createSsl();
  const callCreds    = grpc.credentials.createFromMetadataGenerator((_params, cb) => {
    const md = new grpc.Metadata();
    md.add('authorization', `Bearer ${token}`);
    md.add('x-axway-tenant-id', CENTRAL_ORG_ID);
    cb(null, md);
  });
  const credentials = grpc.credentials.combineChannelCredentials(channelCreds, callCreds);

  const target = `${CENTRAL_HOST}:${CENTRAL_GRPC_PORT}`;
  console.log(`🔗  Target      : ${target}`);
  console.log(`🏢  Org ID      : ${CENTRAL_ORG_ID}`);
  console.log(`📋  Watch Topic : ${WATCH_TOPIC_SELF_LINK}`);

  const client = new WatchService(target, credentials, {
    'grpc.keepalive_time_ms':               30000,
    'grpc.keepalive_timeout_ms':            10000,
    'grpc.keepalive_permit_without_calls':  1,
    'grpc.http2.min_time_between_pings_ms': 30000,
  });

  const stream = client.subscribe();
  let refreshTimer;

  stream.on('data', (event) => { handleEvent(event, token).catch(console.error); });

  stream.on('error', (err) => {
    const name = Object.keys(grpc.status).find(k => grpc.status[k] === err.code) || err.code;
    console.error(`\n❌  Stream error [${name}]: ${err.message}`);
    clearTimeout(refreshTimer);
  });

  stream.on('end', () => { console.log('\nℹ️   Stream ended by server.'); clearTimeout(refreshTimer); });

  stream.write({ selfLink: WATCH_TOPIC_SELF_LINK, token: `Bearer ${token}` });

  console.log('\n📤  Subscription sent.');
  console.log('👂  Listening for events... (Ctrl+C to exit)\n');

  function scheduleRefresh(expiry) {
    const delay = Math.max(expiry - Date.now() - REFRESH_BUFFER_MS, 30_000);
    refreshTimer = setTimeout(async () => {
      try {
        const result = await getToken();
        token       = result.token;
        tokenExpiry = result.expiry;
        console.log(`\n🔄  Token refreshed (expires ${new Date(tokenExpiry).toISOString()})`);
        stream.write({ selfLink: WATCH_TOPIC_SELF_LINK, token: `Bearer ${token}`, requestType: 'TOKEN_REFRESH' });
        scheduleRefresh(tokenExpiry);
      } catch (err) { console.error('❌  Token refresh failed:', err.message); }
    }, delay);
  }
  scheduleRefresh(tokenExpiry);

  const shutdown = () => {
    console.log('\n🛑  Shutting down...');
    clearTimeout(refreshTimer);
    try { stream.end(); } catch (_) {}
    try { client.close(); } catch (_) {}
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
