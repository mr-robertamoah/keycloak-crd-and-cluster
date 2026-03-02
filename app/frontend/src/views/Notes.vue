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