import { addCollection } from '@iconify/vue'
import ui from '@nuxt/ui/vue-plugin'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { useDebounceFn } from '@vueuse/core'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import {
  createRouter,
  createWebHistory,
  isNavigationFailure,
  NavigationFailureType,
  type RouteLocationNormalized,
} from 'vue-router'
import App from './App.vue'
import { adminBase } from './lib/base.ts'
import { afterEveryWrite, auth } from './lib/session.ts'
import { filesGone, isStaleFile, loadAgainOnce, sessionStore } from './lib/stale.ts'
import './app.css'

if (__HOLLWARE_ICONS__ !== null) addCollection(__HOLLWARE_ICONS__)

const BASE = adminBase(window.location.pathname)

const router = createRouter({
  history: createWebHistory(`${BASE}/`),
  routes: [
    { path: '/', component: () => import('./pages/Home.vue') },
    { path: '/entries', component: () => import('./pages/Entries.vue') },
    { path: '/entries/new', component: () => import('./pages/NewEntry.vue') },
    {
      path: '/entries/:collection/:locale/:slug',
      component: () => import('./pages/Entry.vue'),
      props: true,
    },
    { path: '/reviews', component: () => import('./pages/Reviews.vue') },
    { path: '/changesets', component: () => import('./pages/Changesets.vue') },
    { path: '/images', component: () => import('./pages/Images.vue') },
    { path: '/settings', redirect: '/settings/site' },
    { path: '/settings/site', component: () => import('./pages/site/General.vue') },
    { path: '/settings/site/images', component: () => import('./pages/site/Images.vue') },
    { path: '/settings/site/webhooks', component: () => import('./pages/site/Webhooks.vue') },
    { path: '/settings/site/agents', component: () => import('./pages/site/Agents.vue') },
    { path: '/settings/site/analytics', component: () => import('./pages/site/Analytics.vue') },
    { path: '/settings/site/backups', component: () => import('./pages/site/Backups.vue') },
    { path: '/settings/site/redirects', component: () => import('./pages/site/Redirects.vue') },
    { path: '/settings/site/menus', component: () => import('./pages/site/Menus.vue') },
    { path: '/settings/site/recipes', component: () => import('./pages/site/Recipes.vue') },
    { path: '/settings/site/blocks', component: () => import('./pages/site/BlockTypes.vue') },
    { path: '/settings/site/danger', component: () => import('./pages/site/Danger.vue') },
    { path: '/settings/site/signin', component: () => import('./pages/site/Access.vue') },
    { path: '/settings/collections', component: () => import('./pages/Collections.vue') },
    {
      path: '/settings/collections/:name',
      component: () => import('./pages/Collection.vue'),
      props: true,
    },
    { path: '/settings/people', component: () => import('./pages/People.vue') },
    { path: '/settings/tokens', component: () => import('./pages/Tokens.vue') },
    { path: '/settings/activity', component: () => import('./pages/Activity.vue') },
    { path: '/settings/account', component: () => import('./pages/Account.vue') },
    { path: '/callback', component: () => import('./pages/Callback.vue'), meta: { open: true } },
  ],
})

router.beforeEach(async (to) => {
  if (to.meta['open'] === true) return true
  if ((await auth.token()) !== null) return true
  await auth.signIn(`${BASE}${to.fullPath}`)
  return false
})

let going: RouteLocationNormalized | null = null
router.beforeEach((to) => {
  going = to
})
router.afterEach((to, _from, failure) => {
  if (going === to || isNavigationFailure(failure, NavigationFailureType.duplicated)) going = null
})
router.onError((error: unknown, to) => {
  const wanted = going === to
  if (wanted) going = null
  if (!isStaleFile(error)) return
  const load = () => window.location.assign(`${BASE}${to.fullPath}`)
  if (!wanted || !loadAgainOnce(sessionStore(), Date.now(), load)) filesGone.value += 1
})
window.addEventListener('vite:preloadError', () => {
  if (going === null) filesGone.value += 1
})

const app = createApp(App)
  .use(createPinia())
  .use(PiniaColada, { queryOptions: { staleTime: 10_000 } })
  .use(router)
  .use(ui)
app.runWithContext(() => {
  const cache = useQueryCache()
  const invalidate = useDebounceFn(() => void cache.invalidateQueries(), 100, { maxWait: 2_000 })
  afterEveryWrite(() => void invalidate())
})
app.mount('#app')
