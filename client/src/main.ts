import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { i18n, initLocale } from './i18n.js'
import { router } from './router.js'
import './styles/base.css'

// The saved language's catalog is loaded before anything renders. If that
// fails (network error, or a stale tab after a redeploy), mount anyway in
// English, which is bundled.
void initLocale()
  .catch((err: unknown) => console.error('Could not load the language', err))
  .finally(() => {
    const app = createApp(App)
    app.use(createPinia())
    app.use(router)
    app.use(i18n)
    app.mount('#app')
  })
