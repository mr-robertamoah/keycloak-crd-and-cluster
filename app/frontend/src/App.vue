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