# Keycloak on kind Without Operator (StatefulSet) - Complete Guide

This guide deploys Keycloak on a kind cluster using plain Kubernetes resources (StatefulSet/Service/Ingress), then proves:

1. a token can be issued by one Keycloak pod,
2. another pod can validate that token (`userinfo`), and
3. another pod can use the same refresh token to mint a new access token (shared session state).

All commands below were validated against a fresh cluster named `keycloak-manual-lab`.

## 1. Prerequisites

- `kind`
- `kubectl`
- `curl`
- `python3`

From repo root:

```bash
pwd
# .../keycloak-crd-and-cluster
```

## 2. Create Fresh kind Cluster

```bash
kind create cluster --config kind-config.yaml --name keycloak-manual-lab
kubectl cluster-info --context kind-keycloak-manual-lab
kubectl get nodes
```

## 3. Install NGINX Ingress

```bash
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

# If controller is stuck due missing admission secret, just reapply once:
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

kubectl get pods -n ingress-nginx -o wide
```

Align ingress service NodePorts with `kind-config.yaml` host mappings:

```bash
kubectl patch svc ingress-nginx-controller -n ingress-nginx --type merge -p '{"spec":{"ports":[{"name":"http","port":80,"protocol":"TCP","targetPort":"http","nodePort":30080},{"name":"https","port":443,"protocol":"TCP","targetPort":"https","nodePort":30443}]}}'

kubectl get svc -n ingress-nginx ingress-nginx-controller
# Expect: 80:30080/TCP, 443:30443/TCP
```

## 4. Deploy PostgreSQL + Keycloak (Manual Manifests)

Apply these files in order:

- `k8s/keycloak-manual/00-namespace.yaml`
- `k8s/keycloak-manual/01-postgres.yaml`
- `k8s/keycloak-manual/02-keycloak.yaml`
- `k8s/keycloak-manual/03-ingress.yaml`

```bash
kubectl apply -f k8s/keycloak-manual/00-namespace.yaml
kubectl apply -f k8s/keycloak-manual/01-postgres.yaml
kubectl apply -f k8s/keycloak-manual/02-keycloak.yaml
kubectl apply -f k8s/keycloak-manual/03-ingress.yaml

kubectl rollout status statefulset/keycloak-manual-postgres -n keycloak-manual --timeout=240s
kubectl rollout status statefulset/keycloak-manual -n keycloak-manual --timeout=420s
kubectl get pods -n keycloak-manual -o wide
```

Expected Keycloak pods:

- `keycloak-manual-0` running
- `keycloak-manual-1` running
- `keycloak-manual-2` running

## 5. Local Hostname Setup

Add host entry:

```bash
echo "127.0.0.1 keycloak-manual.local" | sudo tee -a /etc/hosts
```

Quick check:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" http://keycloak-manual.local/realms/master
# 200
```

If you cannot edit `/etc/hosts`, use this equivalent check:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" -H "Host: keycloak-manual.local" http://127.0.0.1/realms/master
# 200
```

## 6. Bootstrap Realm, Client, and Test User

This creates:

- realm: `notes-manual`
- client: `notes-manual-frontend` (public, direct grants enabled)
- user: `charlie` / `charlie_password`

```bash
set -euo pipefail
BASE=http://127.0.0.1
HOST_HEADER='Host: keycloak-manual.local'

ADMIN_TOKEN=$(curl -sS -X POST "$BASE/realms/master/protocol/openid-connect/token" \
  -H "$HOST_HEADER" \
  -d 'client_id=admin-cli' \
  -d 'grant_type=password' \
  -d 'username=admin' \
  -d 'password=admin_password' \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

REALM=notes-manual
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/admin/realms/$REALM" \
  -H "$HOST_HEADER" -H "Authorization: Bearer $ADMIN_TOKEN")

if [ "$CODE" = "200" ]; then
  curl -sS -X DELETE "$BASE/admin/realms/$REALM" \
    -H "$HOST_HEADER" -H "Authorization: Bearer $ADMIN_TOKEN" >/dev/null
  sleep 2
fi

curl -sS -X POST "$BASE/admin/realms" \
  -H "$HOST_HEADER" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"realm":"notes-manual","enabled":true,"registrationAllowed":true,"resetPasswordAllowed":true,"rememberMe":true,"loginWithEmailAllowed":true}' >/dev/null

curl -sS -X POST "$BASE/admin/realms/notes-manual/clients" \
  -H "$HOST_HEADER" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"clientId":"notes-manual-frontend","name":"Notes Manual Frontend","enabled":true,"publicClient":true,"standardFlowEnabled":true,"directAccessGrantsEnabled":true,"redirectUris":["http://notes.local/*","http://localhost:5173/*"],"webOrigins":["http://notes.local","http://localhost:5173"]}' >/dev/null

curl -sS -X POST "$BASE/admin/realms/notes-manual/users" \
  -H "$HOST_HEADER" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"username":"charlie","email":"charlie@example.com","firstName":"Charlie","lastName":"Brown","enabled":true,"emailVerified":true,"credentials":[{"type":"password","value":"charlie_password","temporary":false}]}' >/dev/null

echo "Realm bootstrap complete"
```

## 7. Proof: Token From Pod-0, Verified/Refreshed On Pod-1

```bash
kubectl port-forward -n keycloak-manual pod/keycloak-manual-0 9090:8080 &
PF0=$!
kubectl port-forward -n keycloak-manual pod/keycloak-manual-1 9091:8080 &
PF1=$!
sleep 2

curl -fsS http://localhost:9090/realms/master >/dev/null
curl -fsS http://localhost:9091/realms/master >/dev/null

TOKEN_JSON=$(curl -sS -X POST "http://localhost:9090/realms/notes-manual/protocol/openid-connect/token" \
  -d 'client_id=notes-manual-frontend' \
  -d 'grant_type=password' \
  -d 'username=charlie' \
  -d 'password=charlie_password' \
  -d 'scope=openid')

ACCESS_TOKEN=$(printf '%s' "$TOKEN_JSON" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])")
REFRESH_TOKEN=$(printf '%s' "$TOKEN_JSON" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['refresh_token'])")

echo "access token prefix: ${ACCESS_TOKEN:0:30}..."

echo "\nuserinfo from pod-1 (verifies token on another pod):"
curl -sS "http://localhost:9091/realms/notes-manual/protocol/openid-connect/userinfo" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | python3 -m json.tool

echo "\nrefresh on pod-1 (uses session state on another pod):"
curl -sS -X POST "http://localhost:9091/realms/notes-manual/protocol/openid-connect/token" \
  -d 'client_id=notes-manual-frontend' \
  -d 'grant_type=refresh_token' \
  -d "refresh_token=$REFRESH_TOKEN" \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print('has_access_token=', 'access_token' in d); print('has_refresh_token=', 'refresh_token' in d)"

kill $PF0 $PF1
```

Expected:

- `userinfo` on pod-1 returns `preferred_username: charlie`
- refresh on pod-1 prints:
  - `has_access_token= True`
  - `has_refresh_token= True`

This demonstrates cross-pod token validation and session continuity in the manual StatefulSet-based cluster.

## 8. Admin UI

Open:

- `http://keycloak-manual.local/admin`

Credentials:

- user: `admin`
- password: `admin_password`

## 9. Cleanup

```bash
kubectl delete namespace keycloak-manual
kind delete cluster --name keycloak-manual-lab
```
