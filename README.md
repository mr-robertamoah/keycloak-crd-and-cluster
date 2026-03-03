# Keycloak on kind: Two Deployment Approaches

This repository contains two complete, command-driven ways to run Keycloak on `kind`:

1. **Operator/CRD approach** (official Keycloak Operator)
2. **Manual Kubernetes approach** (StatefulSet + Services + Ingress)

## Which guide to use

- Use [GUIDE-CRD.md](GUIDE-CRD.md) if you want to learn the Operator pattern, CRDs, and Keycloak custom resources.
- Use [GUIDE-MANUAL.md](GUIDE-MANUAL.md) if you want the same outcome using standard Kubernetes resources only.

## Manifest layout

- Operator-based Keycloak manifests: `k8s/keycloak/`
- Manual (non-operator) Keycloak manifests: `k8s/keycloak-manual/`
- App manifests: `k8s/app/`
- kind cluster config: `kind-config.yaml`
- Load-test assets: `load-test/`

## Quick start

### A) Operator / CRD path

1. Follow `GUIDE-CRD.md` from start to finish.
2. Main resources are in `k8s/keycloak/`.

### B) Manual StatefulSet path

1. Follow `GUIDE-MANUAL.md` from start to finish.
2. Main resources are in `k8s/keycloak-manual/`.

## Notes

- Both guides assume `kind` and local hostname routing via ingress.
- Both guides include validation steps, not just deployment steps.
- The manual guide includes a cross-pod proof: token issued by one Keycloak pod and accepted/refreshed via another pod.
