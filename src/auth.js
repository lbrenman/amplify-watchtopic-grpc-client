'use strict';

/**
 * auth.js
 * Obtains a Bearer token from AxwayID using the client_credentials grant.
 * Returns both the access token AND an expiry timestamp so the caller
 * can schedule proactive token refresh on the gRPC stream.
 */

const https = require('https');
const querystring = require('querystring');

/**
 * Fetch a token from AxwayID using client_credentials grant.
 *
 * Required env vars:
 *   AXWAY_CLIENT_ID     - Service account clientId (e.g. DOSA_xxxx)
 *   AXWAY_CLIENT_SECRET - Service account clientSecret
 *   AXWAY_TOKEN_URL     - (optional) override token endpoint
 *
 * @returns {Promise<{ token: string, expiry: number }>}
 *   token  — raw JWT string (no "Bearer " prefix)
 *   expiry — absolute Unix ms timestamp when the token expires
 */
async function getToken() {
  const clientId     = process.env.AXWAY_CLIENT_ID;
  const clientSecret = process.env.AXWAY_CLIENT_SECRET;
  const tokenUrl     = process.env.AXWAY_TOKEN_URL ||
    'https://login.axway.com/auth/realms/Broker/protocol/openid-connect/token';

  if (!clientId || !clientSecret) {
    throw new Error('Missing AXWAY_CLIENT_ID or AXWAY_CLIENT_SECRET environment variables');
  }

  const body = querystring.stringify({
    grant_type:    'client_credentials',
    client_id:     clientId,
    client_secret: clientSecret,
  });

  return new Promise((resolve, reject) => {
    const url = new URL(tokenUrl);
    const options = {
      hostname: url.hostname,
      path:     url.pathname + url.search,
      method:  'POST',
      headers: {
        'Content-Type':   'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (!parsed.access_token) {
            return reject(new Error(`Token response missing access_token: ${data}`));
          }
          // expires_in is seconds; convert to absolute ms timestamp
          const expiresIn = parsed.expires_in || 1800; // default 30 min
          const expiry    = Date.now() + expiresIn * 1000;
          resolve({ token: parsed.access_token, expiry });
        } catch (err) {
          reject(new Error(`Failed to parse token response: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

module.exports = { getToken };
