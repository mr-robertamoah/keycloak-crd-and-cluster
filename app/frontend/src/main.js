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