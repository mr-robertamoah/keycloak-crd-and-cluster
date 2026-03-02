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