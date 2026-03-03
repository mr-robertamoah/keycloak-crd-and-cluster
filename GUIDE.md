# Keycloak on Kubernetes — Operator, CRDs, Clustering & Load Testing
### Official Keycloak Operator · kind · Vue 3 · FastAPI · k6 Load Testing · Prometheus + Grafana

---

## Table of Contents

1. [Core Concepts](#1-core-concepts)
   - 1.1 [What is a Kubernetes Operator?](#11-what-is-a-kubernetes-operator)
   - 1.2 [What are CRDs?](#12-what-are-crds)
   - 1.3 [The Official Keycloak Operator CRDs](#13-the-official-keycloak-operator-crds)
   - 1.4 [How Keycloak Clustering Works](#14-how-keycloak-clustering-works)
2. [What We Are Building](#2-what-we-are-building)
3. [Prerequisites](#3-prerequisites)
4. [Project Structure](#4-project-structure)
5. [kind Cluster Setup](#5-kind-cluster-setup)
6. [Application Code](#6-application-code)
   - 6.1 [Notes Service (FastAPI)](#61-notes-service-fastapi)
   - 6.2 [Frontend (Vue 3)](#62-frontend-vue-3)
7. [Building and Loading Images into kind](#7-building-and-loading-images-into-kind)
8. [Installing the Keycloak Operator](#8-installing-the-keycloak-operator)
9. [Keycloak CRD Manifests Explained](#9-keycloak-crd-manifests-explained)
   - 9.1 [Namespace and Secrets](#91-namespace-and-secrets)
   - 9.2 [PostgreSQL for Keycloak](#92-postgresql-for-keycloak)
   - 9.3 [The Keycloak CR — Single Instance](#93-the-keycloak-cr--single-instance)
   - 9.4 [KeycloakRealmImport CR](#94-keycloakrealmimport-cr)
   - 9.5 [The Keycloak CR — Clustered](#95-the-keycloak-cr--clustered)
10. [Application Database and Kubernetes Manifests](#10-application-database-and-kubernetes-manifests)
11. [Ingress and Networking](#11-ingress-and-networking)
12. [Deploying Everything — Step by Step](#12-deploying-everything--step-by-step)
13. [Proving Cluster Data Sharing](#13-proving-cluster-data-sharing)
14. [Load Testing with k6 + Prometheus + Grafana](#14-load-testing-with-k6--prometheus--grafana)
    - 14.1 [Installing Prometheus and Grafana](#141-installing-prometheus-and-grafana)
    - 14.2 [k6 Load Test Script](#142-k6-load-test-script)
    - 14.3 [Running the Single-Instance Test](#143-running-the-single-instance-test)
    - 14.4 [Scaling to Cluster and Re-running](#144-scaling-to-cluster-and-re-running)
    - 14.5 [Reading the Results](#145-reading-the-results)
15. [Teardown](#15-teardown)
16. [Troubleshooting](#16-troubleshooting)

---

## 1. Core Concepts

### 1.1 What is a Kubernetes Operator?

Kubernetes knows how to manage built-in resources: Pods, Deployments, Services, ConfigMaps. But it knows nothing about domain-specific software like Keycloak, PostgreSQL, or Redis. An **Operator** extends Kubernetes to understand and manage a specific piece of software.

An Operator is made of two parts:

```
┌─────────────────────────────────────────────────────────┐
│  1. Custom Resource Definitions (CRDs)                   │
│     — New resource types that teach Kubernetes about     │
│       your software (e.g. "Keycloak", "KeycloakRealm")   │
│                                                          │
│  2. Controller (the Operator binary itself)              │
│     — A Pod that watches your custom resources and       │
│       reconciles the cluster state to match what you     │
│       declared. It does what you would do manually.      │
└─────────────────────────────────────────────────────────┘
```

Without an Operator, to deploy Keycloak you would manually write Deployments, Services, ConfigMaps, manage startup order, handle rolling updates, etc. With the Operator you just write:

```yaml
apiVersion: k8s.keycloak.org/v2alpha1
kind: Keycloak
metadata:
  name: my-keycloak
spec:
  instances: 3
```

...and the Operator controller figures out everything else.

**The Operator pattern — reconciliation loop:**

```
You apply YAML  →  Operator sees desired state
                →  Compares with actual state
                →  Takes actions to close the gap
                →  Watches for drift and corrects it forever
```

This is called a **reconciliation loop** and it is the core of how all Kubernetes controllers work.

---

### 1.2 What are CRDs?

A **Custom Resource Definition (CRD)** is a schema registered with Kubernetes that says "this cluster now understands a new resource type called X with these fields."

Once a CRD is installed, you can create instances of it (called **Custom Resources** or CRs) just like you create Pods or Deployments. The Operator controller watches for these CRs and acts on them.

```
CRD = the class definition  (installed once, by the Operator)
CR  = an instance of that class  (created by you, per deployment)
```

You can inspect CRDs like any Kubernetes resource:

```bash
kubectl get crds
kubectl describe crd keycloaks.k8s.keycloak.org
```

---

### 1.3 The Official Keycloak Operator CRDs

The official Keycloak Operator (from the Keycloak project itself) provides two CRDs:

#### `Keycloak` (keycloaks.k8s.keycloak.org)

Manages a Keycloak server deployment. Key fields:

```yaml
apiVersion: k8s.keycloak.org/v2alpha1
kind: Keycloak
spec:
  instances: 1          # number of Keycloak pods (1 = single, >1 = clustered)
  db:                   # database connection settings
    vendor: postgres
    host: postgres-svc
    database: keycloak
    usernameSecret: ...
    passwordSecret: ...
  http:
    httpEnabled: true   # enable plain HTTP (for dev/kind)
  ingress:
    enabled: false      # disable operator-managed ingress
  hostname:
    adminUrl: http://keycloak.example.com
  proxy:
    headers: xforwarded
  additionalOptions:    # raw Keycloak config key=value pairs
    - name: hostname-url
      value: "http://keycloak.example.com"
    - name: log-level
      value: INFO
```

When you apply this, the Operator creates: a `StatefulSet`, a `Service`, a `Secret` for the admin credentials, and manages TLS certificates.

#### `KeycloakRealmImport` (keycloakrealmimports.k8s.keycloak.org)

Imports a realm configuration (clients, roles, users, identity providers) into a running Keycloak. This replaces clicking around the admin console — your entire realm config is code.

```yaml
apiVersion: k8s.keycloak.org/v2alpha1
kind: KeycloakRealmImport
metadata:
  name: my-realm-import
spec:
  keycloakCRName: my-keycloak   # which Keycloak instance to import into
  realm:
    realm: my-app
    enabled: true
    clients:
      - clientId: my-frontend
        ...
    roles: ...
    users: ...                  # seed users for testing
```

The Operator runs the import as a Kubernetes `Job`. You can watch its status:

```bash
kubectl get keycloakrealmimport -n keycloak
kubectl describe keycloakrealmimport my-realm-import -n keycloak
```

---

### 1.4 How Keycloak Clustering Works

When you run multiple Keycloak instances, they form a cluster. Understanding how this works is the whole point of this guide.

**The challenge:** Keycloak stores session data, caches, and realm config in memory. If Instance A handles a login and stores the session, then the next request goes to Instance B — Instance B knows nothing about that session. The user gets logged out. This is the problem clustering solves.

**The solution: Infinispan (JGroups)**

Keycloak uses **Infinispan** as a distributed cache. Instances discover each other and replicate their in-memory state using the **JGroups** protocol for cluster member discovery.

```
┌─────────────────────────────────────────────────────────────────┐
│                    Keycloak Cluster                              │
│                                                                  │
│   Pod 1 (keycloak-0)          Pod 2 (keycloak-1)                │
│   ┌─────────────────┐         ┌─────────────────┐               │
│   │  Infinispan     │◄───────►│  Infinispan     │               │
│   │  (sessions,     │  JGroups│  (sessions,     │               │
│   │   caches)       │  gossip │   caches)       │               │
│   └────────┬────────┘         └────────┬────────┘               │
│            │                           │                         │
│            └───────────┬───────────────┘                         │
│                        │                                         │
│                  ┌─────▼─────┐                                   │
│                  │ PostgreSQL │  (shared persistent store)        │
│                  └───────────┘                                   │
└─────────────────────────────────────────────────────────────────┘
```

**How instances find each other in Kubernetes:**

Keycloak uses `KUBE_PING` — it queries the Kubernetes API to find other Pods in the same StatefulSet. This is why the Operator needs `RBAC` permissions to list Pods.

```
keycloak-0 starts → queries k8s API → finds keycloak-1 → JGroups handshake → cluster formed
```

**What is shared:**
- User sessions (login tokens)
- Authentication state
- Realm config caches (read from DB, cached in memory)

**What is NOT shared (lives in the DB):**
- Persistent data: users, realm definitions, clients, roles
- This is why we can prove "user added to instance A is visible from instance B" — they both read from the same PostgreSQL

---

## 2. What We Are Building

A simple **Notes application** with:

- **Vue 3 frontend** — create and read notes
- **FastAPI Notes Service** — REST API, JWT-protected
- **PostgreSQL** — one instance for the app, one for Keycloak
- **Keycloak** — deployed via the official Operator CRDs

The experiment:

```
Phase 1: Deploy Keycloak with instances: 1  (single pod)
         → Run k6 load test → record metrics

Phase 2: Scale to instances: 3  (cluster)
         → Run same k6 load test → compare metrics

Phase 3: Prove data sharing
         → Add user via instance keycloak-0
         → Log in via instance keycloak-1
         → Confirm they share session/user state
```

---

## 3. Prerequisites

```bash
# Required tools — verify each:
docker --version         # >= 24
kind --version           # >= 0.22
kubectl version --client # >= 1.29
helm version             # >= 3.14  (for Prometheus/Grafana)
k6 --version             # >= 0.50  (load testing)

# Install k6 if missing:
# macOS:  brew install k6
# Linux:  sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg \
#           --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
#         echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
#           | sudo tee /etc/apt/sources.list.d/k6.list
#         sudo apt-get update && sudo apt-get install k6

# Install helm if missing:
# macOS:  brew install helm
# Linux:  curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
```

---

## 4. Project Structure

```
keycloak-k8s/
│
├── kind-config.yaml                  # kind cluster definition
│
├── app/
│   ├── notes-service/
│   │   ├── Dockerfile
│   │   ├── requirements.txt
│   │   └── main.py
│   └── frontend/
│       ├── Dockerfile
│       ├── nginx.conf
│       ├── package.json
│       ├── vite.config.js
│       ├── index.html
│       └── src/
│           ├── main.js
│           ├── keycloak.js
│           ├── App.vue
│           └── views/
│               ├── Home.vue
│               └── Notes.vue
│
├── k8s/
│   ├── namespaces.yaml
│   ├── keycloak/
│   │   ├── postgres.yaml             # Keycloak's database
│   │   ├── keycloak-secrets.yaml
│   │   ├── keycloak-single.yaml      # Keycloak CR — 1 instance
│   │   ├── keycloak-cluster.yaml     # Keycloak CR — 3 instances
│   │   └── realm-import.yaml         # KeycloakRealmImport CR
│   └── app/
│       ├── postgres.yaml             # App's database
│       ├── notes-service.yaml
│       ├── frontend.yaml
│       └── ingress.yaml
│
└── load-test/
    ├── test.js                       # k6 test script
    └── dashboard.json                # Grafana dashboard
```

Create the skeleton:

```bash
mkdir -p keycloak-k8s/{app/{notes-service,frontend/src/views},k8s/{keycloak,app},load-test}
cd keycloak-k8s
```

---

## 5. kind Cluster Setup

`kind-config.yaml`

```yaml
# kind creates a local Kubernetes cluster using Docker containers as nodes.
# We need extra port mappings so we can reach services from our machine.
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    # ingress-ready annotation tells kind to configure this node
    # to accept ingress traffic (needed for nginx-ingress-controller)
    kubeadmConfigPatches:
      - |
        kind: InitConfiguration
        nodeRegistration:
          kubeletExtraArgs:
            node-labels: "ingress-ready=true"
    extraPortMappings:
      # Port 80 → Ingress Controller HTTP
      # All our services are reached through a single ingress on port 80
      - containerPort: 30080
        hostPort: 80
        protocol: TCP
      # Port 443 → Ingress Controller HTTPS (needed by Keycloak Operator)
      - containerPort: 30443
        hostPort: 443
        protocol: TCP
  # Two worker nodes so Keycloak pods can spread across different nodes
  # (important for realistic clustering simulation)
  - role: worker
  - role: worker
```

```bash
# Create the cluster
kind create cluster --config kind-config.yaml --name keycloak-lab

# Verify
kubectl cluster-info --context kind-keycloak-lab
kubectl get nodes
# Expected output: 3 nodes (1 control-plane, 2 workers), all Ready
```

**Install nginx Ingress Controller:**

```bash
# The nginx ingress controller is the single entry point for all HTTP traffic.
# It reads Ingress resources and routes requests to the right Service.
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

# Wait for it to be ready
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=120s

# IMPORTANT: align ingress-nginx NodePorts with kind-config.yaml
# kind maps host 80/443 -> node 30080/30443, so service NodePorts
# must match or keycloak.local / notes.local will fail.
kubectl patch svc ingress-nginx-controller -n ingress-nginx --type merge -p \
  '{"spec":{"ports":[{"name":"http","port":80,"protocol":"TCP","targetPort":"http","nodePort":30080},{"name":"https","port":443,"protocol":"TCP","targetPort":"https","nodePort":30443}]}}'

# Verify expected ports: 80:30080/TCP,443:30443/TCP
kubectl get svc -n ingress-nginx ingress-nginx-controller
```

---

## 6. Application Code

### 6.1 Notes Service (FastAPI)

`app/notes-service/requirements.txt`

```
fastapi==0.111.0
uvicorn[standard]==0.30.0
python-jose[cryptography]==3.3.0
httpx==0.27.0
asyncpg==0.29.0
sqlalchemy[asyncio]==2.0.30
pydantic==2.7.0
```

`app/notes-service/main.py`

```python
"""
Notes Service — FastAPI backend.

Auth flow:
  1. Frontend gets a JWT from Keycloak after user login
  2. Frontend sends the JWT in every request: Authorization: Bearer <token>
  3. This service validates the JWT by checking its signature against
     Keycloak's public keys (JWKS endpoint) — no database call needed
  4. The user's ID is extracted from the token's 'sub' claim
"""

import os
import httpx
from functools import lru_cache
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from sqlalchemy import Column, String, Text, DateTime, select
from sqlalchemy.sql import func
import asyncio

# ── Config from environment variables ───────────────────────────────────────
KEYCLOAK_URL   = os.getenv("KEYCLOAK_URL",   "http://keycloak-service.keycloak.svc.cluster.local")
KEYCLOAK_REALM = os.getenv("KEYCLOAK_REALM", "notes-app")
DATABASE_URL   = os.getenv("DATABASE_URL",   "postgresql+asyncpg://notes:notes@app-postgres/notesdb")

# ── SQLAlchemy setup ─────────────────────────────────────────────────────────
engine = create_async_engine(DATABASE_URL, echo=False)
AsyncSessionLocal = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Note(Base):
    __tablename__ = "notes"
    id         = Column(String, primary_key=True, default=lambda: __import__('uuid').uuid4().hex)
    user_id    = Column(String, nullable=False, index=True)
    username   = Column(String, nullable=False)
    title      = Column(String, nullable=False)
    content    = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ── Lifespan: create tables on startup ──────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield

app = FastAPI(title="Notes Service", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

bearer = HTTPBearer()


# ── JWT Validation ───────────────────────────────────────────────────────────
@lru_cache(maxsize=1)
def _get_jwks_uri() -> str:
    """
    Fetch Keycloak's OIDC discovery document to find the JWKS endpoint.
    Cached: this URL never changes while the realm exists.
    """
    url = f"{KEYCLOAK_URL}/realms/{KEYCLOAK_REALM}/.well-known/openid-configuration"
    r = httpx.get(url, timeout=10)
    r.raise_for_status()
    return r.json()["jwks_uri"]


def _get_public_keys():
    """Fetch Keycloak's current signing keys. Called on every request (keys can rotate)."""
    r = httpx.get(_get_jwks_uri(), timeout=10)
    r.raise_for_status()
    return r.json()["keys"]


def verify_token(token: str) -> dict:
    try:
        payload = jwt.decode(
            token,
            _get_public_keys(),
            algorithms=["RS256"],
            options={"verify_aud": False},
            issuer=f"{KEYCLOAK_URL}/realms/{KEYCLOAK_REALM}",
        )
        return payload
    except JWTError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {e}",
        )


async def get_current_user(
    creds: HTTPAuthorizationCredentials = Depends(bearer),
) -> dict:
    return verify_token(creds.credentials)


# ── DB Session dependency ─────────────────────────────────────────────────────
async def get_db():
    async with AsyncSessionLocal() as session:
        yield session


# ── Models ────────────────────────────────────────────────────────────────────
class NoteCreate(BaseModel):
    title:   str
    content: str


class NoteOut(BaseModel):
    id:         str
    user_id:    str
    username:   str
    title:      str
    content:    str
    created_at: str

    class Config:
        from_attributes = True


# ── Routes ────────────────────────────────────────────────────────────────────
@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/notes", response_model=list[NoteOut])
async def list_notes(
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Note).where(Note.user_id == user["sub"]).order_by(Note.created_at.desc())
    )
    notes = result.scalars().all()
    return [
        NoteOut(
            id=n.id,
            user_id=n.user_id,
            username=n.username,
            title=n.title,
            content=n.content,
            created_at=str(n.created_at),
        )
        for n in notes
    ]


@app.post("/api/notes", response_model=NoteOut, status_code=201)
async def create_note(
    body: NoteCreate,
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    note = Note(
        user_id=user["sub"],
        username=user.get("preferred_username", "unknown"),
        title=body.title,
        content=body.content,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return NoteOut(
        id=note.id,
        user_id=note.user_id,
        username=note.username,
        title=note.title,
        content=note.content,
        created_at=str(note.created_at),
    )


@app.delete("/api/notes/{note_id}", status_code=204)
async def delete_note(
    note_id: str,
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == user["sub"])
    )
    note = result.scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    await db.delete(note)
    await db.commit()
```

`app/notes-service/Dockerfile`

```dockerfile
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
```

---

### 6.2 Frontend (Vue 3)

`app/frontend/package.json`

```json
{
  "name": "notes-frontend",
  "version": "1.0.0",
  "scripts": {
    "dev":   "vite",
    "build": "vite build --outDir dist"
  },
  "dependencies": {
    "vue":         "^3.4.0",
    "keycloak-js": "^24.0.0",
    "vue-router":  "^4.3.0"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.0.0",
    "vite": "^5.0.0"
  }
}
```

`app/frontend/vite.config.js`

```js
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  build: { outDir: 'dist' },
})
```

`app/frontend/index.html`

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Notes App</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #1e293b; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.js"></script>
</body>
</html>
```

`app/frontend/src/keycloak.js`

```js
import Keycloak from 'keycloak-js'

// KEYCLOAK_URL is injected at build time via Vite's define.
// In production (Docker/k8s) it's replaced with the actual ingress URL.
// In dev it falls back to localhost.
const KEYCLOAK_URL = window.KEYCLOAK_URL || 'http://keycloak.local'

const keycloak = new Keycloak({
  url:      KEYCLOAK_URL,
  realm:    'notes-app',
  clientId: 'notes-frontend',
})

let _init = null

export function initKeycloak() {
  if (_init) return _init
  _init = keycloak.init({
    onLoad:           'check-sso',
    pkceMethod:       'S256',
    checkLoginIframe: false,
    silentCheckSsoRedirectUri: window.location.origin + '/silent-check-sso.html',
  })
  keycloak.onTokenExpired = () =>
    keycloak.updateToken(70).catch(() => keycloak.logout())
  return _init
}

export const login       = () => keycloak.login()
export const logout      = () => keycloak.logout({ redirectUri: window.location.origin })
export const getToken    = () => keycloak.token
export const isLoggedIn  = () => !!keycloak.token
export const getUserInfo = () => {
  if (!keycloak.tokenParsed) return null
  return {
    id:       keycloak.tokenParsed.sub,
    username: keycloak.tokenParsed.preferred_username,
    email:    keycloak.tokenParsed.email,
  }
}
```

`app/frontend/src/main.js`

```js
import { createApp }    from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App              from './App.vue'
import Home             from './views/Home.vue'
import Notes            from './views/Notes.vue'
import { initKeycloak, isLoggedIn, login } from './keycloak.js'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: Home },
    {
      path: '/notes',
      component: Notes,
      beforeEnter: (_, __, next) => isLoggedIn() ? next() : login(),
    },
  ],
})

initKeycloak().then(() => {
  createApp(App).use(router).mount('#app')
})
```

`app/frontend/src/App.vue`

```vue
<template>
  <header>
    <nav>
      <span class="brand">📝 Notes App</span>
      <RouterLink to="/">Home</RouterLink>
      <RouterLink v-if="user" to="/notes">My Notes</RouterLink>
      <span v-if="user" class="user">{{ user.username }}</span>
      <button v-if="user" @click="logout">Sign out</button>
      <button v-else @click="login">Sign in</button>
    </nav>
  </header>
  <RouterView />
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { RouterLink, RouterView } from 'vue-router'
import { getUserInfo, login, logout } from './keycloak.js'
const user = ref(null)
onMounted(() => { user.value = getUserInfo() })
</script>

<style>
header { background:#fff; border-bottom:1px solid #e2e8f0; padding:0 2rem; }
nav { display:flex; align-items:center; gap:1.5rem; height:56px; }
.brand { font-weight:700; color:#6366f1; margin-right:auto; }
nav a { color:#64748b; text-decoration:none; font-size:.9rem; }
nav a:hover { color:#6366f1; }
.user { color:#64748b; font-size:.875rem; }
button { padding:.4rem 1rem; background:#6366f1; color:#fff; border:none;
         border-radius:6px; font-size:.875rem; cursor:pointer; }
button:hover { background:#4f46e5; }
</style>
```

`app/frontend/src/views/Home.vue`

```vue
<template>
  <main style="max-width:640px;margin:4rem auto;padding:0 1rem;text-align:center;">
    <h1 style="font-size:2rem;font-weight:700;margin-bottom:1rem;">Welcome to Notes App</h1>
    <p style="color:#64748b;margin-bottom:2rem;">
      A demo application running on Kubernetes with Keycloak authentication.
    </p>
    <RouterLink to="/notes">
      <button>Go to My Notes →</button>
    </RouterLink>
  </main>
</template>
<script setup>
import { RouterLink } from 'vue-router'
</script>
```

`app/frontend/src/views/Notes.vue`

```vue
<template>
  <main style="max-width:720px;margin:2rem auto;padding:0 1rem;">
    <h1 style="font-size:1.5rem;font-weight:700;margin-bottom:1.5rem;">My Notes</h1>

    <div v-if="error" style="color:#ef4444;margin-bottom:1rem;">{{ error }}</div>

    <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:1.5rem;margin-bottom:1.5rem;">
      <h2 style="font-size:1rem;font-weight:600;margin-bottom:1rem;">New Note</h2>
      <input
        v-model="form.title"
        placeholder="Title"
        style="width:100%;padding:.6rem .875rem;border:1.5px solid #e2e8f0;border-radius:6px;
               font-size:.9375rem;margin-bottom:.75rem;"
      />
      <textarea
        v-model="form.content"
        placeholder="Write your note..."
        rows="3"
        style="width:100%;padding:.6rem .875rem;border:1.5px solid #e2e8f0;border-radius:6px;
               font-size:.9375rem;font-family:inherit;resize:vertical;margin-bottom:.75rem;"
      ></textarea>
      <button @click="createNote" :disabled="saving">
        {{ saving ? 'Saving...' : 'Add Note' }}
      </button>
    </div>

    <div v-if="loading" style="color:#64748b;">Loading notes...</div>

    <div v-for="note in notes" :key="note.id"
         style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;
                padding:1.25rem;margin-bottom:.75rem;position:relative;">
      <h3 style="font-size:1rem;font-weight:600;">{{ note.title }}</h3>
      <p style="color:#64748b;font-size:.9rem;margin-top:.375rem;line-height:1.6;">
        {{ note.content }}
      </p>
      <p style="color:#94a3b8;font-size:.75rem;margin-top:.5rem;">{{ note.created_at }}</p>
      <button @click="deleteNote(note.id)"
              style="position:absolute;top:1rem;right:1rem;padding:.25rem .625rem;
                     background:#fef2f2;color:#ef4444;border:1px solid #fecaca;
                     border-radius:4px;font-size:.8rem;cursor:pointer;">
        Delete
      </button>
    </div>

    <p v-if="!loading && notes.length === 0" style="color:#94a3b8;text-align:center;margin-top:2rem;">
      No notes yet. Write your first one!
    </p>
  </main>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { getToken } from '../keycloak.js'

const NOTES_API = window.NOTES_API_URL || '/api'

const notes   = ref([])
const loading = ref(true)
const saving  = ref(false)
const error   = ref(null)
const form    = ref({ title: '', content: '' })

function api(path, opts = {}) {
  return fetch(`${NOTES_API}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${getToken()}`,
      ...opts.headers,
    },
  })
}

onMounted(async () => {
  try {
    const r = await api('/notes')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    notes.value = await r.json()
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
})

async function createNote() {
  if (!form.value.title || !form.value.content) return
  saving.value = true
  try {
    const r = await api('/notes', {
      method: 'POST',
      body: JSON.stringify(form.value),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    notes.value.unshift(await r.json())
    form.value = { title: '', content: '' }
  } catch (e) { error.value = e.message }
  finally { saving.value = false }
}

async function deleteNote(id) {
  try {
    await api(`/notes/${id}`, { method: 'DELETE' })
    notes.value = notes.value.filter(n => n.id !== id)
  } catch (e) { error.value = e.message }
}
</script>
```

`app/frontend/public/silent-check-sso.html`

```html
<!DOCTYPE html><html><body>
<script>parent.postMessage(location.href, location.origin)</script>
</body></html>
```

`app/frontend/nginx.conf`

```nginx
# nginx serves the built Vue SPA.
# All routes fall back to index.html (Vue Router handles client-side routing).
# API calls to /api/* are proxied to the notes-service.
server {
    listen 80;
    root /usr/share/nginx/html;
    index index.html;

    # Serve static files, fall back to index.html for Vue Router
    location / {
        try_files $uri $uri/ /index.html;
    }

    # Health check endpoint
    location /healthz {
        return 200 'ok';
        add_header Content-Type text/plain;
    }
}
```

`app/frontend/Dockerfile`

```dockerfile
# Stage 1: Build the Vue app
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .
RUN npm run build

# Stage 2: Serve with nginx
FROM nginx:alpine
# Copy the built files into nginx's web root
COPY --from=builder /app/dist /usr/share/nginx/html
COPY --from=builder /app/public /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
```

---

## 7. Building and Loading Images into kind

kind runs Kubernetes nodes as Docker containers. It has its **own** internal image registry. When you `kubectl apply` a Deployment, the nodes pull the image from this internal registry — not from your local Docker daemon.

`kind load docker-image` copies an image from your local Docker into kind's internal registry.

```bash
# From the project root: keycloak-k8s/

# Build images
docker build -t notes-service:latest ./app/notes-service
docker build -t notes-frontend:latest ./app/frontend

# Load images into the kind cluster
# This makes them available to all nodes without pushing to a remote registry
kind load docker-image notes-service:latest --name keycloak-lab
kind load docker-image notes-frontend:latest --name keycloak-lab

# Verify images are in kind
docker exec -it keycloak-lab-control-plane crictl images | grep notes
```

---

## 8. Installing the Keycloak Operator

The official Keycloak Operator is installed using its own Kubernetes manifests. It registers the CRDs and deploys the controller Pod.

```bash
# Create the namespace where Keycloak will live
kubectl create namespace keycloak

# Install the Keycloak Operator for version 24.0
# This installs:
#   - CRDs: Keycloak, KeycloakRealmImport
#   - RBAC: ClusterRole, ClusterRoleBinding, ServiceAccount
#   - The operator controller Deployment
kubectl apply -f https://raw.githubusercontent.com/keycloak/keycloak-k8s-resources/24.0.5/kubernetes/keycloaks.k8s.keycloak.org-v1.yml
kubectl apply -f https://raw.githubusercontent.com/keycloak/keycloak-k8s-resources/24.0.5/kubernetes/keycloakrealmimports.k8s.keycloak.org-v1.yml
kubectl apply -f https://raw.githubusercontent.com/keycloak/keycloak-k8s-resources/24.0.5/kubernetes/kubernetes.yml -n keycloak

# Verify CRDs are installed
kubectl get crds | grep keycloak
# Expected:
#   keycloakrealmimports.k8s.keycloak.org
#   keycloaks.k8s.keycloak.org

# Verify the operator controller is running
kubectl get pods -n keycloak
# Expected: keycloak-operator-XXXX  Running

# Inspect what the CRD looks like — this shows you all available fields
kubectl explain keycloak --api-version=k8s.keycloak.org/v2alpha1
kubectl explain keycloak.spec
kubectl explain keycloak.spec.db
```

---

## 9. Keycloak CRD Manifests Explained

### 9.1 Namespace and Secrets

`k8s/keycloak/keycloak-secrets.yaml`

```yaml
# Keycloak needs one secret here:
# 1. Database credentials — Keycloak reads from here to connect to Postgres

---
apiVersion: v1
kind: Secret
metadata:
  name: keycloak-db-secret
  namespace: keycloak
type: Opaque
# Values are base64 encoded. To encode: echo -n "mypassword" | base64
stringData:            # stringData lets you use plain text — k8s encodes it
  username: keycloak
  password: keycloak_password
```

---

### 9.2 PostgreSQL for Keycloak

`k8s/keycloak/postgres.yaml`

```yaml
# A dedicated PostgreSQL instance for Keycloak.
# In a real cluster you'd use a managed DB or a Postgres Operator.
# For this learning project a single Pod is fine.

---
apiVersion: v1
kind: ConfigMap
metadata:
  name: keycloak-postgres-config
  namespace: keycloak
data:
  POSTGRES_DB:       keycloak
  POSTGRES_USER:     keycloak

---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: keycloak-postgres-pvc
  namespace: keycloak
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi

---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: keycloak-postgres
  namespace: keycloak
spec:
  replicas: 1
  selector:
    matchLabels:
      app: keycloak-postgres
  template:
    metadata:
      labels:
        app: keycloak-postgres
    spec:
      containers:
        - name: postgres
          image: postgres:16-alpine
          envFrom:
            - configMapRef:
                name: keycloak-postgres-config
          env:
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: keycloak-db-secret
                  key: password
          ports:
            - containerPort: 5432
          volumeMounts:
            - name: data
              mountPath: /var/lib/postgresql/data
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: keycloak-postgres-pvc

---
apiVersion: v1
kind: Service
metadata:
  name: keycloak-postgres
  namespace: keycloak
spec:
  selector:
    app: keycloak-postgres
  ports:
    - port: 5432
```

---

### 9.3 The Keycloak CR — Single Instance

`k8s/keycloak/keycloak-single.yaml`

```yaml
# This is a Custom Resource (CR) — an instance of the Keycloak CRD.
# The Operator controller watches for resources like this and creates
# the actual Kubernetes objects (StatefulSet, Service, etc.) to match.

apiVersion: k8s.keycloak.org/v2alpha1
kind: Keycloak
metadata:
  name: keycloak
  namespace: keycloak
spec:
  # instances: 1 means a single Pod — no clustering
  # The StatefulSet will have 1 replica
  instances: 1

  # Database configuration
  # The Operator reads the username/password from these Secrets
  db:
    vendor: postgres
    host: keycloak-postgres   # the Service name of our Postgres deployment
    port: 5432
    database: keycloak
    usernameSecret:
      name: keycloak-db-secret
      key: username
    passwordSecret:
      name: keycloak-db-secret
      key: password

  # HTTP configuration
  # httpEnabled: true allows plain HTTP — required for kind (no real TLS cert)
  http:
    httpEnabled: true

  ingress:
    enabled: false
  hostname:
    adminUrl: http://keycloak.local

  proxy:
    headers: xforwarded

  # Additional Keycloak server options
  # These map directly to Keycloak's configuration keys
  additionalOptions:
    # Force frontend/admin URLs for local HTTP ingress
    - name: hostname-url
      value: "http://keycloak.local"
    # Log level
    - name: log-level
      value: "INFO"
```

**What the Operator creates from this CR:**

```bash
# After applying this CR, the Operator creates:
kubectl get statefulset -n keycloak      # keycloak (1 replica)
kubectl get service    -n keycloak       # keycloak-service (ClusterIP)
kubectl get pods       -n keycloak       # keycloak-0

# Watch the Operator's reconciliation logs:
kubectl logs -n keycloak -l app.kubernetes.io/name=keycloak-operator -f
```

---

### 9.4 KeycloakRealmImport CR

`k8s/keycloak/realm-import.yaml`

```yaml
# KeycloakRealmImport tells the Operator to import a realm configuration
# into the running Keycloak instance. The Operator runs this as a
# Kubernetes Job — it calls Keycloak's import API.
#
# This replaces clicking through the admin console — your entire realm
# config is version-controlled YAML.

apiVersion: k8s.keycloak.org/v2alpha1
kind: KeycloakRealmImport
metadata:
  name: notes-realm-import
  namespace: keycloak
spec:
  # Which Keycloak instance to import into
  # This must match the metadata.name of the Keycloak CR
  keycloakCRName: keycloak

  # The realm configuration — this is the full Keycloak realm JSON
  # expressed as YAML
  realm:
    realm: notes-app
    displayName: "Notes App"
    enabled: true

    # Login settings
    registrationAllowed: true
    resetPasswordAllowed: true
    rememberMe: true
    loginWithEmailAllowed: true

    # Token settings
    accessTokenLifespan: 300          # 5 minutes
    ssoSessionIdleTimeout: 1800       # 30 minutes

    # ── Clients ──────────────────────────────────────────────────
    # A client is a registered application that can request tokens
    clients:
      - clientId: notes-frontend
        name: Notes Frontend
        enabled: true
        publicClient: true            # Public = no client secret (SPA)
        standardFlowEnabled: true     # Authorization Code flow
        directAccessGrantsEnabled: true  # Allow username/password login (for load tests)
        # Valid redirect URIs after login
        redirectUris:
          - "http://notes.local/*"
          - "http://localhost:5173/*"
        # Allowed web origins for CORS
        webOrigins:
          - "http://notes.local"
          - "http://localhost:5173"

    # ── Roles ─────────────────────────────────────────────────────
    roles:
      realm:
        - name: user
          description: Standard application user
        - name: admin
          description: Application administrator

    # ── Seed Users ────────────────────────────────────────────────
    # Pre-created users for testing. In production you'd remove these
    # and let users self-register.
    users:
      - username: alice
        email: alice@example.com
        firstName: Alice
        lastName: Smith
        enabled: true
        # emailVerified: true skips email verification for test users
        emailVerified: true
        credentials:
          - type: password
            value: alice_password
            temporary: false
        realmRoles:
          - user

      - username: bob
        email: bob@example.com
        firstName: Bob
        lastName: Jones
        enabled: true
        emailVerified: true
        credentials:
          - type: password
            value: bob_password
            temporary: false
        realmRoles:
          - user

      # loadtest user — used by k6 to log in programmatically
      - username: loadtest
        email: loadtest@example.com
        firstName: Load
        lastName: Test
        enabled: true
        emailVerified: true
        credentials:
          - type: password
            value: loadtest_password
            temporary: false
        realmRoles:
          - user
```

**Watch the import job:**

```bash
# The Operator creates a Job to run the import
kubectl get keycloakrealmimport -n keycloak
kubectl describe keycloakrealmimport notes-realm-import -n keycloak

# The CR status will show:
#   Conditions:
#     Done: True  — import completed successfully
#     Done: False — import still running or failed

# The actual import runs as a Job:
kubectl get jobs -n keycloak
kubectl logs job/notes-realm-import -n keycloak
```

---

### 9.5 The Keycloak CR — Clustered

`k8s/keycloak/keycloak-cluster.yaml`

```yaml
# Clustered Keycloak — identical to single, just instances: 3
#
# When instances > 1:
#   - The Operator creates a StatefulSet with 3 replicas
#   - Each Pod is named: keycloak-0, keycloak-1, keycloak-2
#   - Keycloak uses KUBE_PING for cluster discovery:
#     → Each Pod queries the Kubernetes API to find other Pods
#       in the same StatefulSet
#     → They connect using JGroups and form a distributed cache cluster
#     → Sessions and caches are replicated across all Pods
#   - The Service load-balances across all 3 Pods

apiVersion: k8s.keycloak.org/v2alpha1
kind: Keycloak
metadata:
  name: keycloak
  namespace: keycloak
spec:
  # This is the only change from single instance
  instances: 3

  db:
    vendor: postgres
    host: keycloak-postgres
    port: 5432
    database: keycloak
    usernameSecret:
      name: keycloak-db-secret
      key: username
    passwordSecret:
      name: keycloak-db-secret
      key: password

  http:
    httpEnabled: true

  ingress:
    enabled: false
  hostname:
    adminUrl: http://keycloak.local

  proxy:
    headers: xforwarded

  additionalOptions:
    - name: hostname-url
      value: "http://keycloak.local"
    - name: log-level
      value: "INFO"
    # cache-stack: kubernetes uses KUBE_PING for cluster member discovery
    # This is critical — without it, instances don't know about each other
    - name: cache-stack
      value: "kubernetes"
```

---

## 10. Application Database and Kubernetes Manifests

### Application PostgreSQL

`k8s/app/postgres.yaml`

```yaml
---
apiVersion: v1
kind: Namespace
metadata:
  name: notes-app

---
apiVersion: v1
kind: Secret
metadata:
  name: app-postgres-secret
  namespace: notes-app
type: Opaque
stringData:
  password: notes_password

---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: app-postgres-pvc
  namespace: notes-app
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi

---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: app-postgres
  namespace: notes-app
spec:
  replicas: 1
  selector:
    matchLabels:
      app: app-postgres
  template:
    metadata:
      labels:
        app: app-postgres
    spec:
      containers:
        - name: postgres
          image: postgres:16-alpine
          env:
            - name: POSTGRES_DB
              value: notesdb
            - name: POSTGRES_USER
              value: notes
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: app-postgres-secret
                  key: password
          ports:
            - containerPort: 5432
          volumeMounts:
            - name: data
              mountPath: /var/lib/postgresql/data
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: app-postgres-pvc

---
apiVersion: v1
kind: Service
metadata:
  name: app-postgres
  namespace: notes-app
spec:
  selector:
    app: app-postgres
  ports:
    - port: 5432
```

### Notes Service Deployment

`k8s/app/notes-service.yaml`

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes-service
  namespace: notes-app
spec:
  replicas: 2       # 2 replicas for the notes service itself
  selector:
    matchLabels:
      app: notes-service
  template:
    metadata:
      labels:
        app: notes-service
    spec:
      containers:
        - name: notes-service
          image: notes-service:latest
          # imagePullPolicy: Never tells k8s to use the locally loaded image
          # (the one we loaded with kind load docker-image)
          # Without this, k8s would try to pull from Docker Hub and fail
          imagePullPolicy: Never
          ports:
            - containerPort: 8000
          env:
            - name: KEYCLOAK_URL
              # This is the internal cluster DNS name for the Keycloak service
              # Format: <service-name>.<namespace>.svc.cluster.local
              value: "http://keycloak-service.keycloak.svc.cluster.local"
            - name: KEYCLOAK_REALM
              value: "notes-app"
            - name: DATABASE_URL
              value: "postgresql+asyncpg://notes:notes_password@app-postgres/notesdb"
          readinessProbe:
            httpGet:
              path: /health
              port: 8000
            initialDelaySeconds: 5
            periodSeconds: 10
          livenessProbe:
            httpGet:
              path: /health
              port: 8000
            initialDelaySeconds: 15
            periodSeconds: 20

---
apiVersion: v1
kind: Service
metadata:
  name: notes-service
  namespace: notes-app
spec:
  selector:
    app: notes-service
  ports:
    - port: 8000
      targetPort: 8000
```

### Frontend Deployment

`k8s/app/frontend.yaml`

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: frontend
  namespace: notes-app
spec:
  replicas: 1
  selector:
    matchLabels:
      app: frontend
  template:
    metadata:
      labels:
        app: frontend
    spec:
      containers:
        - name: frontend
          image: notes-frontend:latest
          imagePullPolicy: Never
          ports:
            - containerPort: 80
          env:
            # These env vars are read by the nginx-served app via window.KEYCLOAK_URL
            # We inject them at container start using a simple entrypoint trick.
            # See the ConfigMap below for how this works.
          volumeMounts:
            - name: config
              mountPath: /usr/share/nginx/html/config.js
              subPath: config.js
      volumes:
        - name: config
          configMap:
            name: frontend-config

---
# This ConfigMap injects runtime configuration into the Vue SPA.
# The SPA reads window.KEYCLOAK_URL and window.NOTES_API_URL from this file
# which is served as /config.js and loaded in index.html.
apiVersion: v1
kind: ConfigMap
metadata:
  name: frontend-config
  namespace: notes-app
data:
  config.js: |
    window.KEYCLOAK_URL  = 'http://keycloak.local';
    window.NOTES_API_URL = 'http://notes.local/api';

---
apiVersion: v1
kind: Service
metadata:
  name: frontend
  namespace: notes-app
spec:
  selector:
    app: frontend
  ports:
    - port: 80
      targetPort: 80
```

We need to update `index.html` to load `config.js` before the app:

`app/frontend/index.html` — update the `<head>`:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Notes App</title>
  <!-- config.js is injected by Kubernetes ConfigMap at runtime -->
  <!-- It sets window.KEYCLOAK_URL and window.NOTES_API_URL        -->
  <script src="/config.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #1e293b; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.js"></script>
</body>
</html>
```

---

## 11. Ingress and Networking

`k8s/app/ingress.yaml`

```yaml
# Ingress routes external HTTP traffic into the cluster.
# nginx-ingress-controller reads these rules and proxies accordingly.
#
# Traffic flow:
#   Browser → localhost:80 → nginx Ingress Controller
#                          → routes by hostname:
#                            keycloak.local → keycloak-service (keycloak ns)
#                            notes.local    → frontend or notes-service (notes-app ns)

---
# Ingress for Keycloak — lives in the keycloak namespace
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: keycloak-external
  namespace: keycloak
  annotations:
    # Keycloak needs large headers for auth tokens
    nginx.ingress.kubernetes.io/proxy-buffer-size: "16k"
    nginx.ingress.kubernetes.io/proxy-buffers-number: "4"
spec:
  ingressClassName: nginx
  rules:
    - host: keycloak.local
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                # The Operator creates a Service named: <keycloak-cr-name>-service
                name: keycloak-service
                port:
                  number: 80

---
# Ingress for Notes App — lives in notes-app namespace
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: notes-ingress
  namespace: notes-app
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  ingressClassName: nginx
  rules:
    - host: notes.local
      http:
        paths:
          # Frontend — root path
          - path: /()(.*)
            pathType: ImplementationSpecific
            backend:
              service:
                name: frontend
                port:
                  number: 80
          # Notes API — /api/* routes to the backend service
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend:
              service:
                name: notes-service
                port:
                  number: 8000
```

**Add hosts entries so your browser resolves the local domains:**

```bash
# Add to /etc/hosts (requires sudo)
echo "127.0.0.1 keycloak.local" | sudo tee -a /etc/hosts
echo "127.0.0.1 notes.local"    | sudo tee -a /etc/hosts
```

---

## 12. Deploying Everything — Step by Step

Follow this exact order. Each step depends on the previous one being healthy.

```bash
# ── Step 1: Create namespaces ─────────────────────────────────────
kubectl create namespace keycloak
kubectl create namespace notes-app

# ── Step 2: Deploy Keycloak database ─────────────────────────────
kubectl apply -f k8s/keycloak/keycloak-secrets.yaml
kubectl apply -f k8s/keycloak/postgres.yaml

# Wait for Postgres to be ready
kubectl wait --for=condition=available deployment/keycloak-postgres \
  -n keycloak --timeout=90s

# ── Step 3: Deploy Keycloak (single instance first) ───────────────
kubectl apply -f k8s/keycloak/keycloak-single.yaml

# Watch the Operator bring up Keycloak
# The Operator creates a StatefulSet — watch it come up
kubectl get pods -n keycloak -w
# Wait until: keycloak-0   2/2   Running

# Check the Keycloak CR status
kubectl get keycloak -n keycloak
kubectl describe keycloak keycloak -n keycloak
# Look for: Ready: True in the Status.Conditions

# This takes 2-3 minutes — Keycloak needs to initialise its database

# ── Step 4: Import the realm ──────────────────────────────────────
kubectl apply -f k8s/keycloak/realm-import.yaml

# Watch the import job
kubectl get keycloakrealmimport -n keycloak -w
# Wait for: DONE = true

# If it fails, check the job logs:
kubectl get jobs -n keycloak
kubectl logs job/notes-realm-import -n keycloak

# ── Step 5: Deploy the app database ──────────────────────────────
kubectl apply -f k8s/app/postgres.yaml

kubectl wait --for=condition=available deployment/app-postgres \
  -n notes-app --timeout=90s

# ── Step 6: Deploy notes service and frontend ─────────────────────
kubectl apply -f k8s/app/notes-service.yaml
kubectl apply -f k8s/app/frontend.yaml

kubectl wait --for=condition=available deployment/notes-service \
  -n notes-app --timeout=90s
kubectl wait --for=condition=available deployment/frontend \
  -n notes-app --timeout=90s

# ── Step 7: Apply ingress ─────────────────────────────────────────
kubectl apply -f k8s/app/ingress.yaml

# ── Step 8: Verify everything ─────────────────────────────────────
kubectl get pods -n keycloak
kubectl get pods -n notes-app
kubectl get ingress -A

echo "Keycloak admin console: http://keycloak.local/admin"
echo "Notes app:              http://notes.local"
echo "Get admin credentials:"
kubectl get secret -n keycloak keycloak-initial-admin \
  -o go-template='{{.data.username | base64decode}}:{{.data.password | base64decode}}{{"\n"}}'
```

---

## 13. Proving Cluster Data Sharing

This is the key learning exercise. We prove that:
1. Data lives in the **shared PostgreSQL database**, not in individual Pods
2. Any Keycloak Pod can serve any user's request
3. Scaling from 1 → 3 instances does not lose existing sessions or users

### Step 1 — Create a user while on single instance

```bash
# Confirm we are running single instance
kubectl get statefulset -n keycloak
# NAME       READY   AGE
# keycloak   1/1     ...

# Get the admin token (authenticates directly to Pod 0)
KEYCLOAK_POD="keycloak-0"

# Port-forward directly to keycloak-0 (bypasses the load-balancer Service)
kubectl port-forward -n keycloak pod/keycloak-0 9090:8080 &
PF_PID=$!
sleep 2
# Run the next commands in the same shell so PF_PID is valid.
# Seeing "Handling connection for 9090" in this terminal is normal.

# Sanity check: tunnel must answer before continuing
curl -fsS http://localhost:9090/realms/master >/dev/null || \
  (echo "port-forward to keycloak-0 failed on localhost:9090"; kill $PF_PID 2>/dev/null || true; false)

# Read bootstrap admin password generated by the operator
KEYCLOAK_ADMIN_PASSWORD=$(kubectl get secret -n keycloak keycloak-initial-admin \
  -o go-template='{{.data.password | base64decode}}')

# Get admin token
if ! TOKEN_RESPONSE=$(curl -fsS -X POST \
  "http://localhost:9090/realms/master/protocol/openid-connect/token" \
  -d "client_id=admin-cli&grant_type=password&username=admin&password=$KEYCLOAK_ADMIN_PASSWORD"); then
  echo "Failed to fetch admin token from localhost:9090"
  kill "$PF_PID" 2>/dev/null || true
  false
fi
if [ -z "${TOKEN_RESPONSE:-}" ]; then
  echo "No token response. Stop here and re-run port-forward/token steps."
else
  ADMIN_TOKEN=$(printf '%s' "$TOKEN_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
fi

# Quick sanity check (do NOT type: echo #ADMIN_TOKEN)
echo "${ADMIN_TOKEN:0:30}..."

# Create a new user 'charlie' via keycloak-0
curl -s -X POST \
  "http://localhost:9090/admin/realms/notes-app/users" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "charlie",
    "email": "charlie@example.com",
    "firstName": "Charlie",
    "lastName": "Brown",
    "enabled": true,
    "emailVerified": true,
    "credentials": [{"type":"password","value":"charlie_password","temporary":false}],
    "realmRoles": ["user"]
  }'

echo "User charlie created via keycloak-0"
kill $PF_PID
```

### Step 2 — Scale to 3 instances

```bash
# Apply the clustered configuration
kubectl apply -f k8s/keycloak/keycloak-cluster.yaml

# Watch the cluster form — you'll see keycloak-1 and keycloak-2 start up
kubectl get pods -n keycloak -w
# keycloak-0   2/2   Running  (existing pod, stays running)
# keycloak-1   0/2   Pending  → Init → Running
# keycloak-2   0/2   Pending  → Init → Running

# Wait until all 3 are ready
kubectl wait --for=condition=ready pod -l app=keycloak \
  -n keycloak --timeout=300s

# Confirm the cluster formed — check the logs for cluster membership messages
kubectl logs -n keycloak keycloak-0 | grep -i "member\|cluster\|KUBE_PING\|joined"
# You should see: "Received new cluster view: [keycloak-0, keycloak-1, keycloak-2]"

kubectl logs -n keycloak keycloak-1 | grep -i "member\|cluster\|joined"
```

### Step 3 — Read charlie from a different instance

```bash
# Port-forward directly to keycloak-1 (NOT keycloak-0 where charlie was created)
kubectl port-forward -n keycloak pod/keycloak-1 9091:8080 &
PF_PID=$!
sleep 2
# Seeing "Handling connection for 9091" in this terminal is normal.
# Run the next commands in the same shell so PF_PID is valid.

# Sanity check: tunnel must answer before continuing
curl -fsS http://localhost:9091/realms/master >/dev/null || \
  (echo "port-forward to keycloak-1 failed on localhost:9091"; kill $PF_PID 2>/dev/null || true; false)

# Read bootstrap admin password generated by the operator
KEYCLOAK_ADMIN_PASSWORD=$(kubectl get secret -n keycloak keycloak-initial-admin \
  -o go-template='{{.data.password | base64decode}}')

# Get admin token from keycloak-1
if ! TOKEN_RESPONSE_1=$(curl -fsS -X POST \
  "http://localhost:9091/realms/master/protocol/openid-connect/token" \
  -d "client_id=admin-cli&grant_type=password&username=admin&password=$KEYCLOAK_ADMIN_PASSWORD"); then
  echo "Failed to fetch admin token from localhost:9091"
  kill "$PF_PID" 2>/dev/null || true
  false
fi
if [ -z "${TOKEN_RESPONSE_1:-}" ]; then
  echo "No token response. Stop here and re-run port-forward/token steps."
else
  ADMIN_TOKEN_1=$(printf '%s' "$TOKEN_RESPONSE_1" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
fi

# Quick sanity check
echo "${ADMIN_TOKEN_1:0:30}..."

# Query users from keycloak-1
curl -s \
  "http://localhost:9091/admin/realms/notes-app/users?search=charlie" \
  -H "Authorization: Bearer $ADMIN_TOKEN_1" \
  | python3 -m json.tool

# Expected output includes charlie:
# [{"id": "...", "username": "charlie", "email": "charlie@example.com", ...}]
# This WORKS because both pods read from the same PostgreSQL database.

kill $PF_PID
```

### Step 4 — Prove session sharing (login on one, verify on another)

```bash
# Login as charlie through keycloak-0
kubectl port-forward -n keycloak pod/keycloak-0 9090:8080 &
PF_PID0=$!
sleep 2

# Sanity check: tunnel must answer before continuing
curl -fsS http://localhost:9090/realms/master >/dev/null || \
  (echo "port-forward to keycloak-0 failed on localhost:9090"; kill $PF_PID0 2>/dev/null || true; false)

CHARLIE_TOKEN=$(curl -s -X POST \
  "http://localhost:9090/realms/notes-app/protocol/openid-connect/token" \
  -d "client_id=notes-frontend&grant_type=password&username=charlie&password=charlie_password&scope=openid" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

echo "Token issued by keycloak-0: ${CHARLIE_TOKEN:0:50}..."

# Now verify the token through keycloak-1 (different Pod)
kubectl port-forward -n keycloak pod/keycloak-1 9091:8080 &
PF_PID1=$!
sleep 2

# Sanity check: tunnel must answer before continuing
curl -fsS http://localhost:9091/realms/master >/dev/null || \
  (echo "port-forward to keycloak-1 failed on localhost:9091"; kill $PF_PID0 2>/dev/null || true; kill $PF_PID1 2>/dev/null || true; false)

curl -s \
  "http://localhost:9091/realms/notes-app/protocol/openid-connect/userinfo" \
  -H "Authorization: Bearer $CHARLIE_TOKEN" \
  | python3 -m json.tool

# Expected includes preferred_username=charlie and email.
# Token issued by Pod 0 is accepted by Pod 1.
# This works because the session is in the shared distributed cache (Infinispan)
# AND both pods can verify the JWT signature using the same realm keys from Postgres.
# Note: token introspection is restricted for this public client, so use userinfo here.

kill $PF_PID0
kill $PF_PID1
```

---

## 14. Load Testing with k6 + Prometheus + Grafana

### 14.1 Installing Prometheus and Grafana

We use Prometheus to collect metrics and Grafana to visualise them. k6 outputs metrics in Prometheus format.

```bash
# Add Helm repositories
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo add grafana https://grafana.github.io/helm-charts
helm repo update

# Create monitoring namespace
kubectl create namespace monitoring

# Install Prometheus with minimal config (no persistence for this lab)
helm install prometheus prometheus-community/prometheus \
  --namespace monitoring \
  --set alertmanager.enabled=false \
  --set prometheus-pushgateway.enabled=false \
  --set server.persistentVolume.enabled=false \
  --set server.service.type=ClusterIP

# Install Grafana
helm install grafana grafana/grafana \
  --namespace monitoring \
  --set adminPassword=grafana_password \
  --set persistence.enabled=false \
  --set service.type=ClusterIP

# Expose Prometheus and Grafana via port-forward for the lab
# (Run these in background terminals)
kubectl port-forward -n monitoring svc/prometheus-server 9095:80 &
kubectl port-forward -n monitoring svc/grafana 3000:80 &

echo "Prometheus: http://localhost:9095"
echo "Grafana:    http://localhost:3000  (admin / grafana_password)"
```

**Add Prometheus as a Grafana data source:**

1. Open `http://localhost:3000`
2. Login: `admin` / `grafana_password`
3. Configuration → Data Sources → Add data source → Prometheus
4. URL: `http://prometheus-server.monitoring.svc.cluster.local`
5. Save & Test

---

### 14.2 k6 Load Test Script

`load-test/test.js`

```javascript
/**
 * k6 Load Test for Keycloak
 *
 * What this tests:
 *   1. Login (token endpoint) — the most expensive Keycloak operation
 *   2. Token verification (introspect endpoint)
 *   3. Full flow: login → use token → logout
 *
 * k6 concepts:
 *   - VU (Virtual User): a simulated concurrent user
 *   - iteration: one execution of the default function per VU
 *   - stages: ramp VUs up and down over time
 *   - thresholds: pass/fail criteria for the test
 *
 * Run with:
 *   k6 run --out influxdb=http://localhost:8086/k6 load-test/test.js
 *   (or without influxdb for console output only)
 */

import http    from 'k6/http'
import { check, sleep } from 'k6'
import { Counter, Rate, Trend } from 'k6/metrics'

// ── Custom metrics ────────────────────────────────────────────────────────
// These appear in the k6 output and can be pushed to Prometheus
const loginSuccess   = new Counter('login_success_total')
const loginFail      = new Counter('login_fail_total')
const loginDuration  = new Trend('login_duration_ms', true)
const tokenVerifyDur = new Trend('token_verify_duration_ms', true)
const errorRate      = new Rate('error_rate')

// ── Test configuration ────────────────────────────────────────────────────
export const options = {
  // Stages define how VUs (virtual users) ramp up and down
  // This simulates a realistic load pattern: warm up → peak → cool down
  stages: [
    { duration: '30s', target: 5  },   // Ramp up to 5 users over 30s
    { duration: '1m',  target: 10 },   // Ramp to 10 users (steady load)
    { duration: '30s', target: 20 },   // Spike to 20 users
    { duration: '1m',  target: 20 },   // Hold at 20 users
    { duration: '30s', target: 0  },   // Ramp down
  ],

  // Thresholds define pass/fail criteria
  // The test FAILS if these are not met
  thresholds: {
    // 95% of login requests must complete in under 2 seconds
    'login_duration_ms': ['p(95)<2000'],
    // Error rate must stay below 5%
    'error_rate':        ['rate<0.05'],
    // Overall HTTP failure rate
    'http_req_failed':   ['rate<0.05'],
  },
}

// ── Keycloak URL — change this when switching single vs cluster ───────────
// For single instance testing, point at keycloak-0 directly (port-forward)
// For cluster testing, point at the Service (load-balanced across all pods)
const KEYCLOAK_BASE = __ENV.KEYCLOAK_URL || 'http://keycloak.local'
const REALM         = __ENV.REALM        || 'notes-app'
const TOKEN_URL     = `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/token`
const LOGOUT_URL    = `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/logout`
const INTROSPECT_URL= `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/token/introspect`

// Test user credentials — created in the realm import
const TEST_USER     = __ENV.TEST_USER     || 'loadtest'
const TEST_PASSWORD = __ENV.TEST_PASSWORD || 'loadtest_password'
const CLIENT_ID     = __ENV.CLIENT_ID     || 'notes-frontend'

// ── Main test function ────────────────────────────────────────────────────
// k6 runs this function once per VU per iteration
export default function () {
  // ── Phase 1: Login ──────────────────────────────────────────────────────
  const loginStart = Date.now()

  const loginResp = http.post(TOKEN_URL, {
    grant_type: 'password',
    client_id:  CLIENT_ID,
    username:   TEST_USER,
    password:   TEST_PASSWORD,
  }, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    tags: { name: 'login' },
  })

  const loginMs = Date.now() - loginStart
  loginDuration.add(loginMs)

  const loginOk = check(loginResp, {
    'login status 200':      (r) => r.status === 200,
    'has access_token':      (r) => r.json('access_token') !== undefined,
    'login under 2s':        (r) => r.timings.duration < 2000,
  })

  if (loginOk && loginResp.status === 200) {
    loginSuccess.add(1)
    errorRate.add(0)
  } else {
    loginFail.add(1)
    errorRate.add(1)
    // Skip rest of iteration if login failed
    sleep(1)
    return
  }

  const accessToken = loginResp.json('access_token')

  // ── Phase 2: Token Introspection ────────────────────────────────────────
  // Simulates what a backend service does when it validates a token
  const verifyStart = Date.now()

  const introspectResp = http.post(INTROSPECT_URL, {
    client_id: CLIENT_ID,
    token:     accessToken,
  }, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    tags: { name: 'token_verify' },
  })

  tokenVerifyDur.add(Date.now() - verifyStart)

  check(introspectResp, {
    'introspect status 200': (r) => r.status === 200,
    'token is active':       (r) => r.json('active') === true,
  })

  // ── Phase 3: Logout ─────────────────────────────────────────────────────
  const refreshToken = loginResp.json('refresh_token')
  if (refreshToken) {
    http.post(LOGOUT_URL, {
      client_id:     CLIENT_ID,
      refresh_token: refreshToken,
    }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      tags: { name: 'logout' },
    })
  }

  // Think time between iterations — simulates real user behaviour
  sleep(Math.random() * 2 + 0.5)  // 0.5–2.5 seconds
}

// ── Setup function — runs once before the test ────────────────────────────
export function setup() {
  // Verify Keycloak is reachable before starting the test
  const resp = http.get(`${KEYCLOAK_BASE}/realms/${REALM}`)
  if (resp.status !== 200) {
    throw new Error(`Keycloak not reachable at ${KEYCLOAK_BASE}. Status: ${resp.status}`)
  }
  console.log(`✓ Keycloak reachable at ${KEYCLOAK_BASE}`)
  console.log(`✓ Testing realm: ${REALM}`)
  return { startTime: new Date().toISOString() }
}

// ── Teardown function — runs once after the test ──────────────────────────
export function teardown(data) {
  console.log(`Test started at: ${data.startTime}`)
  console.log(`Test ended at:   ${new Date().toISOString()}`)
}
```

---

### 14.3 Running the Single-Instance Test

```bash
# Confirm we are on single instance
kubectl get statefulset -n keycloak
# keycloak   1/1   ...  ← must show 1/1

# k6 needs to reach keycloak.local — this works because we added /etc/hosts
# and the ingress is forwarding traffic

# Run the test, output results to a file for comparison
k6 run \
  --env KEYCLOAK_URL=http://keycloak.local \
  --env REALM=notes-app \
  --env TEST_USER=loadtest \
  --env TEST_PASSWORD=loadtest_password \
  --summary-export=load-test/results-single.json \
  load-test/test.js

# k6 prints a summary to the console like this:
#
#      scenarios: (100.00%) 1 scenario, 20 max VUs, 3m30s max duration
#
#      ✓ login status 200
#      ✓ has access_token
#      ✓ login under 2s
#
#  login_duration_ms...: avg=245ms   min=89ms   med=198ms   max=1.2s  p(90)=450ms  p(95)=650ms
#  login_fail_total....: 0
#  login_success_total.: 847
#  http_req_duration...: avg=132ms   min=42ms   med=109ms   max=1.4s
#  http_req_failed.....: 0.00%  ✓ 0  ✗ 2541
#
# Save the p95 login_duration_ms value — you'll compare it with the cluster result

# Also watch Keycloak resource usage during the test
kubectl top pod -n keycloak
# (requires metrics-server — see troubleshooting if not available)
```

---

### 14.4 Scaling to Cluster and Re-running

```bash
# Scale to 3 instances
kubectl apply -f k8s/keycloak/keycloak-cluster.yaml

# Wait for all 3 pods to be ready
kubectl wait --for=condition=ready pod -l app=keycloak \
  -n keycloak --timeout=300s

kubectl get pods -n keycloak
# keycloak-0   2/2   Running
# keycloak-1   2/2   Running
# keycloak-2   2/2   Running

# Confirm cluster formed in logs
kubectl logs -n keycloak keycloak-0 --tail=50 | grep -i "view\|member\|cluster"

# Run the same test against the Service (load-balanced across all 3 pods)
k6 run \
  --env KEYCLOAK_URL=http://keycloak.local \
  --env REALM=notes-app \
  --env TEST_USER=loadtest \
  --env TEST_PASSWORD=loadtest_password \
  --summary-export=load-test/results-cluster.json \
  load-test/test.js

# Compare results
echo "=== SINGLE INSTANCE ==="
python3 -c "
import json
with open('load-test/results-single.json') as f:
    d = json.load(f)
m = d['metrics']
print(f'  Login p95:    {m[\"login_duration_ms\"][\"p(95)\"]:.0f}ms')
print(f'  Login avg:    {m[\"login_duration_ms\"][\"avg\"]:.0f}ms')
print(f'  Errors:       {m.get(\"login_fail_total\", {}).get(\"count\", 0)}')
print(f'  Total logins: {m.get(\"login_success_total\", {}).get(\"count\", 0)}')
"

echo "=== CLUSTER (3 instances) ==="
python3 -c "
import json
with open('load-test/results-cluster.json') as f:
    d = json.load(f)
m = d['metrics']
print(f'  Login p95:    {m[\"login_duration_ms\"][\"p(95)\"]:.0f}ms')
print(f'  Login avg:    {m[\"login_duration_ms\"][\"avg\"]:.0f}ms')
print(f'  Errors:       {m.get(\"login_fail_total\", {}).get(\"count\", 0)}')
print(f'  Total logins: {m.get(\"login_success_total\", {}).get(\"count\", 0)}')
"
```

---

### 14.5 Reading the Results

**What to look for in the k6 output:**

```
login_duration_ms...: avg=Xms  p(90)=Xms  p(95)=Xms  p(99)=Xms  max=Xms
```

- **p(95)** is the most meaningful metric: 95% of login requests completed in under this time. This is what users actually experience.
- **avg** can be misleading — a few very slow requests drag the average up
- **error_rate** should be 0.00% in both cases — errors mean Keycloak is overloaded

**Expected observations:**

| Metric | Single Instance | Cluster (3 nodes) |
|---|---|---|
| Login p(95) | Higher (all requests hit 1 pod) | Lower (load spread across 3) |
| Login avg | Higher under spike | More stable |
| Error rate | May spike at 20 VUs | Should stay at 0% |
| Throughput (req/s) | Lower ceiling | ~3x ceiling |

**Why clustering helps:**

The login endpoint is CPU-intensive — it runs bcrypt for password verification and signs a JWT with the realm's private key. A single Pod saturates its CPU budget. Three Pods triple the available CPU, so the same number of concurrent requests are processed in parallel rather than queued.

**Watching real-time in Grafana:**

```bash
# Run the test while watching Grafana
# k6 streams directly to Prometheus remote-write receiver

# Enable remote-write receiver on Prometheus (one-time)
helm upgrade prometheus prometheus-community/prometheus \
  -n monitoring \
  --reuse-values \
  --set server.extraFlags[0]=web.enable-remote-write-receiver

kubectl rollout status deploy/prometheus-server -n monitoring --timeout=180s

# Port-forward Prometheus for remote-write ingestion
kubectl port-forward -n monitoring svc/prometheus-server 9095:80 &

# Run k6 with Prometheus remote-write output
K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9095/api/v1/write \
K6_PROMETHEUS_RW_TREND_STATS='p(95),avg,min,max' \
k6 run \
  --env KEYCLOAK_URL=http://keycloak.local \
  --out experimental-prometheus-rw \
  load-test/test.js

# In Grafana, query:
#   k6_login_duration_ms_p95 — login response p95
#   rate(k6_login_success_total_total[30s]) — successful logins/sec
#   k6_error_rate_rate — error rate over time
#   k6_vus — active virtual users over time
```

**Grafana dashboard JSON:**

`load-test/dashboard.json`

```json
{
  "title": "Keycloak Load Test",
  "panels": [
    {
      "title": "Login Duration p95",
      "type": "timeseries",
      "targets": [
        {
          "expr": "k6_login_duration_ms_p95",
          "legendFormat": "p95 login ms"
        }
      ]
    },
    {
      "title": "Active Virtual Users",
      "type": "timeseries",
      "targets": [
        { "expr": "k6_vus", "legendFormat": "VUs" }
      ]
    },
    {
      "title": "Login Success Rate",
      "type": "timeseries",
      "targets": [
        {
          "expr": "rate(k6_login_success_total_total[30s])",
          "legendFormat": "logins/sec"
        }
      ]
    },
    {
      "title": "Error Rate",
      "type": "timeseries",
      "targets": [
        { "expr": "k6_error_rate_rate", "legendFormat": "error rate" }
      ]
    }
  ]
}
```

Import this in Grafana: Dashboards → Import → paste JSON.

---

## 15. Teardown

```bash
# Delete everything in the right order

# Remove application
kubectl delete -f k8s/app/

# Remove Keycloak
kubectl delete -f k8s/keycloak/

# Remove monitoring
helm uninstall prometheus -n monitoring
helm uninstall grafana    -n monitoring
kubectl delete namespace monitoring

# Remove namespaces
kubectl delete namespace keycloak
kubectl delete namespace notes-app

# Delete the kind cluster entirely
kind delete cluster --name keycloak-lab

# Remove /etc/hosts entries
sudo sed -i '/keycloak.local/d' /etc/hosts
sudo sed -i '/notes.local/d'    /etc/hosts
```

---

## 16. Troubleshooting

### Keycloak Operator

```bash
# Operator not reconciling?
kubectl logs -n keycloak -l app.kubernetes.io/name=keycloak-operator -f

# Keycloak CR stuck in not-ready?
kubectl describe keycloak keycloak -n keycloak
# Check the Status.Conditions section for error messages

# Database connection refused?
# Verify postgres is running and the service name matches
kubectl get svc -n keycloak
# Service must be named 'keycloak-postgres' (matches db.host in the CR)

# Realm import failed?
kubectl describe keycloakrealmimport notes-realm-import -n keycloak
kubectl get jobs -n keycloak
kubectl logs job/notes-realm-import -n keycloak
```

### Clustering

```bash
# Pods not forming a cluster?
kubectl logs -n keycloak keycloak-0 | grep -i "error\|exception\|KUBE_PING"

# KUBE_PING needs RBAC to list pods — the Operator installs this,
# but if it's missing:
kubectl get clusterrole | grep keycloak
kubectl get clusterrolebinding | grep keycloak

# Check if the cache-stack option was set
kubectl describe keycloak keycloak -n keycloak | grep cache-stack
```

### kind / Ingress

```bash
# Ingress not routing traffic?
kubectl get ingress -A
kubectl describe ingress keycloak-external -n keycloak

# nginx ingress controller logs
kubectl logs -n ingress-nginx -l app.kubernetes.io/component=controller

# /etc/hosts not working?
ping keycloak.local   # should resolve to 127.0.0.1
curl -v http://keycloak.local/realms/master

# If keycloak.local resolves but connections reset/refused:
# your ingress-nginx service NodePorts probably do not match kind-config.
kubectl get svc -n ingress-nginx ingress-nginx-controller
# Expected: 80:30080/TCP,443:30443/TCP
# If not, patch them:
kubectl patch svc ingress-nginx-controller -n ingress-nginx --type merge -p \
  '{"spec":{"ports":[{"name":"http","port":80,"protocol":"TCP","targetPort":"http","nodePort":30080},{"name":"https","port":443,"protocol":"TCP","targetPort":"https","nodePort":30443}]}}'

# localhost:9090 not reachable during section 13?
# A stale kubectl process may be holding 9090 without forwarding correctly:
ss -ltnp | grep :9090
pkill -f "kubectl port-forward.*9090:8080" || true

# Then run a fresh port-forward and verify:
kubectl port-forward -n keycloak svc/keycloak-service 9090:8080
curl -v http://localhost:9090/realms/master

# Admin token command returns empty output?
# Common typo: `echo #ADMIN_TOKEN` (this comments out the variable).
echo "$ADMIN_TOKEN"

# If you still see JSONDecodeError after token command:
# it usually means TOKEN_RESPONSE was empty because port-forward was not running.
# Re-run the port-forward command and keep it alive while fetching the token.

# Admin UI stuck on "Loading the Admin UI"?
# Verify the admin config returns HTTP URL in local setup:
curl http://keycloak.local/admin/master/console/config
```

### Images not found

```bash
# "ImagePullBackOff" or "ErrImageNeverPull"?
# The image was not loaded into kind — re-run:
kind load docker-image notes-service:latest --name keycloak-lab
kind load docker-image notes-frontend:latest --name keycloak-lab

# Confirm the image is in kind:
docker exec -it keycloak-lab-control-plane crictl images | grep notes
```

### k6

```bash
# Connection refused to keycloak.local?
# Ensure /etc/hosts has the entry and the ingress is working:
curl -s http://keycloak.local/realms/notes-app | python3 -m json.tool

# login_fail_total > 0?
# Realm import may not have completed — check:
kubectl get keycloakrealmimport -n keycloak
# Or the loadtest user credentials are wrong — try logging in via browser first

# metrics-server not available for kubectl top?
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl patch deployment metrics-server -n kube-system \
  --type json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
```

---

*Guide complete. You now have a full Kubernetes-based Keycloak deployment using the official Operator and CRDs, a working multi-service application, a proven demonstration of data sharing across cluster instances, and quantified load test results comparing single vs clustered performance.*
