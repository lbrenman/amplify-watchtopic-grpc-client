# Amplify Engage Watch Topic — Node.js gRPC Client

A example Node.js gRPC Service that connects to the [**Amplify Engage gRPC watch topics**](https://docs.axway.com/bundle/amplify-central/page/docs/integrate_with_central/integrate-with-watchtopics/index.html) and
streams real-time resource lifecycle events (CREATED / UPDATED / DELETED /
SUBRESOURCEUPDATED) from a Watch Topic.

---

## Quick Start

```bash
npm install
cp .env.example .env
# edit .env with your credentials and watch topic self link

npm run diagnose   # ← run this first to verify everything is wired up correctly
npm start          # ← then run the live event stream
```

---

## Prerequisites

- **Node.js 18+**
- An **Amplify Service Account** with Engage Admin rights (clientId + secret)
  Create at: `Amplify Engage > Access > Service Accounts`
- A **Watch Topic** already created in Amplify Engage  
  Verify it exists and has events via:  
  `GET https://apicentral.axway.com/events/management/v1alpha1/watchtopics/{name}`

---

## Configuration (`.env`)

| Variable | Description | Default |
|---|---|---|
| `AXWAY_CLIENT_ID` | Service account clientId | required |
| `AXWAY_CLIENT_SECRET` | Service account secret | required |
| `AXWAY_TOKEN_URL` | AxwayID token endpoint | `https://login.axway.com/auth/realms/Broker/protocol/openid-connect/token` |
| `CENTRAL_HOST` | Amplify Platform hostname | `apicentral.axway.com` |
| `CENTRAL_ORG_ID` | Amplify Platform Org Id | `apicentral.axway.com` |
| `CENTRAL_GRPC_PORT` | gRPC port | `443` |
| `WATCH_TOPIC_SELF_LINK` | Self link of Watch Topic | required |
| `TOKEN_REFRESH_BUFFER_MS` | ms before expiry to refresh token | `120000` (2 min) |
| `DEBUG` | `true` to dump raw event payloads | `false` |

### Finding your Watch Topic self link

Via REST (using a token from your service account):
```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  https://apicentral.axway.com/management/v1alpha1/watchtopics \
  | jq '.[].metadata.selfLink'
```

---

## How it works

### Protocol (from `agent-sdk/proto/watch.proto`)

```
service watch {
  rpc subscribe(stream Request) returns (stream Event) {}
}
```

This is a **bidirectional streaming** RPC:

1. The client opens the stream and sends an initial `Request` with:
   - `selfLink` — the Watch Topic self link
   - `token` — the raw JWT (this is how the server authenticates — it must be in the message body)
2. The server streams back `Event` messages for every matching resource change
3. Before the JWT expires, the client sends another `Request` with `requestType=TOKEN_REFRESH` and a fresh token to keep the stream alive

### Auth — two layers

The JWT token is sent **both** as a gRPC `Authorization` metadata header (channel-level) and inside the `Request.token` field (message-level). The server requires the message-level token to bind the subscription.

### Token refresh

Axway tokens expire (typically 1800s / 30 minutes). The client automatically
fetches a new token and sends a `TOKEN_REFRESH` request 2 minutes before expiry.

---

## Project structure

```
amplify-watch-grpc-client/
├── proto/
│   └── watch.proto       ← gRPC service definition (from agent-sdk, google/* inlined)
├── src/
│   ├── auth.js           ← AxwayID client_credentials token fetcher
│   ├── watchClient.js    ← main streaming client
│   └── diagnose.js       ← diagnostic script (run first when troubleshooting)
├── .env.example
├── package.json
└── README.md
```

---

## Diagnostic script

`npm run diagnose` checks each layer independently:

1. **Auth** — fetches a token from AxwayID
2. **REST events API** — verifies the Watch Topic exists and shows recent events
3. **Proto loader** — ensures `watch.proto` parses without errors
4. **gRPC subscribe** — opens the stream, sends a subscribe request, waits 10s for an event

If check 4 times out (no event in 10s) but doesn't error — the stream is working.
Just trigger an action in Amplify Engage that matches your Watch Topic filter.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `UNAUTHENTICATED` | Bad/expired token | Check `AXWAY_CLIENT_ID` / `AXWAY_CLIENT_SECRET` |
| `NOT_FOUND` | Wrong self link | Verify `WATCH_TOPIC_SELF_LINK` via REST |
| `PERMISSION_DENIED` | SA lacks access | Grant the service account access to the Watch Topic |
| Stream open, no events | Nothing triggered | Create/update a resource matching the Watch Topic filter |
| Proto load error | Missing well-known types | `npm install google-proto-files` |
| `UNAVAILABLE` | Network/firewall | Ensure outbound TCP 443 to `apicentral.axway.com` |

### Enable debug logging

```bash
DEBUG=true npm start
# or
npm run debug
```

### Enable gRPC-level tracing (very verbose)

```bash
GRPC_TRACE=all GRPC_VERBOSITY=DEBUG node src/watchClient.js
```

---

## EU region

For EU-hosted Amplify Engage, set:
```
CENTRAL_HOST=central.eu-fr.axway.com
AXWAY_TOKEN_URL=https://login-eu.axway.com/auth/realms/Broker/protocol/openid-connect/token
```

---

## References

- [Amplify Engage — Watch Topics](https://docs.axway.com/bundle/amplify-central/page/docs/integrate_with_central/integrate-with-watchtopics/index.html)
- [Axway agent-sdk proto](https://github.com/Axway/agent-sdk/blob/main/proto/watch.proto)
- [@grpc/grpc-js](https://www.npmjs.com/package/@grpc/grpc-js)


---

## Example

* A sample `custom-credentials-watch-topic-definition.yml` file is included for Credential Requests watch topic. Install it using `axway central apply -f {filename.yaml}`
* Requesting a credential for an Engage Product resource wil trigger the watch topic

  ![image](images/marketplace_credential_request.png)

* Here is what you will expect to see in the console log for Credential Requested and Created

  ```bash
  ════════════════════════════════════════════════════════════════
  🟢  CREATED
  ────────────────────────────────────────────────────────────────
      correlationId               : c43f915c-779c-4cad-80cf-83f7f0cc367e
      sequenceID                  : 129962783

  ════════════════════════════════════════════════════════════════
  🟡  SUBRESOURCEUPDATED · status
  ────────────────────────────────────────────────────────────────
      correlationId               : c43f915c-779c-4cad-80cf-83f7f0cc367e
      sequenceID                  : 129962786
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1

      ── Status ──────────────────────────────────
      level                       : ⏳ Pending
        reason (Pending)          : Updates requested

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:04:39.431+0000
      modifiedBy                  : 281768f2-16cc-4776-a14d-02d094fcd492

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg

      ── Status ──────────────────────────────────
      level                       : ⏳ Pending
        reason (Pending)          : Updates requested

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:04:39.431+0000
      modifiedBy                  : 281768f2-16cc-4776-a14d-02d094fcd492

  ════════════════════════════════════════════════════════════════
  🟡  SUBRESOURCEUPDATED · status
  ────────────────────────────────────────────────────────────────
      correlationId               : 2ecee02b-96fd-40cc-9943-b8b03133296f
      sequenceID                  : 129962792

  ════════════════════════════════════════════════════════════════
  🔵  UPDATED
  ────────────────────────────────────────────────────────────────
      correlationId               : 2ecee02b-96fd-40cc-9943-b8b03133296f
      sequenceID                  : 129962795
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── Credential Data ─────────────────────────
      clientId                    : 8afbcfd7-a227-4374-9c44-6c9c163cfff9
      clientSecret                : F8q9EIeo... (684 chars)

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg

      ── Status ──────────────────────────────────
      level                       : ✅ Success

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:04:42.566+0000
      modifiedBy                  : service-account-50fe1721-913b-4dc4-ae9a-01e3bf4c31d2

  ════════════════════════════════════════════════════════════════
  🟡  SUBRESOURCEUPDATED · status
  ────────────────────────────────────────────────────────────────
      correlationId               : 276ac36d-8d7e-4b4f-9a23-458fc32c5953
      sequenceID                  : 129962801
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── Credential Data ─────────────────────────
      clientId                    : 8afbcfd7-a227-4374-9c44-6c9c163cfff9
      clientSecret                : F8q9EIeo... (684 chars)

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1

      ── Status ──────────────────────────────────
      level                       : ✅ Success

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:04:42.566+0000
      modifiedBy                  : service-account-50fe1721-913b-4dc4-ae9a-01e3bf4c31d2

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── Credential Data ─────────────────────────
      clientId                    : 8afbcfd7-a227-4374-9c44-6c9c163cfff9
      clientSecret                : F8q9EIeo... (684 chars)

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg

      ── Status ──────────────────────────────────
      level                       : ✅ Success

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:04:42.566+0000
      modifiedBy                  : service-account-50fe1721-913b-4dc4-ae9a-01e3bf4c31d2
  ```

* Here is what you will expect to see in the console log for Credential Deleted

  ```bash
  ════════════════════════════════════════════════════════════════
  🔵  UPDATED
  ────────────────────────────────────────────────────────────────
      correlationId               : 67094f32-9e24-4367-a484-b5be3f4bb1ed
      sequenceID                  : 129962932
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      title                       : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      title                       : Shared Data Plane (DESIGN)
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
      state                       : ✅ active
      credentialRequestDefinition : oauth2crd-phasetwo-keycloak-lbg
      managedApplication          : lb-aichat-app1
      tokenAuthMethod             : client_secret_basic
      grantTypes                  : client_credentials

      ── Credential Data ─────────────────────────
      clientId                    : 8afbcfd7-a227-4374-9c44-6c9c163cfff9
      clientSecret                : F8q9EIeo... (684 chars)

      ── References ──────────────────────────────
      catalog credential          : catalog/lb-aichat-app1/abc4a0c7bd274e098c3d9be180306399
      catalog application         : catalog/lb-aichat-app1

      ── Linked Resources ────────────────────────
      Credential (catalog)        : /catalog/v1alpha1/applications/lb-aichat-app1/credentials/abc4a0c7bd274e098c3d9be180306399
      ManagedApplication (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/managedapplications/lb-aichat-app1
      CredentialRequestDefinition (management): /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentialrequestdefinitions/oauth2crd-phasetwo-keycloak-lbg

      ── Status ──────────────────────────────────
      level                       : ✅ Success

      ── Audit ───────────────────────────────────
      created                     : 2026-04-02T19:04:39.391+0000
      modified                    : 2026-04-02T19:07:44.849+0000
      modifiedBy                  : 281768f2-16cc-4776-a14d-02d094fcd492

  ════════════════════════════════════════════════════════════════
  🟡  SUBRESOURCEUPDATED · status
  ────────────────────────────────────────────────────────────────
      correlationId               : 2d4f781f-1c30-4424-b8ba-6546f84f3c06
      sequenceID                  : 129962937
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential

      ── Resource ────────────────────────────────
      kind                        : management/Credential
      name                        : my-credential
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8/credentials/my-credential
      id                          : c0ef6f31d6904f848813313b8544da05

      ── Scope ───────────────────────────────────
      kind                        : Environment
      name                        : cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8
      selfLink                    : /management/v1alpha1/environments/cx52.design.306e2d57-b8ac-4ef9-b6ac-b6e06b8a07b8

      ── Spec ────────────────────────────────────
  ```