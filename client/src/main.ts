import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { i18n, initLocale } from './i18n.js'
import { router } from './router.js'
import './styles/base.css'

// The saved language's catalog must be loaded before anything renders.
void initLocale().then(() => {
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)
  app.use(i18n)
  app.mount('#app')
})
